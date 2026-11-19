package app

import (
	"net/url"
	"strings"
	"sync"
	"testing"
)

func TestSCPNotifyConsentAndDelivery(t *testing.T) {
	e := newEnv(t)
	b := e.register("Nurse", "web")
	outsider := e.register("Outsider", "web")
	a, org := setupOrg(e, b)
	var created map[string]any
	body := map[string]any{"orgId": org, "name": "Refer SCP", "origin": "https://refer.example.test"}
	if st := b.call("POST", "/api/v1/notify/apps", body, nil); st != 403 {
		t.Fatal("member created app", st)
	}
	if st := a.call("POST", "/api/v1/notify/apps", body, &created); st != 201 {
		t.Fatal(st, created)
	}
	token := created["token"].(string)
	appID := created["app"].(map[string]any)["id"].(string)
	if st := e.call(token, "GET", "/api/v1/me", nil, nil); st != 401 {
		t.Fatal("app key became a staff session", st)
	}
	var listed []map[string]any
	a.call("GET", "/api/v1/notify/apps?orgId="+org, nil, &listed)
	if len(listed) != 1 || listed[0]["token"] != nil || listed[0]["tokenHash"] != nil {
		t.Fatal("key exposure", listed)
	}
	if st := b.call("POST", "/api/v1/notify/apps/"+appID+"/test", nil, nil); st != 403 {
		t.Fatal("member sent admin test", st)
	}
	if st := b.call("POST", "/api/v1/notify/apps/"+appID+"/rotate-token", nil, nil); st != 403 {
		t.Fatal("member rotated app key", st)
	}
	if st := a.call("POST", "/api/v1/notify/apps/"+appID+"/test", nil, nil); st != 201 {
		t.Fatal("admin test", st)
	}
	link := func(external string) (string, string) {
		t.Helper()
		var out map[string]any
		if st := e.call(token, "POST", "/api/v1/notify/connections", map[string]string{"externalId": external}, &out); st != 201 {
			t.Fatal(st, out)
		}
		u, _ := url.Parse(out["connectUrl"].(string))
		parts := strings.Split(u.Path, "/")
		return out["id"].(string), parts[len(parts)-1]
	}
	status := func(id string) map[string]any {
		t.Helper()
		var out map[string]any
		if st := e.call(token, "GET", "/api/v1/notify/connections/"+id, nil, &out); st != 200 {
			t.Fatal(st, out)
		}
		return out
	}
	id, code := link("refer-user-25")
	if status(id)["status"] != "pending" {
		t.Fatal("consent was not pending")
	}
	consent := "/api/v1/notify/consent/" + code
	if st := outsider.call("GET", consent, nil, nil); st != 404 {
		t.Fatal("other organization inspected consent", st)
	}
	if st := outsider.call("POST", consent, nil, nil); st != 404 {
		t.Fatal("other organization approved consent", st)
	}
	if st := b.call("GET", consent, nil, nil); st != 200 {
		t.Fatal("failed inspection", st)
	}
	if status(id)["status"] != "pending" {
		t.Fatal("inspection granted consent")
	}
	if st := b.call("POST", consent, nil, nil); st != 204 {
		t.Fatal("consent", st)
	}
	if st := a.call("POST", consent, nil, nil); st != 404 {
		t.Fatal("consent reused", st)
	}
	sub := status(id)["recipientId"].(string)
	payload := map[string]any{"recipientId": sub, "eventId": "booking-25-created", "title": "จองเวรสำเร็จ", "body": "เวรวันที่ 25 พฤศจิกายน", "url": "https://refer.example.test/booking/25"}
	var sent map[string]any
	if st := e.call(token, "POST", "/api/v1/notify/send", payload, &sent); st != 202 {
		t.Fatal(st, sent)
	}
	if sent["duplicate"] != false {
		t.Fatal(sent)
	}
	notification := sent["notificationId"]
	var retry map[string]any
	if st := e.call(token, "POST", "/api/v1/notify/send", payload, &retry); st != 202 || retry["notificationId"] != notification || retry["duplicate"] != true {
		t.Fatal("retry duplicated notification", st, retry)
	}
	payload["body"] = "changed"
	if st := e.call(token, "POST", "/api/v1/notify/send", payload, nil); st != 409 {
		t.Fatal("event key conflict accepted", st)
	}
	payload["body"] = "เวรวันที่ 25 พฤศจิกายน"
	for _, bad := range []string{"https://evil.test/", "javascript:alert(1)", "https://refer.example.test.evil.test/", "https://user@refer.example.test/"} {
		payload["url"] = bad
		if st := e.call(token, "POST", "/api/v1/notify/send", payload, nil); st != 400 {
			t.Fatal("bad link accepted", bad, st)
		}
	}
	payload["url"] = "https://refer.example.test/booking/25"
	var inbox struct {
		Items []struct {
			ID, Type, Title, Body string
			Data                  map[string]string
		}
	}
	if st := b.call("GET", "/api/v1/notifications", nil, &inbox); st != 200 {
		t.Fatal(st)
	}
	found := 0
	for _, n := range inbox.Items {
		if n.Type == "notify.external" {
			found++
			if n.ID != notification || n.Title != "Refer SCP · จองเวรสำเร็จ" || n.Data["externalUrl"] != payload["url"] {
				t.Fatal(n)
			}
		}
	}
	if found != 1 {
		t.Fatal("inbox did not contain exactly one delivery", inbox)
	}
	a.call("GET", "/api/v1/notify/apps?orgId="+org, nil, &listed)
	if listed[0]["subscribers"] != float64(1) || listed[0]["deliveries"] != float64(1) || listed[0]["lastSentAt"] == nil {
		t.Fatal("incorrect app statistics", listed)
	}
	if st := a.call("DELETE", "/api/v1/notify/subscriptions/"+sub, nil, nil); st != 404 {
		t.Fatal("another person unsubscribed", st)
	}
	if st := b.call("DELETE", "/api/v1/notify/subscriptions/"+sub, nil, nil); st != 204 {
		t.Fatal(st)
	}
	if status(id)["status"] != "revoked" {
		t.Fatal("unsubscribe status")
	}
	payload["eventId"] = "after-unsubscribe"
	if st := e.call(token, "POST", "/api/v1/notify/send", payload, nil); st != 404 {
		t.Fatal("sent after unsubscribe", st)
	}
	// Reconnecting makes a new recipient handle and does not reactivate old status links.
	id2, code2 := link("refer-user-25")
	if st := b.call("POST", "/api/v1/notify/consent/"+code2, nil, nil); st != 204 {
		t.Fatal(st)
	}
	newSub := status(id2)["recipientId"].(string)
	if newSub == sub || status(id)["status"] != "revoked" {
		t.Fatal("old connection became active again")
	}
	var rotated map[string]string
	if st := a.call("POST", "/api/v1/notify/apps/"+appID+"/rotate-token", nil, &rotated); st != 200 {
		t.Fatal(st, rotated)
	}
	if st := e.call(token, "GET", "/api/v1/notify/connections/"+id2, nil, nil); st != 401 {
		t.Fatal("old key survived rotation", st)
	}
	token = rotated["token"]
	if status(id2)["recipientId"] != newSub {
		t.Fatal("rotation lost subscription")
	}
	payload["recipientId"] = newSub
	// Concurrent retransmits must result in one saved notification.
	payload["eventId"] = "concurrent"
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if st := e.call(token, "POST", "/api/v1/notify/send", payload, nil); st != 202 {
				t.Errorf("concurrent send: %d", st)
			}
		}()
	}
	wg.Wait()
	if st := a.call("DELETE", "/api/v1/notify/apps/"+appID, nil, nil); st != 204 {
		t.Fatal(st)
	}
	if st := e.call(token, "POST", "/api/v1/notify/send", payload, nil); st != 401 {
		t.Fatal("revoked app key still worked", st)
	}
}

