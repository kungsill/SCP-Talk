package app

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"testing"
)

func uploadForAnnouncement(e *env, c *client, org, name string, content []byte) (int, map[string]any) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, _ := mw.CreateFormFile("file", name)
	fw.Write(content)
	mw.Close()
	req, _ := http.NewRequest("POST", e.url+"/api/v1/files?announcementOrg="+org, &buf)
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

// Files on an announcement: only admins attach them; the people it was sent
// to (and admins) can open them, nobody else.
func TestAnnouncementFiles(t *testing.T) {
	e := newEnv(t)
	nurse := e.register("Nurse", "web")
	clerk := e.register("Clerk", "web")
	hrd, org := setupOrg(e, nurse, clerk)
	var ward map[string]any
	hrd.call("POST", "/api/v1/orgs/"+org+"/departments", map[string]any{"name": "หอผู้ป่วย"}, &ward)
	hrd.call("PATCH", "/api/v1/orgs/"+org+"/members/"+nurse.id(), map[string]any{"departmentId": ward["id"]}, nil)

	if st, _ := uploadForAnnouncement(e, nurse, org, "x.pdf", []byte("%PDF-1.4")); st != 403 {
		t.Fatal("member uploaded an announcement file", st)
	}
	st, xlsx := uploadForAnnouncement(e, hrd, org, "19-11-69 ส่ง รพช.สีชมพู.xlsx", []byte("PK\x03\x04 sheet"))
	if st != 201 && st != 200 {
		t.Fatal("upload", st, xlsx)
	}
	_, pdf := uploadForAnnouncement(e, hrd, org, "QR code PromptPay.pdf", []byte("%PDF-1.4 qr"))
	var a map[string]any
	if st := hrd.call("POST", "/api/v1/orgs/"+org+"/announcements", map[string]any{
		"title": "ยืนยัน PromptPay", "body": "ดูไฟล์แนบ", "departmentIds": []string{ward["id"].(string)},
		"fileIds": []string{xlsx["id"].(string), pdf["id"].(string)},
	}, &a); st != 201 {
		t.Fatal("create", st, a)
	}
	files := a["files"].([]any)
	if len(files) != 2 || files[0].(map[string]any)["name"] != "19-11-69 ส่ง รพช.สีชมพู.xlsx" {
		t.Fatal("files", files)
	}
	if st, _, _ := download(e, nurse, pdf["id"].(string)); st != 200 {
		t.Fatal("recipient cannot open", st)
	}
	if st, _, _ := download(e, clerk, pdf["id"].(string)); st != 404 {
		t.Fatal("someone outside the audience opened it", st)
	}
	// Links: web links only, kept in order with their names.
	if st := hrd.call("POST", "/api/v1/orgs/"+org+"/announcements", map[string]any{"title": "ลิงก์", "links": []map[string]string{{"url": "javascript:alert(1)"}}}, nil); st != 400 {
		t.Fatal("script link accepted", st)
	}
	var withLinks map[string]any
	if st := hrd.call("POST", "/api/v1/orgs/"+org+"/announcements", map[string]any{"title": "ลงทะเบียน", "links": []map[string]string{
		{"url": " https://forms.gle/QhL6N3gWLgirYNNH6 ", "title": "แบบยืนยัน PromptPay"}, {"url": "https://www.moph.go.th/"},
	}}, &withLinks); st != 201 {
		t.Fatal("links", st, withLinks)
	}
	links := withLinks["links"].([]any)
	if len(links) != 2 || links[0].(map[string]any)["url"] != "https://forms.gle/QhL6N3gWLgirYNNH6" || links[0].(map[string]any)["title"] != "แบบยืนยัน PromptPay" {
		t.Fatal("links saved", links)
	}

	// A file cannot be attached twice, or by someone who did not upload it.
	if st := hrd.call("POST", "/api/v1/orgs/"+org+"/announcements", map[string]any{"title": "ซ้ำ", "fileIds": []string{pdf["id"].(string)}}, nil); st != 400 {
		t.Fatal("file reused", st)
	}
}
