package app

import (
	"testing"
	"time"
)

// roles maps user id -> role from a meeting response.
func roles(m map[string]any) map[string]string {
	out := map[string]string{}
	ps, _ := m["participants"].([]any)
	for _, p := range ps {
		pm := p.(map[string]any)
		out[pm["userId"].(string)], _ = pm["role"].(string)
	}
	return out
}

// The organizer picks co-hosts when scheduling, so the meeting can run
// without the organizer ever joining.
func TestCohostsChosenWhenScheduling(t *testing.T) {
	e, _ := newMediaEnv(t)
	b := e.register("Bob", "web")
	c := e.register("Carol", "web")
	d := e.register("Dave", "web")
	e2 := e.register("Erin", "web")
	a, org := setupOrg(e, b, c, d, e2)
	start := time.Now().UnixMilli()
	create := func(body map[string]any) (int, map[string]any) {
		body["orgId"], body["title"], body["startAt"], body["endAt"] = org, "Delegated", start, start+3600_000
		var m map[string]any
		return a.call("POST", "/api/v1/meetings", body, &m), m
	}

	// A co-host must be one of the people invited.
	if st, _ := create(map[string]any{"participantIds": []string{b.id()}, "cohostIds": []string{c.id()}}); st != 400 {
		t.Fatal("co-host who is not invited accepted", st)
	}

	st, m := create(map[string]any{"participantIds": []string{b.id(), c.id(), d.id()}, "cohostIds": []string{b.id(), a.id()}, "lobbyEnabled": true})
	if st != 201 {
		t.Fatal(st, m)
	}
	mid := m["id"].(string)
	base := "/api/v1/meetings/" + mid
	r := roles(m)
	if r[b.id()] != "cohost" || r[c.id()] != "member" || r[d.id()] != "member" {
		t.Fatal("roles after create", r)
	}

	// The organizer never joins: the co-host goes straight in and lets others in.
	if st, _ := joinStatus(b, mid); st != 200 {
		t.Fatal("co-host held in lobby", st)
	}
	if st, out := joinStatus(c, mid); st != 202 || out["status"] != "waiting" {
		t.Fatal(st, out)
	}
	if st := b.call("POST", base+"/lobby/"+c.id(), map[string]any{"decision": "admit"}, nil); st != 204 {
		t.Fatal("co-host cannot admit", st)
	}
	if st, _ := joinStatus(c, mid); st != 200 {
		t.Fatal("admitted user not let in", st)
	}

	// Editing: only the organizer changes co-hosts; leaving cohostIds out keeps them.
	if st := b.call("PATCH", base, map[string]any{"cohostIds": []string{b.id(), c.id()}}, nil); st != 403 {
		t.Fatal("co-host changed co-hosts", st)
	}
	if st := a.call("PATCH", base, map[string]any{"title": "Delegated 2"}, &m); st != 200 || roles(m)[b.id()] != "cohost" {
		t.Fatal("roles lost on edit", st, roles(m))
	}
	if st := a.call("PATCH", base, map[string]any{"cohostIds": []string{c.id()}}, &m); st != 200 {
		t.Fatal(st, m)
	}
	if r := roles(m); r[b.id()] != "member" || r[c.id()] != "cohost" {
		t.Fatal("roles after edit", r)
	}
	// Uninviting a co-host in the same edit is refused rather than half applied.
	if st := a.call("PATCH", base, map[string]any{"participantIds": []string{b.id(), d.id()}, "cohostIds": []string{c.id()}}, nil); st != 400 {
		t.Fatal("co-host removed from the invite list accepted", st)
	}
	// A newly invited person can be made co-host in one edit.
	if st := a.call("PATCH", base, map[string]any{"participantIds": []string{b.id(), c.id(), d.id(), e2.id()}, "cohostIds": []string{e2.id()}}, &m); st != 200 {
		t.Fatal(st, m)
	}
	if r := roles(m); r[e2.id()] != "cohost" || r[c.id()] != "member" {
		t.Fatal("roles after inviting a co-host", r)
	}
}
