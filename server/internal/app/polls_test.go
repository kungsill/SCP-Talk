package app

import "testing"

func TestPollsTypingWebPush(t *testing.T) {
	e := newEnv(t)
	bob := e.register("Bob", "web")
	carol := e.register("Carol", "web")
	dan := e.register("Dan", "web")
	_, org := setupOrg(e, bob, carol, dan)
	var conv map[string]any
	bob.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": org, "name": "ทีม", "memberIds": []string{carol.user["id"].(string)}}, &conv)
	cid := conv["id"].(string)

	type option struct {
		ID     string `json:"id"`
		Count  int    `json:"count"`
		Mine   bool   `json:"mine"`
		Voters []any  `json:"voters"`
	}
	type poll struct {
		ID       string   `json:"id"`
		Closed   bool     `json:"closed"`
		Voters   int      `json:"voters"`
		CanClose bool     `json:"canClose"`
		Options  []option `json:"options"`
	}
	var created struct {
		Poll    poll           `json:"poll"`
		Message map[string]any `json:"message"`
	}
	if st := bob.call("POST", "/api/v1/conversations/"+cid+"/polls", map[string]any{"question": "กินข้าวที่ไหน", "options": []string{"โรงอาหาร", "ร้านป้า", "โรงอาหาร"}}, &created); st != 201 || len(created.Poll.Options) != 2 || created.Message["pollId"] != created.Poll.ID {
		t.Fatal("create", st, created)
	}
	if st := bob.call("POST", "/api/v1/conversations/"+cid+"/polls", map[string]any{"question": "x", "options": []string{"a"}}, nil); st != 400 {
		t.Fatal("one option", st)
	}
	p := created.Poll
	vote := func(c *client, ids []string, want int) poll {
		t.Helper()
		var out poll
		if st := c.call("POST", "/api/v1/polls/"+p.ID+"/vote", map[string]any{"optionIds": ids}, &out); st != want {
			t.Fatal("vote", st, out)
		}
		return out
	}
	vote(carol, []string{p.Options[0].ID, p.Options[1].ID}, 400) // single choice
	got := vote(carol, []string{p.Options[0].ID}, 200)
	if got.Options[0].Count != 1 || !got.Options[0].Mine || len(got.Options[0].Voters) != 1 || got.Voters != 1 {
		t.Fatal("after vote", got)
	}
	got = vote(carol, []string{p.Options[1].ID}, 200) // change
	if got.Options[0].Count != 0 || got.Options[1].Count != 1 {
		t.Fatal("changed vote", got)
	}
	vote(dan, []string{p.Options[0].ID}, 404) // not in the chat
	if st := carol.call("POST", "/api/v1/polls/"+p.ID+"/close", nil, nil); st != 403 {
		t.Fatal("non-creator closed", st)
	}
	if st := bob.call("POST", "/api/v1/polls/"+p.ID+"/close", nil, &got); st != 200 || !got.Closed {
		t.Fatal("close", st, got)
	}
	vote(carol, []string{p.Options[0].ID}, 409)

	// Typing goes to the others; outsiders cannot send it.
	if st := carol.call("POST", "/api/v1/conversations/"+cid+"/typing", nil, nil); st != 204 {
		t.Fatal("typing", st)
	}
	if st := dan.call("POST", "/api/v1/conversations/"+cid+"/typing", nil, nil); st != 404 {
		t.Fatal("outsider typing", st)
	}

	// Web Push: the server has a key; subscriptions are checked.
	var key map[string]string
	if st := bob.call("GET", "/api/v1/push/web/key", nil, &key); st != 200 || len(key["publicKey"]) < 80 {
		t.Fatal("vapid key", st, key)
	}
	good := map[string]any{"endpoint": "https://push.example.test/abc", "keys": map[string]string{"p256dh": "BOrx4tNT0jKpEsDgCaEV1mFw2KpEEa0yZt8wqXTjvT_9b8Yx2s4kx8nA8U0Xg2xR2KkOt1i8vQfO7u3b1sFz3Hs", "auth": "AAAAAAAAAAAAAAAAAAAAAA"}}
	if st := bob.call("POST", "/api/v1/push/web", good, nil); st != 204 {
		t.Fatal("subscribe", st)
	}
	bad := map[string]any{"endpoint": "http://push.example.test/abc", "keys": good["keys"]}
	if st := bob.call("POST", "/api/v1/push/web", bad, nil); st != 400 {
		t.Fatal("http endpoint accepted", st)
	}
	if st := bob.call("DELETE", "/api/v1/push/web", good, nil); st != 204 {
		t.Fatal("unsubscribe", st)
	}
}
