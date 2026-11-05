package app

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"testing"
	"time"
)

// driveUpload posts a file with an arbitrary query (orgId/folderId or replace).
func driveUpload(e *env, c *client, query, name, content string) (int, map[string]any) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, _ := mw.CreateFormFile("file", name)
	fw.Write([]byte(content))
	mw.Close()
	req, _ := http.NewRequest("POST", e.url+"/api/v1/files?"+query, &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+c.token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func listing(t *testing.T, c *client, org, folder string) (int, map[string]any) {
	t.Helper()
	var out map[string]any
	st := c.call("GET", "/api/v1/orgs/"+org+"/drive?folder="+folder, nil, &out)
	return st, out
}

func names(items any) []string {
	var out []string
	for _, x := range items.([]any) {
		out = append(out, x.(map[string]any)["name"].(string))
	}
	return out
}

func TestDrive(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "web")
	c := e.register("Carol", "web")
	a, org := setupOrg(e, b, c)
	q := "orgId=" + org

	// Open root: every member uploads and creates folders.
	if st, f := driveUpload(e, c, q, "คู่มือ.pdf", "manual"); st != 201 {
		t.Fatal(st, f)
	}
	var hr map[string]any
	if st := b.call("POST", "/api/v1/orgs/"+org+"/drive/folders", map[string]any{"name": "HR"}, &hr); st != 201 {
		t.Fatal(st, hr)
	}
	hrID := hr["id"].(string)
	st, f := driveUpload(e, b, q+"&folderId="+hrID, "เงินเดือน.xlsx", "salary-v1")
	if st != 201 {
		t.Fatal(st, f)
	}
	salary := f["id"].(string)

	// Bob (creator) restricts HR to himself as manager + Alice by default (admin).
	if st := c.call("PUT", "/api/v1/orgs/"+org+"/drive/folders/"+hrID+"/acl", map[string]any{"restricted": true, "entries": []any{}}, nil); st != 403 {
		t.Fatal("non-manager set ACL", st)
	}
	if st := b.call("PUT", "/api/v1/orgs/"+org+"/drive/folders/"+hrID+"/acl", map[string]any{"restricted": true, "entries": []any{}}, nil); st != 200 {
		t.Fatal(st)
	}
	_, root := listing(t, c, org, "")
	if len(root["folders"].([]any)) != 0 {
		t.Fatal("restricted folder visible", names(root["folders"]))
	}
	if st, _ := listing(t, c, org, hrID); st != 404 {
		t.Fatal("restricted folder listed", st)
	}
	if st, _, _ := download(e, c, salary); st != 404 {
		t.Fatal("restricted file downloaded", st)
	}
	if st, _ := driveUpload(e, c, q+"&folderId="+hrID, "x.txt", "x"); st != 403 {
		t.Fatal("uploaded into restricted folder", st)
	}
	var legacy []map[string]any
	c.call("GET", "/api/v1/orgs/"+org+"/files", nil, &legacy)
	if len(legacy) != 1 {
		t.Fatal("legacy list leaks restricted files", legacy)
	}
	if st, _ := listing(t, a, org, hrID); st != 200 {
		t.Fatal("admin locked out", st)
	}

	// Carol as viewer: reads, cannot write or share.
	if st := b.call("PUT", "/api/v1/orgs/"+org+"/drive/folders/"+hrID+"/acl", map[string]any{"restricted": true, "entries": []any{map[string]any{"principalType": "user", "principalId": c.id(), "role": "viewer"}}}, nil); st != 200 {
		t.Fatal(st)
	}
	if st, body, _ := download(e, c, salary); st != 200 || string(body) != "salary-v1" {
		t.Fatal("viewer cannot read", st)
	}
	if st, _ := driveUpload(e, c, "replace="+salary, "เงินเดือน.xlsx", "evil"); st != 403 {
		t.Fatal("viewer uploaded version", st)
	}
	if st := c.call("POST", "/api/v1/files/"+salary+"/links", map[string]any{"expiresInDays": 7}, nil); st != 403 {
		t.Fatal("viewer created link", st)
	}
	if st := c.call("DELETE", "/api/v1/files/"+salary, nil, nil); st != 403 {
		t.Fatal("viewer deleted", st)
	}
	// Bad ACL entries.
	if st := b.call("PUT", "/api/v1/orgs/"+org+"/drive/folders/"+hrID+"/acl", map[string]any{"restricted": true, "entries": []any{map[string]any{"principalType": "user", "principalId": "stranger", "role": "viewer"}}}, nil); st != 400 {
		t.Fatal("stranger in ACL", st)
	}

	// Versions: v2 then restore v1 (as v3).
	if st, _ := driveUpload(e, b, "replace="+salary, "เงินเดือน.xlsx", "salary-v2"); st != 201 {
		t.Fatal(st)
	}
	var versions []map[string]any
	b.call("GET", "/api/v1/files/"+salary+"/versions", nil, &versions)
	if len(versions) != 1 || versions[0]["versionNo"].(float64) != 1 {
		t.Fatal(versions)
	}
	if _, body, _ := download(e, b, salary); string(body) != "salary-v2" {
		t.Fatal("v2 not current", string(body))
	}
	if st := b.call("POST", "/api/v1/files/"+salary+"/versions/"+versions[0]["id"].(string)+"/restore", nil, nil); st != 204 {
		t.Fatal(st)
	}
	if _, body, _ := download(e, b, salary); string(body) != "salary-v1" {
		t.Fatal("restore failed", string(body))
	}
	_, hrList := listing(t, b, org, hrID)
	if v := hrList["files"].([]any)[0].(map[string]any)["versionNo"].(float64); v != 3 {
		t.Fatal("version number", v)
	}

	// Share link: public download, then revoked and expired links stop working.
	var link map[string]any
	if st := b.call("POST", "/api/v1/files/"+salary+"/links", map[string]any{"expiresInDays": 31}, nil); st != 400 {
		t.Fatal("long link", st)
	}
	if st := b.call("POST", "/api/v1/files/"+salary+"/links", map[string]any{"expiresInDays": 3}, &link); st != 201 {
		t.Fatal(st, link)
	}
	get := func(path string) (int, string) {
		resp, err := http.Get(e.url + path)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(body)
	}
	if st, body := get(link["path"].(string)); st != 200 || body != "salary-v1" {
		t.Fatal("public link", st, body)
	}
	if st, _ := get("/api/v1/drive-links/not-a-token"); st != 404 {
		t.Fatal("bad token", st)
	}
	if st := b.call("DELETE", "/api/v1/files/"+salary+"/links/"+link["id"].(string), nil, nil); st != 204 {
		t.Fatal(st)
	}
	if st, _ := get(link["path"].(string)); st != 404 {
		t.Fatal("revoked link works", st)
	}
	b.call("POST", "/api/v1/files/"+salary+"/links", map[string]any{"expiresInDays": 1}, &link)
	e.app.Server.DB.Exec(context.Background(), `UPDATE drive_links SET expires_at = ? WHERE id = ?`, time.Now().Add(-time.Minute).UnixMilli(), link["id"])
	if st, _ := get(link["path"].(string)); st != 404 {
		t.Fatal("expired link works", st)
	}

	// Move: Carol cannot move her root file into HR (viewer there); Bob can move his.
	_, root = listing(t, c, org, "")
	manual := root["files"].([]any)[0].(map[string]any)["id"].(string)
	if st := c.call("PATCH", "/api/v1/files/"+manual, map[string]any{"folderId": hrID}, nil); st != 403 {
		t.Fatal("moved into viewer-only folder", st)
	}
	var sub map[string]any
	b.call("POST", "/api/v1/orgs/"+org+"/drive/folders", map[string]any{"name": "สลิป", "parentId": hrID}, &sub)
	if st := b.call("PATCH", "/api/v1/files/"+salary, map[string]any{"folderId": sub["id"]}, nil); st != 204 {
		t.Fatal(st)
	}
	if st := b.call("PATCH", "/api/v1/orgs/"+org+"/drive/folders/"+hrID, map[string]any{"parentId": sub["id"]}, nil); st != 400 {
		t.Fatal("folder moved into itself", st)
	}
	// Restriction inherits down: Carol (viewer on HR) can read the subfolder.
	if st, _ := listing(t, c, org, sub["id"].(string)); st != 200 {
		t.Fatal("inherited view", st)
	}

	// Trash: file and folder, restore, purge.
	if st := b.call("DELETE", "/api/v1/files/"+salary, nil, nil); st != 204 {
		t.Fatal(st)
	}
	if st, _, _ := download(e, b, salary); st != 410 {
		t.Fatal("trashed file downloadable", st)
	}
	var trash []map[string]any
	b.call("GET", "/api/v1/orgs/"+org+"/drive/trash", nil, &trash)
	if len(trash) != 1 || trash[0]["type"] != "file" {
		t.Fatal(trash)
	}
	c.call("GET", "/api/v1/orgs/"+org+"/drive/trash", nil, &trash)
	if len(trash) != 0 {
		t.Fatal("someone else's trash visible", trash)
	}
	if st := b.call("POST", "/api/v1/orgs/"+org+"/drive/trash/file/"+salary, nil, nil); st != 204 {
		t.Fatal(st)
	}
	if st, _, _ := download(e, b, salary); st != 200 {
		t.Fatal("restore failed", st)
	}
	if st := b.call("DELETE", "/api/v1/orgs/"+org+"/drive/folders/"+hrID, nil, nil); st != 204 {
		t.Fatal(st)
	}
	if st, _, _ := download(e, b, salary); st != 404 {
		t.Fatal("file inside trashed folder still reachable", st)
	}
	if st := b.call("DELETE", "/api/v1/orgs/"+org+"/drive/trash/folder/"+hrID, nil, nil); st != 403 {
		t.Fatal("member purged", st)
	}
	if st := a.call("POST", "/api/v1/orgs/"+org+"/drive/trash/folder/"+hrID, nil, nil); st != 204 {
		t.Fatal("admin restore", st)
	}
	if st, _, _ := download(e, b, salary); st != 200 {
		t.Fatal("restored folder content", st)
	}
	// Old trash is purged with its stored versions.
	b.call("DELETE", "/api/v1/files/"+salary, nil, nil)
	e.app.Server.DB.Exec(context.Background(), `UPDATE files SET deleted_at = ? WHERE id = ?`, time.Now().AddDate(0, 0, -31).UnixMilli(), salary)
	e.app.Server.RunCleanupOnce(context.Background())
	var n int
	e.app.Server.DB.QueryRow(context.Background(), `SELECT (SELECT COUNT(*) FROM files WHERE id = ?) + (SELECT COUNT(*) FROM file_versions WHERE file_id = ?)`, salary, salary).Scan(&n)
	if n != 0 {
		t.Fatal("old trash not purged", n)
	}

	// Another organization sees nothing.
	other := e.register("Zed", "web")
	other.call("POST", "/api/v1/orgs", map[string]any{"name": "Other"}, nil)
	if st, _ := listing(t, other, org, ""); st != 404 {
		t.Fatal("other org listed drive", st)
	}
	if st, _, _ := download(e, other, manual); st != 404 {
		t.Fatal("other org downloaded", st)
	}
	_ = strings.TrimSpace
}
