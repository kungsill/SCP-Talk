package app

import (
	"testing"
	"time"
)

func TestAutoGroups(t *testing.T) {
	e := newEnv(t)
	bob := e.register("Bob", "web")
	carol := e.register("Carol", "web")
	dan := e.register("Dan", "web")
	admin, org := setupOrg(e, bob, carol, dan)
	base := "/api/v1/orgs/" + org
	id := func(c *client) string { return c.user["id"].(string) }
	dept := func(name, parent string) string {
		var d map[string]any
		body := map[string]any{"name": name}
		if parent != "" {
			body["parentId"] = parent
		}
		if st := admin.call("POST", base+"/departments", body, &d); st != 201 && st != 200 {
			t.Fatal("dept", st, d)
		}
		return d["id"].(string)
	}
	nursing := dept("กลุ่มการพยาบาล", "")
	ward := dept("ผู้ป่วยในชาย", nursing)
	pharmacy := dept("เภสัชกรรม", "")
	move := func(c *client, d string) {
		t.Helper()
		if st := admin.call("PATCH", base+"/members/"+id(c), map[string]any{"departmentId": d}, nil); st != 204 {
			t.Fatal("move", st)
		}
	}
	move(bob, ward)
	move(carol, pharmacy)

	type group struct {
		ID      string `json:"id"`
		Name    string `json:"name"`
		Scope   string `json:"scope"`
		Members int    `json:"members"`
	}
	var groups []group
	if st := bob.call("POST", base+"/auto-groups", map[string]any{"scope": "org", "name": "ตลาดนัด"}, nil); st != 403 {
		t.Fatal("member made an auto group", st)
	}
	admin.call("POST", base+"/auto-groups", map[string]any{"scope": "org", "name": "ตลาดนัด โรงพยาบาลสีชมพู"}, &groups)
	admin.call("POST", base+"/auto-groups", map[string]any{"scope": "all_departments"}, &groups)
	byName := map[string]group{}
	for _, g := range groups {
		byName[g.Name] = g
	}
	// Departments with people of their own get a group; กลุ่มการพยาบาล has none directly.
	if len(groups) != 3 || byName["ตลาดนัด โรงพยาบาลสีชมพู"].Members != 4 || byName["ผู้ป่วยในชาย"].Members != 1 || byName["เภสัชกรรม"].Members != 1 {
		t.Fatal("groups", groups)
	}
	admin.call("POST", base+"/auto-groups", map[string]any{"scope": "all_departments"}, &groups)
	if len(groups) != 3 {
		t.Fatal("made twice", groups)
	}
	admin.call("POST", base+"/auto-groups", map[string]any{"scope": "dept", "departmentId": nursing}, &groups)
	for _, g := range groups {
		byName[g.Name] = g
	}
	if byName["กลุ่มการพยาบาล"].Members != 1 { // Bob, through ผู้ป่วยในชาย
		t.Fatal("parent department group", groups)
	}

	sees := func(c *client, convID string) bool {
		var convs []struct {
			ID string `json:"id"`
		}
		c.call("GET", "/api/v1/conversations", nil, &convs)
		for _, x := range convs {
			if x.ID == convID {
				return true
			}
		}
		return false
	}
	wardGroup := byName["ผู้ป่วยในชาย"].ID
	if !sees(bob, wardGroup) || sees(carol, wardGroup) || sees(dan, wardGroup) {
		t.Fatal("only the department sees its group")
	}
	// Bob invites Dan by hand: the sync keeps him.
	if st := bob.call("POST", "/api/v1/conversations/"+wardGroup+"/members", map[string]any{"userIds": []string{id(dan)}}, nil); st != 200 && st != 204 {
		t.Fatal("invite", st)
	}
	// Carol moves to the ward: she joins its groups and leaves pharmacy's.
	move(carol, ward)
	deadline := time.Now().Add(20 * time.Second)
	for !(sees(carol, wardGroup) && !sees(carol, byName["เภสัชกรรม"].ID)) {
		if time.Now().After(deadline) {
			t.Fatal("moved member not synced")
		}
		time.Sleep(50 * time.Millisecond)
	}
	if !sees(dan, wardGroup) {
		t.Fatal("invited member taken out by the sync")
	}
	// Bob leaves the group himself: the sync does not pull him back.
	if st := bob.call("DELETE", "/api/v1/conversations/"+wardGroup+"/members/"+id(bob), nil, nil); st != 200 && st != 204 {
		t.Fatal("leave", st)
	}
	move(carol, ward) // triggers another sync
	time.Sleep(300 * time.Millisecond)
	if sees(bob, wardGroup) {
		t.Fatal("left member pulled back in")
	}
	// HRD joins a department group to look after it.
	if st := admin.call("POST", base+"/auto-groups/"+wardGroup+"/join", nil, &groups); st != 200 || !sees(admin, wardGroup) {
		t.Fatal("join", st)
	}
}
