package app

import (
	"strings"
	"testing"
)

func TestGroupBoard(t *testing.T) {
	e := newEnv(t)
	bob := e.register("Bob", "web")
	carol := e.register("Carol", "web")
	dan := e.register("Dan", "web")
	admin, org := setupOrg(e, bob, carol, dan)
	var conv map[string]any
	if st := bob.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": org, "name": "ทีม", "memberIds": []string{carol.user["id"].(string)}}, &conv); st != 201 {
		t.Fatal("group", st)
	}
	cid := conv["id"].(string)
	base := "/api/v1/conversations/" + cid
	_ = admin

	st, f := upload(e, bob, cid, "a.jpg", jpegBytes(t))
	if st != 201 {
		t.Fatal("upload", st, f)
	}
	pic := f["id"].(string)
	_, doc := upload(e, bob, cid, "a.txt", []byte("hello"))

	// Notes
	var note struct {
		ID       string   `json:"id"`
		Files    []string `json:"files"`
		Comments []struct {
			ID string `json:"id"`
		} `json:"comments"`
	}
	if st := bob.call("POST", base+"/notes", map[string]any{"body": "ประชุมวันศุกร์", "fileIds": []string{pic}}, &note); st != 201 || len(note.Files) != 1 {
		t.Fatal("note", st, note)
	}
	if st := bob.call("POST", base+"/notes", map[string]any{"body": "x", "fileIds": []string{doc["id"].(string)}}, nil); st != 400 {
		t.Fatal("note with a non-picture", st)
	}
	if st := dan.call("GET", base+"/notes", nil, nil); st != 404 {
		t.Fatal("outsider read notes", st)
	}
	if st := carol.call("POST", base+"/notes/"+note.ID+"/comments", map[string]any{"body": "รับทราบ"}, &note); st != 201 || len(note.Comments) != 1 {
		t.Fatal("comment", st, note)
	}
	if st := carol.call("PATCH", base+"/notes/"+note.ID, map[string]any{"body": "แก้"}, nil); st != 403 {
		t.Fatal("non-author edit", st)
	}
	if st := carol.call("DELETE", base+"/notes/"+note.ID, nil, nil); st != 403 {
		t.Fatal("non-author non-admin delete", st)
	}

	// Albums
	var albums []struct {
		ID    string  `json:"id"`
		Count int     `json:"count"`
		Cover *string `json:"cover"`
	}
	if st := carol.call("POST", base+"/albums", map[string]any{"name": "งานปีใหม่", "fileIds": []string{pic}}, &albums); st != 200 || len(albums) != 1 || albums[0].Count != 1 || albums[0].Cover == nil {
		t.Fatal("album", st, albums)
	}
	var photos []map[string]any
	if st := bob.call("DELETE", base+"/albums/"+albums[0].ID+"/photos/"+pic, nil, &photos); st != 200 || len(photos) != 0 {
		t.Fatal("owner removes a photo", st, photos) // Bob owns the group
	}

	// Pictures, files, links, search in this chat, export
	bob.call("POST", base+"/messages", map[string]any{"type": "text", "body": "ดูที่ https://example.org/plan.pdf นะ", "clientMsgId": "m1"}, nil)
	bob.call("POST", base+"/messages", map[string]any{"type": "image", "fileId": pic, "clientMsgId": "m2"}, nil)
	var media []map[string]any
	bob.call("GET", base+"/media?kind=link", nil, &media)
	if len(media) != 1 || media[0]["url"] != "https://example.org/plan.pdf" {
		t.Fatal("links", media)
	}
	bob.call("GET", base+"/media?kind=image", nil, &media)
	if len(media) != 1 {
		t.Fatal("pictures", media)
	}
	var found []map[string]any
	bob.call("GET", "/api/v1/messages/search?q=example&conversationId="+cid, nil, &found)
	if len(found) != 1 {
		t.Fatal("search in chat", found)
	}
	code, body, _ := bob.raw("GET", base+"/export", "", nil)
	if code != 200 || !strings.Contains(string(body), "https://example.org/plan.pdf") || !strings.Contains(string(body), "สร้างโน้ต") {
		t.Fatal("export", code, string(body))
	}
}
