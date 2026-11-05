package app

import (
	"testing"
)

func templatesByName(t *testing.T, c *client, org string) map[string]map[string]any {
	t.Helper()
	var list []map[string]any
	if st := c.call("GET", "/api/v1/orgs/"+org+"/approval-templates", nil, &list); st != 200 {
		t.Fatal(st, list)
	}
	out := map[string]map[string]any{}
	for _, x := range list {
		out[x["name"].(string)] = x
	}
	return out
}

func decide(t *testing.T, c *client, id, decision, comment string, want int) map[string]any {
	t.Helper()
	var out map[string]any
	if st := c.call("POST", "/api/v1/approvals/"+id+"/decision", map[string]any{"decision": decision, "comment": comment}, &out); st != want {
		t.Fatalf("%s by %s: %d %v", decision, c.user["displayName"], st, out)
	}
	return out
}

func box(t *testing.T, c *client, org, name string) []map[string]any {
	t.Helper()
	var out []map[string]any
	if st := c.call("GET", "/api/v1/approvals?orgId="+org+"&box="+name, nil, &out); st != 200 {
		t.Fatal(st, out)
	}
	return out
}

func TestApprovalChain(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "web")   // step 1 (any)
	c := e.register("Carol", "web") // step 1 (any)
	d := e.register("Dan", "web")   // step 2 (all)
	cc := e.register("Cindy", "web")
	req := e.register("Rita", "web")
	nosy := e.register("Nosy", "web")
	a, org := setupOrg(e, b, c, d, cc, req, nosy) // Alice is the org owner (admin)

	tpls := templatesByName(t, req, org)
	if len(tpls) != 4 || tpls["ขอลา"] == nil || tpls["เบิกเงิน"] == nil {
		t.Fatal("default templates", tpls)
	}
	// Only admins define templates.
	def := map[string]any{
		"name": "เบิกค่าเดินทาง", "icon": "🚗",
		"fields": []map[string]any{
			{"key": "route", "label": "เส้นทาง", "type": "text", "required": true},
			{"key": "amount", "label": "จำนวนเงิน", "type": "money", "required": true},
			{"key": "kind", "label": "ประเภท", "type": "select", "required": true, "options": []string{"แท็กซี่", "รถส่วนตัว"}},
		},
		"steps": []map[string]any{
			{"name": "หัวหน้างาน", "mode": "any", "approverIds": []string{b.id(), c.id()}},
			{"name": "การเงิน", "mode": "all", "approverIds": []string{d.id()}},
		},
		"cc": []string{cc.id()},
	}
	if st := req.call("POST", "/api/v1/orgs/"+org+"/approval-templates", def, nil); st != 403 {
		t.Fatal("member created template", st)
	}
	var tpl map[string]any
	if st := a.call("POST", "/api/v1/orgs/"+org+"/approval-templates", def, &tpl); st != 201 {
		t.Fatal(st, tpl)
	}
	tid := tpl["id"].(string)

	// Form validation against the template.
	for _, bad := range []map[string]any{
		{"route": "บ้าน-รพ.", "kind": "แท็กซี่"},                                  // missing amount
		{"route": "x", "amount": "-5", "kind": "แท็กซี่"},                          // negative
		{"route": "x", "amount": "100", "kind": "เครื่องบิน"},                      // not an option
		{"route": "x", "amount": "100", "kind": "แท็กซี่", "secret": "injected"},   // unknown field
	} {
		if st := req.call("POST", "/api/v1/approvals", map[string]any{"templateId": tid, "form": bad}, nil); st != 400 {
			t.Fatalf("accepted bad form %v: %d", bad, st)
		}
	}
	var ap map[string]any
	if st := req.call("POST", "/api/v1/approvals", map[string]any{"templateId": tid, "form": map[string]any{"route": "บ้าน-รพ.", "amount": "1,250.50", "kind": "แท็กซี่"}}, &ap); st != 201 {
		t.Fatal(st, ap)
	}
	id := ap["id"].(string)
	if ap["form"].(map[string]any)["amount"] != "1250.5" || ap["status"] != "pending" {
		t.Fatal("normalized form", ap["form"])
	}
	if len(box(t, b, org, "todo")) != 1 || len(box(t, d, org, "todo")) != 0 {
		t.Fatal("step 1 inbox")
	}
	// Visibility: participants and org admins only.
	if st := nosy.call("GET", "/api/v1/approvals/"+id, nil, nil); st != 404 {
		t.Fatal("uninvolved member saw request", st)
	}
	if st := cc.call("GET", "/api/v1/approvals/"+id, nil, nil); st != 200 {
		t.Fatal("cc cannot see", st)
	}
	if st := a.call("GET", "/api/v1/approvals/"+id, nil, nil); st != 200 {
		t.Fatal("org admin cannot see", st)
	}
	if st := nosy.call("GET", "/api/v1/approvals?orgId="+org+"&box=all", nil, nil); st != 403 {
		t.Fatal("member listed all", st)
	}
	// Out of turn and missing reasons.
	decide(t, d, id, "approve", "", 409)
	decide(t, b, id, "reject", "", 400)
	// Step 1 (any): Bob approves, the request moves to finance.
	out := decide(t, b, id, "approve", "", 200)
	if out["currentStep"].(float64) != 1 || out["status"] != "pending" {
		t.Fatal("did not advance", out)
	}
	decide(t, c, id, "approve", "", 409) // step already done
	if len(box(t, d, org, "todo")) != 1 || len(box(t, b, org, "todo")) != 0 || len(box(t, b, org, "done")) != 1 {
		t.Fatal("inboxes after step 1")
	}
	out = decide(t, d, id, "approve", "ตรวจใบเสร็จแล้ว", 200)
	if out["status"] != "approved" || out["finishedAt"] == nil {
		t.Fatal("not approved", out)
	}
	if len(box(t, cc, org, "cc")) != 1 || len(box(t, req, org, "mine")) != 1 {
		t.Fatal("cc/mine boxes")
	}
	events := out["events"].([]any)
	if len(events) != 3 || events[2].(map[string]any)["detail"] != "ตรวจใบเสร็จแล้ว" {
		t.Fatal("timeline", events)
	}
	if st := req.call("POST", "/api/v1/approvals/"+id+"/withdraw", nil, nil); st != 400 {
		t.Fatal("withdrew finished request", st)
	}

	// Free template (default "ขอลา"): requester picks approvers; return → resubmit → approve.
	leave := tpls["ขอลา"]["id"].(string)
	form := map[string]any{"leaveType": "ลาป่วย", "from": "2026-11-10", "to": "2026-11-11", "reason": "ไข้หวัด"}
	if st := req.call("POST", "/api/v1/approvals", map[string]any{"templateId": leave, "form": form}, nil); st != 400 {
		t.Fatal("no approvers accepted", st)
	}
	if st := req.call("POST", "/api/v1/approvals", map[string]any{"templateId": leave, "form": form, "steps": []map[string]any{{"approverIds": []string{req.id()}}}}, nil); st != 400 {
		t.Fatal("self approval accepted", st)
	}
	if st := req.call("POST", "/api/v1/approvals", map[string]any{"templateId": leave, "form": map[string]any{"leaveType": "ลาป่วย", "from": "10/11/2026", "to": "2026-11-11", "reason": "x"}, "steps": []map[string]any{{"approverIds": []string{b.id()}}}}, nil); st != 400 {
		t.Fatal("bad date accepted", st)
	}
	var lv map[string]any
	if st := req.call("POST", "/api/v1/approvals", map[string]any{"templateId": leave, "form": form, "steps": []map[string]any{{"approverIds": []string{b.id()}}}}, &lv); st != 201 {
		t.Fatal(st, lv)
	}
	lid := lv["id"].(string)
	if out := decide(t, b, lid, "return", "แนบใบรับรองแพทย์ด้วย", 200); out["status"] != "returned" {
		t.Fatal(out)
	}
	if st := b.call("POST", "/api/v1/approvals/"+lid+"/resubmit", map[string]any{"form": form}, nil); st != 403 {
		t.Fatal("approver resubmitted", st)
	}
	form["reason"] = "ไข้หวัด มีใบรับรองแพทย์"
	var re map[string]any
	if st := req.call("POST", "/api/v1/approvals/"+lid+"/resubmit", map[string]any{"form": form}, &re); st != 200 || re["status"] != "pending" {
		t.Fatal(st, re)
	}
	if st := b.call("POST", "/api/v1/approvals/"+lid+"/comments", map[string]any{"body": "รับทราบ"}, nil); st != 201 {
		t.Fatal(st)
	}
	if st := nosy.call("POST", "/api/v1/approvals/"+lid+"/comments", map[string]any{"body": "x"}, nil); st != 404 {
		t.Fatal("outsider commented", st)
	}
	if out := decide(t, b, lid, "approve", "", 200); out["status"] != "approved" {
		t.Fatal(out)
	}

	// Withdraw while pending.
	var w map[string]any
	req.call("POST", "/api/v1/approvals", map[string]any{"templateId": leave, "form": form, "steps": []map[string]any{{"approverIds": []string{c.id()}}}}, &w)
	if st := c.call("POST", "/api/v1/approvals/"+w["id"].(string)+"/withdraw", nil, nil); st != 403 {
		t.Fatal("approver withdrew", st)
	}
	var wd map[string]any
	if st := req.call("POST", "/api/v1/approvals/"+w["id"].(string)+"/withdraw", nil, &wd); st != 200 || wd["status"] != "withdrawn" {
		t.Fatal(st, wd)
	}
	decide(t, c, w["id"].(string), "approve", "", 409)
	if len(box(t, a, org, "all")) != 3 {
		t.Fatal("admin all box")
	}
}

func TestApprovalOtherOrganization(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "web")
	a, org := setupOrg(e, b)
	other := e.register("Zed", "web")
	var o map[string]any
	other.call("POST", "/api/v1/orgs", map[string]any{"name": "Other"}, &o)
	tpls := templatesByName(t, a, org)
	leave := tpls["ขอลา"]["id"].(string)
	if st := other.call("GET", "/api/v1/orgs/"+org+"/approval-templates", nil, nil); st != 404 {
		t.Fatal("other org listed templates", st)
	}
	form := map[string]any{"leaveType": "ลากิจ", "from": "2026-11-10", "to": "2026-11-10", "reason": "ธุระ"}
	if st := other.call("POST", "/api/v1/approvals", map[string]any{"templateId": leave, "form": form, "steps": []map[string]any{{"approverIds": []string{a.id()}}}}, nil); st != 404 {
		t.Fatal("other org submitted", st)
	}
	if st := b.call("POST", "/api/v1/approvals", map[string]any{"templateId": leave, "form": form, "steps": []map[string]any{{"approverIds": []string{other.id()}}}}, nil); st != 400 {
		t.Fatal("approver from another org accepted", st)
	}
}
