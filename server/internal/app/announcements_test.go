package app

import (
	"testing"
)

func TestAnnouncements(t *testing.T) {
	e := newEnv(t)
	hrd := e.register("HRD", "web")
	nurse := e.register("Nurse", "web")
	clerk := e.register("Clerk", "web")
	var org map[string]any
	hrd.call("POST", "/api/v1/orgs", map[string]any{"name": "รพ."}, &org)
	orgID := org["id"].(string)
	for _, c := range []*client{nurse, clerk} {
		c.call("POST", "/api/v1/orgs/join", map[string]any{"inviteCode": org["inviteCode"]}, nil)
	}
	// Nursing > OPD; the nurse works in OPD, the clerk elsewhere.
	var nursing, opd, office map[string]any
	hrd.call("POST", "/api/v1/orgs/"+orgID+"/departments", map[string]any{"name": "กลุ่มงานการพยาบาล"}, &nursing)
	hrd.call("POST", "/api/v1/orgs/"+orgID+"/departments", map[string]any{"name": "งานผู้ป่วยนอก", "parentId": nursing["id"]}, &opd)
	hrd.call("POST", "/api/v1/orgs/"+orgID+"/departments", map[string]any{"name": "ธุรการ"}, &office)
	hrd.call("PATCH", "/api/v1/orgs/"+orgID+"/members/"+nurse.id(), map[string]any{"departmentId": opd["id"]}, nil)
	hrd.call("PATCH", "/api/v1/orgs/"+orgID+"/members/"+clerk.id(), map[string]any{"departmentId": office["id"]}, nil)
	base := "/api/v1/orgs/" + orgID + "/announcements"

	t.Run("only owners and admins announce", func(t *testing.T) {
		if st := nurse.call("POST", base, map[string]any{"title": "x", "body": "y"}, nil); st != 403 {
			t.Fatalf("member announcing: %d", st)
		}
		if st := hrd.call("POST", base, map[string]any{"title": " ", "body": "y"}, nil); st != 400 {
			t.Fatalf("empty title: %d", st)
		}
	})

	var all, nursingOnly map[string]any
	t.Run("everyone gets an org-wide announcement and a notification", func(t *testing.T) {
		if st := hrd.call("POST", base, map[string]any{"title": "ปิดลิฟต์ตึก 2", "body": "เสาร์นี้ 08:00–12:00", "requireAck": true, "pinned": true}, &all); st != 201 {
			t.Fatalf("create: %d %v", st, all)
		}
		if all["stats"].(map[string]any)["recipients"] != float64(3) {
			t.Fatalf("recipients: %v", all["stats"])
		}
		var list []map[string]any
		nurse.call("GET", base, nil, &list)
		if len(list) != 1 || list[0]["title"] != "ปิดลิฟต์ตึก 2" || list[0]["requireAck"] != true || list[0]["pinned"] != true || list[0]["authorName"] != "HRD" {
			t.Fatalf("nurse list: %v", list)
		}
		if list[0]["readAt"] != nil || list[0]["ackedAt"] != nil || list[0]["stats"] != nil {
			t.Fatalf("receipt/stats for a member: %v", list[0])
		}
		var mine []map[string]any
		hrd.call("GET", base, nil, &mine)
		if mine[0]["readAt"] == nil || mine[0]["ackedAt"] == nil {
			t.Fatalf("author must not be asked to acknowledge their own announcement: %v", mine[0])
		}
		var hn map[string]any
		hrd.call("GET", "/api/v1/notifications", nil, &hn)
		for _, n := range hn["items"].([]any) {
			if n.(map[string]any)["type"] == "announcement.new" {
				t.Fatalf("author notified of own announcement: %v", n)
			}
		}
		var notes map[string]any
		nurse.call("GET", "/api/v1/notifications", nil, &notes)
		items := notes["items"].([]any)
		if len(items) == 0 || items[0].(map[string]any)["type"] != "announcement.new" || items[0].(map[string]any)["data"].(map[string]any)["announcementId"] != all["id"] {
			t.Fatalf("notification: %v", notes)
		}
	})

	t.Run("a department announcement reaches its sub-departments only", func(t *testing.T) {
		if st := hrd.call("POST", base, map[string]any{"title": "อบรม CPR", "body": "พยาบาลทุกคน", "departmentIds": []string{nursing["id"].(string)}}, &nursingOnly); st != 201 {
			t.Fatalf("create: %d", st)
		}
		if nursingOnly["stats"].(map[string]any)["recipients"] != float64(1) || nursingOnly["audience"].([]any)[0] != "กลุ่มงานการพยาบาล" {
			t.Fatalf("audience: %v", nursingOnly)
		}
		var nl, cl []map[string]any
		nurse.call("GET", base, nil, &nl)
		clerk.call("GET", base, nil, &cl)
		if len(nl) != 2 || len(cl) != 1 {
			t.Fatalf("nurse sees %d, clerk sees %d", len(nl), len(cl))
		}
		// Pinned first, then newest.
		if nl[0]["id"] != all["id"] {
			t.Fatalf("pinned not first: %v", nl[0]["title"])
		}
		if st := clerk.call("POST", "/api/v1/announcements/"+nursingOnly["id"].(string)+"/read", nil, nil); st != 404 {
			t.Fatalf("non-recipient read: %d", st)
		}
		if st := hrd.call("POST", base, map[string]any{"title": "x", "body": "y", "departmentIds": []string{"nope"}}, nil); st != 400 {
			t.Fatalf("unknown department: %d", st)
		}
	})

	t.Run("read and acknowledge, and HRD sees who has not", func(t *testing.T) {
		id := all["id"].(string)
		if st := nurse.call("POST", "/api/v1/announcements/"+id+"/read", nil, nil); st != 204 {
			t.Fatalf("read: %d", st)
		}
		if st := clerk.call("POST", "/api/v1/announcements/"+id+"/ack", nil, nil); st != 204 {
			t.Fatalf("ack: %d", st)
		}
		var list []map[string]any
		clerk.call("GET", base, nil, &list)
		if list[0]["readAt"] == nil || list[0]["ackedAt"] == nil {
			t.Fatalf("ack does not mark read: %v", list[0])
		}
		var hl []map[string]any
		hrd.call("GET", base, nil, &hl)
		var got map[string]any
		for _, a := range hl {
			if a["id"] == id {
				got = a
			}
		}
		// The author counts as read and acknowledged.
		st := got["stats"].(map[string]any)
		if st["recipients"] != float64(3) || st["read"] != float64(3) || st["acked"] != float64(2) {
			t.Fatalf("stats: %v", st)
		}
		var rs []map[string]any
		if code := hrd.call("GET", "/api/v1/announcements/"+id+"/receipts", nil, &rs); code != 200 || len(rs) != 3 {
			t.Fatalf("receipts: %d %v", code, rs)
		}
		// Those who still owe an acknowledgement come first, so HRD can chase them.
		if rs[0]["name"] != "Nurse" || rs[0]["ackedAt"] != nil || rs[0]["readAt"] == nil {
			t.Fatalf("not acknowledged first: %v", rs)
		}
		for _, r := range rs {
			if r["name"] == "Nurse" && r["departmentName"] != "งานผู้ป่วยนอก" {
				t.Fatalf("department: %v", r)
			}
		}
		if code := nurse.call("GET", "/api/v1/announcements/"+id+"/receipts", nil, nil); code != 403 {
			t.Fatalf("member receipts: %d", code)
		}
	})

	t.Run("unpin and delete", func(t *testing.T) {
		id := all["id"].(string)
		if st := nurse.call("PATCH", "/api/v1/announcements/"+id, map[string]any{"pinned": false}, nil); st != 403 {
			t.Fatalf("member unpin: %d", st)
		}
		if st := hrd.call("PATCH", "/api/v1/announcements/"+id, map[string]any{"pinned": false}, nil); st != 204 {
			t.Fatalf("unpin: %d", st)
		}
		var nl []map[string]any
		nurse.call("GET", base, nil, &nl)
		if nl[0]["id"] != nursingOnly["id"] {
			t.Fatalf("newest first after unpin: %v", nl[0]["title"])
		}
		if st := hrd.call("DELETE", "/api/v1/announcements/"+id, nil, nil); st != 204 {
			t.Fatalf("delete: %d", st)
		}
		nurse.call("GET", base, nil, &nl)
		if len(nl) != 1 {
			t.Fatalf("deleted still listed: %d", len(nl))
		}
		if st := nurse.call("POST", "/api/v1/announcements/"+id+"/ack", nil, nil); st != 404 {
			t.Fatalf("ack deleted: %d", st)
		}
	})
}
