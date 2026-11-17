package app

import "testing"

// Editing a Drive file online: each editor says so every half minute; the others
// see who has the file open, and the current version tells a late saver that
// someone else saved in the meantime.
func TestFileEditingPresence(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "web")
	outsider := e.register("Eve", "web")
	a, org := setupOrg(e, b)
	st, f := driveUpload(e, a, "orgId="+org+"&folderId=", "memo.docx", "v1")
	if st != 201 {
		t.Fatalf("upload %d %v", st, f)
	}
	path := "/api/v1/files/" + f["id"].(string) + "/editing"
	type editing struct {
		Editors []struct {
			UserID string `json:"userId"`
			Name   string `json:"name"`
		} `json:"editors"`
		VersionNo int `json:"versionNo"`
	}
	beat := func(c *client) editing {
		t.Helper()
		var out editing
		if st := c.call("POST", path, map[string]any{}, &out); st != 200 {
			t.Fatalf("heartbeat %d", st)
		}
		return out
	}

	if got := beat(a); len(got.Editors) != 0 || got.VersionNo != 1 {
		t.Fatalf("alone: %+v", got)
	}
	if got := beat(b); len(got.Editors) != 1 || got.Editors[0].UserID != a.id() || got.Editors[0].Name != "Alice" {
		t.Fatalf("Bob should see Alice: %+v", got)
	}
	if got := beat(a); len(got.Editors) != 1 || got.Editors[0].UserID != b.id() {
		t.Fatalf("Alice should see Bob, not herself: %+v", got)
	}
	// Someone without access to the file learns nothing about it.
	if st := outsider.call("POST", path, map[string]any{}, nil); st != 404 {
		t.Fatalf("outsider: %d", st)
	}
	// Bob saves a new version and leaves: Alice is alone and sees version 2.
	if st, _ := driveUpload(e, b, "replace="+f["id"].(string), "memo.docx", "v2"); st != 201 && st != 200 {
		t.Fatalf("replace %d", st)
	}
	if st := b.call("DELETE", path, nil, nil); st != 204 && st != 200 {
		t.Fatalf("leave %d", st)
	}
	if got := beat(a); len(got.Editors) != 0 || got.VersionNo != 2 {
		t.Fatalf("after Bob left: %+v", got)
	}
}
