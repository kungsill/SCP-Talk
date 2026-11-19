package app

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"testing"
)

func uploadForSpace(e *env, c *client, space, name string, content []byte) (int, map[string]any) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, _ := mw.CreateFormFile("file", name)
	fw.Write(content)
	mw.Close()
	req, _ := http.NewRequest("POST", e.url+"/api/v1/files?wikiSpace="+space, &buf)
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

func spaceNames(c *client, org string) map[string]bool {
	var list []map[string]any
	c.call("GET", "/api/v1/wiki/spaces?orgId="+org, nil, &list)
	out := map[string]bool{}
	for _, s := range list {
		out[s["name"].(string)] = true
	}
	return out
}

// A knowledge-base space opened to chosen departments (and their
// sub-departments), with PDF manuals only its readers can open.
func TestWikiSpaceDepartmentsAndFiles(t *testing.T) {
	e := newEnv(t)
	nurse := e.register("Nurse", "web")
	clerk := e.register("Clerk", "web")
	hrd, org := setupOrg(e, nurse, clerk)
	var group, ward, office map[string]any
	hrd.call("POST", "/api/v1/orgs/"+org+"/departments", map[string]any{"name": "กลุ่มงานการพยาบาล"}, &group)
	hrd.call("POST", "/api/v1/orgs/"+org+"/departments", map[string]any{"name": "งานการพยาบาลผู้ป่วยนอก", "parentId": group["id"]}, &ward)
	hrd.call("POST", "/api/v1/orgs/"+org+"/departments", map[string]any{"name": "งานธุรการ", "parentId": nil}, &office)
	hrd.call("PATCH", "/api/v1/orgs/"+org+"/members/"+nurse.id(), map[string]any{"departmentId": ward["id"]}, nil)
	hrd.call("PATCH", "/api/v1/orgs/"+org+"/members/"+clerk.id(), map[string]any{"departmentId": office["id"]}, nil)

	if st := hrd.call("POST", "/api/v1/wiki/spaces", map[string]any{"orgId": org, "name": "ว่าง", "visibility": "departments"}, nil); st != 400 {
		t.Fatal("departments visibility without departments", st)
	}
	var created struct {
		Space struct {
			ID          string           `json:"id"`
			Departments []map[string]any `json:"departments"`
		} `json:"space"`
	}
	if st := hrd.call("POST", "/api/v1/wiki/spaces", map[string]any{
		"orgId": org, "name": "คู่มือพยาบาล", "visibility": "departments", "departmentIds": []any{group["id"]},
	}, &created); st != 201 {
		t.Fatal("create", st)
	}
	sid := created.Space.ID
	if len(created.Space.Departments) != 1 || created.Space.Departments[0]["name"] != "กลุ่มงานการพยาบาล" {
		t.Fatal("departments", created.Space.Departments)
	}
	// The nurse is in a sub-department of the chosen group; the clerk is not.
	if !spaceNames(nurse, org)["คู่มือพยาบาล"] {
		t.Fatal("nurse should see the space")
	}
	if spaceNames(clerk, org)["คู่มือพยาบาล"] {
		t.Fatal("clerk should not see the space")
	}
	if st := clerk.call("GET", "/api/v1/wiki/spaces/"+sid, nil, nil); st != 404 {
		t.Fatal("clerk opened the space", st)
	}

	// Files: editors upload, readers open, others cannot.
	if st, _ := uploadForSpace(e, nurse, sid, "x.pdf", []byte("%PDF-1.4")); st != 403 {
		t.Fatal("a reader uploaded", st)
	}
	if st, _ := uploadForSpace(e, clerk, sid, "x.pdf", []byte("%PDF-1.4")); st != 404 {
		t.Fatal("an outsider uploaded", st)
	}
	st, pdf := uploadForSpace(e, hrd, sid, "คู่มือการใช้งาน.pdf", []byte("%PDF-1.4 manual"))
	if st != 201 && st != 200 {
		t.Fatal("upload", st, pdf)
	}
	fid := pdf["id"].(string)
	if st, _, _ := download(e, nurse, fid); st != 404 {
		t.Fatal("an uploaded file opened before it was added", st)
	}
	var files []map[string]any
	if st := hrd.call("POST", "/api/v1/wiki/spaces/"+sid+"/files", map[string]any{"fileIds": []string{fid}}, &files); st != 200 || len(files) != 1 || files[0]["name"] != "คู่มือการใช้งาน.pdf" {
		t.Fatal("add", st, files)
	}
	if st := hrd.call("POST", "/api/v1/wiki/spaces/"+sid+"/files", map[string]any{"fileIds": []string{fid}}, nil); st != 400 {
		t.Fatal("the same file added twice", st)
	}
	if st, body, h := download(e, nurse, fid); st != 200 || string(body) != "%PDF-1.4 manual" || h.Get("Content-Type") != "application/pdf" {
		t.Fatal("nurse download", st, h.Get("Content-Type"))
	}
	if st, _, _ := download(e, clerk, fid); st != 404 {
		t.Fatal("clerk downloaded", st)
	}
	var got struct {
		Space struct {
			Files int `json:"files"`
		} `json:"space"`
		Files []map[string]any `json:"files"`
	}
	nurse.call("GET", "/api/v1/wiki/spaces/"+sid, nil, &got)
	if got.Space.Files != 1 || len(got.Files) != 1 {
		t.Fatal("space files", got)
	}
	// A space file cannot be reused on an announcement.
	if st := hrd.call("POST", "/api/v1/orgs/"+org+"/announcements", map[string]any{"title": "x", "fileIds": []string{fid}}, nil); st != 400 {
		t.Fatal("space file reused", st)
	}

	// Everyone in the organization: the clerk can read it now.
	if st := hrd.call("PATCH", "/api/v1/wiki/spaces/"+sid, map[string]any{"visibility": "org_view"}, nil); st != 200 {
		t.Fatal("org_view", st)
	}
	if st, _, _ := download(e, clerk, fid); st != 200 {
		t.Fatal("clerk after org_view", st)
	}
	// Admins only.
	hrd.call("PATCH", "/api/v1/wiki/spaces/"+sid, map[string]any{"visibility": "private"}, nil)
	if spaceNames(nurse, org)["คู่มือพยาบาล"] || !spaceNames(hrd, org)["คู่มือพยาบาล"] {
		t.Fatal("private space")
	}
	// Back to the department, by changing the list in the same request.
	if st := hrd.call("PATCH", "/api/v1/wiki/spaces/"+sid, map[string]any{"visibility": "departments", "departmentIds": []any{office["id"]}}, nil); st != 200 {
		t.Fatal("switch departments", st)
	}
	if !spaceNames(clerk, org)["คู่มือพยาบาล"] || spaceNames(nurse, org)["คู่มือพยาบาล"] {
		t.Fatal("after switching departments")
	}
	if st := hrd.call("PATCH", "/api/v1/wiki/spaces/"+sid, map[string]any{"departmentIds": []any{"nope"}}, nil); st != 400 {
		t.Fatal("unknown department", st)
	}

	// Removing the file deletes it.
	if st := clerk.call("DELETE", "/api/v1/wiki/spaces/"+sid+"/files/"+fid, nil, nil); st != 403 {
		t.Fatal("a reader removed a file", st)
	}
	if st := hrd.call("DELETE", "/api/v1/wiki/spaces/"+sid+"/files/"+fid, nil, nil); st != 204 {
		t.Fatal("remove", st)
	}
	if st, _, _ := download(e, clerk, fid); st != 410 && st != 404 {
		t.Fatal("removed file still opens", st)
	}
}
