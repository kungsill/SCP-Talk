package app

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestAssistantToolsIdentityDraftsAndNotify(t *testing.T) {
	secret := strings.Repeat("s", 48)
	t.Setenv("SCP_ASSISTANT_BRIDGE_TEST", secret)
	var mu sync.Mutex
	actors := []string{}
	wrongActor := false
	complete := false
	bridge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		stamp, nonce := r.Header.Get("X-SCP-Timestamp"), r.Header.Get("X-SCP-Nonce")
		mac := hmac.New(sha256.New, []byte(secret))
		mac.Write([]byte(stamp + "\n" + nonce + "\n"))
		mac.Write(raw)
		if !hmac.Equal([]byte(hex.EncodeToString(mac.Sum(nil))), []byte(r.Header.Get("X-SCP-Signature"))) {
			t.Error("invalid bridge signature")
			http.Error(w, "signature", 403)
			return
		}
		var in struct{ Operation, Actor, RequestID, From, To, Kind string }
		json.Unmarshal(raw, &in)
		mu.Lock()
		defer mu.Unlock()
		actors = append(actors, in.Actor)
		actor := in.Actor
		if wrongActor {
			actor = "somebody-else"
		}
		out := map[string]any{"actor": actor, "items": []map[string]string{{"date": in.From, "label": "เวรของ " + in.Actor, "start": "08:00", "end": "16:00", "status": "ตารางทางการ"}}}
		if in.Operation == "prepare" {
			out = map[string]any{"actor": actor, "summary": "ร่างของ " + in.Actor + " ยังไม่บันทึก", "expiresAt": time.Now().Add(10 * time.Minute).UnixMilli(), "handoffUrl": "http://" + r.Host + "/assistant-review?draft=" + in.RequestID}
		}
		if in.Operation == "draft-status" {
			status := "prepared"
			if complete {
				status = "completed"
			}
			out = map[string]any{"actor": actor, "status": status, "summary": "ต้นทางบันทึกคำขอแล้ว"}
		}
		json.NewEncoder(w).Encode(out)
	}))
	defer bridge.Close()
	e := newEnv(t)
	nurse := e.register("Nurse", "web")
	other := e.register("Other", "web")
	outsider := e.register("Outsider", "web")
	admin, org := setupOrg(e, nurse, other)
	must := func(status, want int) {
		t.Helper()
		if status != want {
			t.Fatalf("got %d want %d", status, want)
		}
	}
	var assistant map[string]any
	must(admin.call("POST", "/api/v1/assistant/enable", map[string]any{"orgId": org}, &assistant), 200)
	must(admin.call("PUT", "/api/v1/assistant/access", map[string]any{"orgId": org, "pilotOnly": true, "userIds": []string{}}, nil), 200)
	must(nurse.call("POST", "/api/v1/assistant/open", map[string]string{"orgId": org}, nil), 403)
	must(admin.call("PUT", "/api/v1/assistant/access", map[string]any{"orgId": org, "pilotOnly": true, "userIds": []string{nurse.id(), other.id()}}, nil), 200)
	must(nurse.call("PUT", "/api/v1/assistant/access", map[string]any{"orgId": org}, nil), 403)
	must(admin.call("PUT", "/api/v1/assistant/access", map[string]any{"orgId": org, "pilotOnly": true, "userIds": []string{outsider.id()}}, nil), 400)
	var source map[string]any
	input := map[string]any{"orgId": org, "kind": "ipd", "name": "IPD test", "baseUrl": bridge.URL, "keyEnv": "SCP_ASSISTANT_BRIDGE_TEST", "enabled": true, "allowDrafts": true}
	must(nurse.call("POST", "/api/v1/assistant/connectors", input, nil), 403)
	must(admin.call("POST", "/api/v1/assistant/connectors", input, &source), 200)
	cid := source["id"].(string)
	mapUser := func(c *client, external string) {
		t.Helper()
		must(admin.call("PUT", "/api/v1/assistant/connectors/"+cid+"/accounts", map[string]string{"userId": c.id(), "externalId": external}, nil), 200)
	}
	mapUser(nurse, "ipd-nurse")
	mapUser(other, "ipd-other")
	var result map[string]any
	roster := map[string]string{"orgId": org, "connectorId": cid, "from": "2026-11-25", "to": "2026-11-25"}
	must(nurse.call("POST", "/api/v1/assistant/roster", roster, &result), 200)
	if result["actor"] != "ipd-nurse" {
		t.Fatal("wrong owner", result)
	}
	must(other.call("POST", "/api/v1/assistant/roster", roster, &result), 200)
	if result["actor"] != "ipd-other" {
		t.Fatal("wrong owner", result)
	}
	must(outsider.call("POST", "/api/v1/assistant/roster", roster, nil), 404)
	mu.Lock()
	wrongActor = true
	mu.Unlock()
	must(nurse.call("POST", "/api/v1/assistant/roster", roster, nil), 502)
	mu.Lock()
	wrongActor = false
	mu.Unlock()
	roster["to"] = "2027-11-25"
	must(nurse.call("POST", "/api/v1/assistant/roster", roster, nil), 400)
	roster["to"] = "2026-11-25"
	prepare := func() string {
		t.Helper()
		var draft map[string]any
		must(nurse.call("POST", "/api/v1/assistant/drafts", map[string]any{"orgId": org, "connectorId": cid, "kind": "off", "arguments": map[string]string{"date": "2026-11-25", "reason": "ธุระส่วนตัว"}}, &draft), 201)
		if draft["status"] != "pending" {
			t.Fatal("draft must wait for confirmation")
		}
		if _, exposed := draft["handoffUrl"]; exposed {
			t.Fatal("handoff exposed before review")
		}
		return draft["id"].(string)
	}
	did := prepare()
	must(other.call("POST", "/api/v1/assistant/drafts/"+did+"/confirm", nil, nil), 404)
	var confirmed map[string]any
	must(nurse.call("POST", "/api/v1/assistant/drafts/"+did+"/confirm", nil, &confirmed), 200)
	if !strings.Contains(confirmed["handoffUrl"].(string), "/assistant-review?") {
		t.Fatal(confirmed)
	}
	must(nurse.call("POST", "/api/v1/assistant/drafts/"+did+"/confirm", nil, nil), 200)
	mu.Lock()
	complete = true
	mu.Unlock()
	var drafts []map[string]any
	must(nurse.call("GET", "/api/v1/assistant/drafts?orgId="+org, nil, &drafts), 200)
	if drafts[0]["status"] != "completed" {
		t.Fatal("did not sync receipt", drafts)
	}
	must(nurse.call("GET", "/api/v1/assistant/drafts?orgId="+org, nil, &drafts), 200)
	var room map[string]any
	must(nurse.call("POST", "/api/v1/assistant/open", map[string]string{"orgId": org}, &room), 200)
	conversation := room["conversationId"].(string)
	var messages []map[string]any
	nurse.call("GET", "/api/v1/conversations/"+conversation+"/messages", nil, &messages)
	receipts := 0
	for _, m := range messages {
		if strings.Contains(m["body"].(string), "ผลคำขอจาก IPD test") {
			receipts++
		}
	}
	if receipts != 1 {
		t.Fatal("duplicate/missing receipt", receipts)
	}
	cancelID := prepare()
	must(nurse.call("DELETE", "/api/v1/assistant/drafts/"+cancelID, nil, nil), 200)
	must(nurse.call("POST", "/api/v1/assistant/drafts/"+cancelID+"/confirm", nil, nil), 409)
	staleID := prepare()
	mapUser(nurse, "ipd-rebound")
	must(nurse.call("POST", "/api/v1/assistant/drafts/"+staleID+"/confirm", nil, nil), 409)
	mapUser(nurse, "ipd-nurse")
	// Real Notify consent still governs delivery; routing doesn't give an app a new recipient.
	var app map[string]any
	must(admin.call("POST", "/api/v1/notify/apps", map[string]string{"orgId": org, "name": "IPD", "origin": "https://ipd.example.test"}, &app), 201)
	appID := app["app"].(map[string]any)["id"].(string)
	token := app["token"].(string)
	must(admin.call("PUT", "/api/v1/assistant/notify-routes", map[string]any{"orgId": org, "appId": appID, "toAssistant": true}, nil), 200)
	var connection map[string]any
	must(e.call(token, "POST", "/api/v1/notify/connections", map[string]string{"externalId": "ipd-nurse"}, &connection), 201)
	u, _ := url.Parse(connection["connectUrl"].(string))
	code := strings.TrimPrefix(u.Path, "/notify/connect/")
	must(nurse.call("POST", "/api/v1/notify/consent/"+code, nil, nil), 204)
	var state map[string]any
	must(e.call(token, "GET", "/api/v1/notify/connections/"+connection["id"].(string), nil, &state), 200)
	payload := map[string]string{"recipientId": state["recipientId"].(string), "eventId": "roster-published-1", "title": "ตารางเวรใหม่", "body": "สวัสดีครับ คุณพยาบาล\nตรวจเวรได้เลย"}
	must(e.call(token, "POST", "/api/v1/notify/send", payload, nil), 202)
	must(e.call(token, "POST", "/api/v1/notify/send", payload, nil), 202)
	nurse.call("GET", "/api/v1/conversations/"+conversation+"/messages", nil, &messages)
	count := 0
	for _, m := range messages {
		if strings.Contains(m["body"].(string), "ตารางเวรใหม่") {
			count++
		}
	}
	if count != 1 {
		t.Fatal("notify duplicate/missing", count)
	}
	must(other.call("GET", "/api/v1/conversations/"+conversation+"/messages", nil, nil), 404)
	// A source's authenticated Notify consent can supply the same identity without name matching.
	input["id"], input["notifyAppId"] = cid, appID
	must(admin.call("POST", "/api/v1/assistant/connectors", input, nil), 200)
	must(admin.call("PUT", "/api/v1/assistant/connectors/"+cid+"/accounts", map[string]any{"userId": nurse.id(), "remove": true}, nil), 200)
	must(nurse.call("POST", "/api/v1/assistant/roster", roster, &result), 200)
	if result["actor"] != "ipd-nurse" {
		t.Fatal("consent mapping did not preserve owner", result)
	}
	must(nurse.call("DELETE", "/api/v1/notify/subscriptions/"+state["recipientId"].(string), nil, nil), 204)
	must(nurse.call("POST", "/api/v1/assistant/roster", roster, nil), 409)
}