func TestSCPNotifyExpiredAndAppIsolation(t *testing.T) {
	e := newEnv(t)
	b := e.register("Nurse", "web")
	a, org := setupOrg(e, b)
	create := func(name string) string {
		t.Helper()
		var out map[string]any
		if st := a.call("POST", "/api/v1/notify/apps", map[string]string{"orgId": org, "name": name, "origin": "https://off.example.test"}, &out); st != 201 {
			t.Fatal(st, out)
		}
		return out["token"].(string)
	}
	one, two := create("One"), create("Two")
	var link map[string]any
	e.call(one, "POST", "/api/v1/notify/connections", map[string]string{"externalId": "1"}, &link)
	id := link["id"].(string)
	u, _ := url.Parse(link["connectUrl"].(string))
	code := u.Path[strings.LastIndex(u.Path, "/")+1:]
	if st := e.call(two, "GET", "/api/v1/notify/connections/"+id, nil, nil); st != 404 {
		t.Fatal("another app read status", st)
	}
	if _, err := e.app.Server.DB.Exec(t.Context(), `UPDATE notify_connections SET expires_at=0 WHERE id=?`, id); err != nil {
		t.Fatal(err)
	}
	if st := b.call("POST", "/api/v1/notify/consent/"+code, nil, nil); st != 404 {
		t.Fatal("expired consent accepted", st)
	}
}
