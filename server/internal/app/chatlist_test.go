package app

import (
	"encoding/json"
	"testing"
)

// The chat list (read in a few batched queries) says the same about each chat
// as opening that chat on its own.
func TestChatListMatchesEachChat(t *testing.T) {
	e := newEnv(t)
	bob := e.register("Bob", "web")
	carol := e.register("Carol", "web")
	dan := e.register("Dan", "web")
	_, org := setupOrg(e, bob, carol, dan)
	var direct, group, empty map[string]any
	bob.call("POST", "/api/v1/conversations/direct", map[string]any{"userId": carol.user["id"]}, &direct)
	bob.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": org, "name": "ทีม", "memberIds": []string{carol.user["id"].(string), dan.user["id"].(string)}}, &group)
	bob.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": org, "name": "เงียบ", "memberIds": []string{dan.user["id"].(string)}}, &empty)
	carol.call("POST", "/api/v1/conversations/"+direct["id"].(string)+"/messages", map[string]any{"type": "text", "body": "สวัสดี", "clientMsgId": "c1"}, nil)
	dan.call("POST", "/api/v1/conversations/"+group["id"].(string)+"/messages", map[string]any{"type": "text", "body": "ประชุม 9 โมง", "clientMsgId": "d1"}, nil)
	bob.call("POST", "/api/v1/conversations/"+group["id"].(string)+"/mute", map[string]any{"muted": true}, nil)

	var list []map[string]any
	if st := bob.call("GET", "/api/v1/conversations", nil, &list); st != 200 || len(list) != 3 {
		t.Fatal("list", st, len(list))
	}
	fields := []string{"id", "type", "orgId", "name", "peerId", "peerAvatarFileId", "lastSeq", "lastReadSeq", "unread", "muted", "myRole", "memberCount", "updatedAt", "secret", "retentionSeconds", "lastMessage"}
	for _, c := range list {
		var one map[string]any
		bob.call("GET", "/api/v1/conversations/"+c["id"].(string), nil, &one)
		for _, f := range fields {
			a, _ := json.Marshal(c[f])
			b, _ := json.Marshal(one[f])
			if string(a) != string(b) {
				t.Errorf("%s %s: list %s, chat %s", c["name"], f, a, b)
			}
		}
	}
	for i := 1; i < len(list); i++ { // newest activity first
		if list[i]["updatedAt"].(float64) > list[i-1]["updatedAt"].(float64) {
			t.Error("not newest first", list[i-1]["name"], list[i]["name"])
		}
	}
}
