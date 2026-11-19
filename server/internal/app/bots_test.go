package app

import (
	"image/color"
	"net/url"
	"strings"
	"testing"
)

func TestChatBotMenusPrivateRoomsAndNotify(t *testing.T) {
	e := newEnv(t)
	nurse := e.register("Nurse", "web")
	other := e.register("Other", "web")
	outsider := e.register("Outsider", "web")
	owner, org := setupOrg(e, nurse, other)
	var app map[string]any
	if st := owner.call("POST", "/api/v1/notify/apps", map[string]any{"orgId": org, "name": "Refer", "origin": "https://refer.example.test"}, &app); st != 201 {
		t.Fatal(st, app)
	}
	appID := app["app"].(map[string]any)["id"].(string)
	token := app["token"].(string)
	input := map[string]any{"appId": appID, "name": "บอตเวรรีเฟอร์", "welcome": "ยินดีต้อนรับ เลือกเมนูได้เลย", "description": "จองเวรและรับแจ้งเตือน", "enabled": true, "actions": []map[string]string{
		{"label": "ช่วยเหลือ", "type": "reply", "reply": "ติดต่อผู้ดูแลเวรที่หน่วยงาน", "keyword": "help"},
		{"label": "จองเวร", "type": "link", "url": "https://refer.example.test/bookings"},
	}}
	if st := nurse.call("POST", "/api/v1/bots", input, nil); st != 403 {
		t.Fatal("member created bot", st)
	}
	var bot map[string]any
	if st := owner.call("POST", "/api/v1/bots", input, &bot); st != 201 {
		t.Fatal(st, bot)
	}
	botID := bot["id"].(string)
	botUser := bot["userId"].(string)
	if st := owner.call("POST", "/api/v1/bots", input, nil); st != 409 {
		t.Fatal("duplicate bot", st)
	}
	bad := map[string]any{}
	for k, v := range input {
		bad[k] = v
	}
	bad["actions"] = []map[string]string{{"label": "bad", "type": "link", "url": "https://evil.test"}}
	if st := owner.call("PUT", "/api/v1/bots/"+botID, bad, nil); st != 400 {
		t.Fatal("cross-origin link", st)
	}
	if st := outsider.call("GET", "/api/v1/bots?orgId="+org, nil, nil); st != 404 {
		t.Fatal("other organization discovered bots", st)
	}
	if st := outsider.call("POST", "/api/v1/bots/"+botID+"/open", nil, nil); st != 404 {
		t.Fatal(st)
	}
	open := func(c *client) string {
		t.Helper()
		var out map[string]string
		if st := c.call("POST", "/api/v1/bots/"+botID+"/open", nil, &out); st != 200 {
			t.Fatal(st, out)
		}
		return out["conversationId"]
	}
	cid := open(nurse)
	if open(nurse) != cid {
		t.Fatal("reopening created a duplicate room")
	}
	if open(other) == cid {
		t.Fatal("two people shared a bot room")
	}
	if st := other.call("GET", "/api/v1/conversations/"+cid+"/messages", nil, nil); st != 404 {
		t.Fatal("another member read private room", st)
	}
	var room map[string]any
	if st := nurse.call("GET", "/api/v1/conversations/"+cid, nil, &room); st != 200 || room["bot"] == nil {
		t.Fatal(st, room)
	}
	var messages []map[string]any
	get := func() {
		t.Helper()
		if st := nurse.call("GET", "/api/v1/conversations/"+cid+"/messages", nil, &messages); st != 200 {
			t.Fatal(st)
		}
	}
	get()
	if len(messages) != 1 || messages[0]["body"] != input["welcome"] || messages[0]["senderId"] != botUser {
		t.Fatal("welcome", messages)
	}
	command := map[string]string{"clientMsgId": "help-once", "body": "help"}
	if st := nurse.call("POST", "/api/v1/conversations/"+cid+"/messages", command, nil); st != 201 {
		t.Fatal(st)
	}
	if st := nurse.call("POST", "/api/v1/conversations/"+cid+"/messages", command, nil); st != 200 {
		t.Fatal(st)
	}
	get()
	if len(messages) != 3 || messages[2]["body"] != "ติดต่อผู้ดูแลเวรที่หน่วยงาน" {
		t.Fatal("command reply/idempotency", messages)
	}
	if st := nurse.call("POST", "/api/v1/conversations/"+cid+"/bot-actions/1", map[string]string{"clientMsgId": "link-once"}, nil); st != 201 {
		t.Fatal(st)
	}
	get()
	if len(messages) != 5 || messages[4]["botActions"] == nil {
		t.Fatal("link card", messages)
	}
	if st := nurse.call("POST", "/api/v1/conversations/"+cid+"/calls", map[string]string{"kind": "audio"}, nil); st != 400 {
		t.Fatal("called a bot", st)
	}
	if st, _, _ := nurse.raw("POST", "/api/v1/bots/"+botID+"/avatar", "image/png", pngBytes(t, color.White)); st != 403 {
		t.Fatal("member changed bot photo", st)
	}
	if st, _, _ := owner.raw("POST", "/api/v1/bots/"+botID+"/avatar", "image/png", pngBytes(t, color.White)); st != 200 {
		t.Fatal("admin photo upload", st)
	}
	if st, _, _ := nurse.raw("GET", "/api/v1/users/"+botUser+"/avatar", "", nil); st != 200 {
		t.Fatal("member could not read bot photo", st)
	}
	if st, _, _ := outsider.raw("GET", "/api/v1/users/"+botUser+"/avatar", "", nil); st != 404 {
		t.Fatal("photo leaked to other organization", st)
	}
	// A bot is not a staff account and cannot sign in.
	if st := e.call("", "POST", "/api/v1/auth/login", map[string]string{"email": botUser + "@bots.invalid", "password": "Passw0rd!"}, nil); st != 401 {
		t.Fatal("bot login", st)
	}
	var link map[string]any
	e.call(token, "POST", "/api/v1/notify/connections", map[string]string{"externalId": "refer-nurse"}, &link)
	u, _ := url.Parse(link["connectUrl"].(string))
	code := u.Path[strings.LastIndex(u.Path, "/")+1:]
	if st := nurse.call("POST", "/api/v1/notify/consent/"+code, nil, nil); st != 204 {
		t.Fatal(st)
	}
	var state map[string]any
	e.call(token, "GET", "/api/v1/notify/connections/"+link["id"].(string), nil, &state)
	event := map[string]any{"recipientId": state["recipientId"], "eventId": "booking:25", "title": "จองเวรสำเร็จ", "body": "วันที่ 25 พฤศจิกายน", "url": "https://refer.example.test/bookings/25"}
	for i := 0; i < 2; i++ {
		if st := e.call(token, "POST", "/api/v1/notify/send", event, nil); st != 202 {
			t.Fatal(st)
		}
	}
	get()
	if len(messages) != 6 || !strings.Contains(messages[5]["body"].(string), "จองเวรสำเร็จ") || messages[5]["botActions"] == nil {
		t.Fatal("notification was not mirrored exactly once", messages)
	}
	var notifications struct {
		Items []struct {
			Type string
			Data map[string]string
		}
	}
	nurse.call("GET", "/api/v1/notifications?type=notify.external", nil, &notifications)
	if len(notifications.Items) != 1 || notifications.Items[0].Data["conversationId"] != cid {
		t.Fatal("notification did not link to bot chat", notifications)
	}
	input["enabled"] = false
	if st := owner.call("PUT", "/api/v1/bots/"+botID, input, nil); st != 200 {
		t.Fatal(st)
	}
	if st := nurse.call("POST", "/api/v1/conversations/"+cid+"/messages", map[string]string{"clientMsgId": "paused", "body": "help"}, nil); st != 409 {
		t.Fatal("paused bot replied", st)
	}
	input["enabled"] = true
	owner.call("PUT", "/api/v1/bots/"+botID, input, nil)
	if st := owner.call("DELETE", "/api/v1/orgs/"+org+"/members/"+nurse.id(), nil, nil); st != 204 {
		t.Fatal("remove member", st)
	}
	if st := nurse.call("GET", "/api/v1/conversations/"+cid+"/messages", nil, nil); st != 404 {
		t.Fatal("removed member read bot room", st)
	}
	if st := e.call(token, "POST", "/api/v1/notify/send", event, nil); st != 404 {
		t.Fatal("notification reached removed member", st)
	}
}
