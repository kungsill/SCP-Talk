package app

import "testing"

// Voice notes recorded in the browser (.webm/.ogg) are stored as audio so the
// chat plays them in place; other .webm files stay video.
func TestVoiceNoteIsAudio(t *testing.T) {
	e := newEnv(t)
	bob := e.register("Bob", "web")
	carol := e.register("Carol", "web")
	setupOrg(e, bob, carol)
	var conv map[string]any
	bob.call("POST", "/api/v1/conversations/direct", map[string]any{"userId": carol.user["id"]}, &conv)
	cid := conv["id"].(string)
	webm := append([]byte{0x1a, 0x45, 0xdf, 0xa3}, make([]byte, 60)...)
	for _, tc := range []struct{ name, want string }{
		{"ข้อความเสียง-2026-11-18-19-44-00.webm", "audio/webm"},
		{"ข้อความเสียง-2026-11-18-19-44-01.ogg", "audio/ogg"},
		{"คลิปงานวันพยาบาล.webm", "video/webm"},
	} {
		st, f := upload(e, bob, cid, tc.name, webm)
		if st != 201 && st != 200 {
			t.Fatal(tc.name, st, f)
		}
		if got, _ := f["mime"].(string); got != tc.want {
			t.Errorf("%s: mime %q, want %q", tc.name, got, tc.want)
		}
		_, _, h := download(e, carol, f["id"].(string))
		if h.Get("Content-Type") != tc.want {
			t.Errorf("%s: served as %q", tc.name, h.Get("Content-Type"))
		}
	}
}

// A video carries a thumbnail picture; only the uploader can link one, and
// recalling the message removes both.
func TestVideoThumbnail(t *testing.T) {
	e := newEnv(t)
	bob := e.register("Bob", "web")
	carol := e.register("Carol", "web")
	setupOrg(e, bob, carol)
	var conv map[string]any
	bob.call("POST", "/api/v1/conversations/direct", map[string]any{"userId": carol.user["id"]}, &conv)
	cid := conv["id"].(string)
	_, video := upload(e, bob, cid, "คลิป.mp4", append([]byte{0, 0, 0, 0x18, 'f', 't', 'y', 'p'}, make([]byte, 60)...))
	_, pic := upload(e, bob, cid, "คลิป.jpg", append([]byte{0xff, 0xd8, 0xff, 0xe0}, make([]byte, 60)...))
	vid, pid := video["id"].(string), pic["id"].(string)
	if st := carol.call("PUT", "/api/v1/files/"+vid+"/thumb", map[string]any{"thumbId": pid}, nil); st != 404 {
		t.Fatal("someone else linked a thumbnail", st)
	}
	if st := bob.call("PUT", "/api/v1/files/"+pid+"/thumb", map[string]any{"thumbId": vid}, nil); st != 400 {
		t.Fatal("a picture got a thumbnail", st)
	}
	if st := bob.call("PUT", "/api/v1/files/"+vid+"/thumb", map[string]any{"thumbId": pid}, nil); st != 204 {
		t.Fatal("link", st)
	}
	var msg map[string]any
	bob.call("POST", "/api/v1/conversations/"+cid+"/messages", map[string]any{"type": "file", "fileId": vid, "clientMsgId": "v1"}, &msg)
	var msgs []map[string]any
	carol.call("GET", "/api/v1/conversations/"+cid+"/messages", nil, &msgs)
	f := msgs[len(msgs)-1]["file"].(map[string]any)
	if f["thumbId"] != pid {
		t.Fatal("thumbnail not in the message", f)
	}
	if st, _, _ := download(e, carol, pid); st != 200 {
		t.Fatal("member cannot see the thumbnail", st)
	}
	if st := bob.call("POST", "/api/v1/messages/"+msg["id"].(string)+"/recall", nil, nil); st != 204 && st != 200 {
		t.Fatal("recall", st)
	}
	if st, _, _ := download(e, carol, pid); st == 200 {
		t.Fatal("thumbnail outlived its video")
	}
}
