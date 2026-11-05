package app

import (
	"context"
	"testing"
	"time"
)

func TestTasks(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "web")
	c := e.register("Carol", "web")
	nosy := e.register("Nosy", "web")
	a, org := setupOrg(e, b, c, nosy)
	bws := b.connectWS()

	// Create from a chat message: description comes from the message.
	conv := openDM(e, a, b)
	msg := send(t, a, conv, map[string]any{"body": "ช่วยสรุปยอดเวชภัณฑ์เดือนนี้"})
	due := time.Now().Add(30 * time.Minute).UnixMilli()
	var task map[string]any
	if st := a.call("POST", "/api/v1/tasks", map[string]any{"orgId": org, "title": "สรุปยอดเวชภัณฑ์", "assigneeId": b.id(), "dueAt": due, "priority": "high", "messageId": msg["id"]}, &task); st != 201 {
		t.Fatal(st, task)
	}
	id := task["id"].(string)
	if task["description"] != "ช่วยสรุปยอดเวชภัณฑ์เดือนนี้" || task["sourceConversationId"] != conv || task["status"] != "todo" {
		t.Fatal(task)
	}
	bws.waitFor("notification.new", func(d map[string]any) bool { return d["type"] == "task.assigned" })
	// Someone outside the conversation cannot turn its messages into tasks.
	if st := c.call("POST", "/api/v1/tasks", map[string]any{"orgId": org, "title": "x", "messageId": msg["id"]}, nil); st != 404 {
		t.Fatal("non-member used message", st)
	}
	if st := a.call("POST", "/api/v1/tasks", map[string]any{"orgId": org, "title": " ", "assigneeId": b.id()}, nil); st != 400 {
		t.Fatal("empty title", st)
	}
	if st := a.call("POST", "/api/v1/tasks", map[string]any{"orgId": org, "title": "x", "priority": "asap"}, nil); st != 400 {
		t.Fatal("bad priority", st)
	}

	// Visibility.
	if st := nosy.call("GET", "/api/v1/tasks/"+id, nil, nil); st != 404 {
		t.Fatal("uninvolved member saw task", st)
	}
	var list []map[string]any
	b.call("GET", "/api/v1/tasks?orgId="+org+"&view=assigned&status=open", nil, &list)
	if len(list) != 1 {
		t.Fatal("assigned list", list)
	}
	if st := b.call("GET", "/api/v1/tasks?orgId="+org+"&view=all", nil, nil); st != 403 {
		t.Fatal("member listed all", st)
	}

	// The assignee moves the status but cannot edit details or cancel.
	if st := b.call("PATCH", "/api/v1/tasks/"+id, map[string]any{"title": "hijack"}, nil); st != 403 {
		t.Fatal("assignee edited", st)
	}
	if st := b.call("PATCH", "/api/v1/tasks/"+id, map[string]any{"status": "cancelled"}, nil); st != 403 {
		t.Fatal("assignee cancelled", st)
	}
	var upd map[string]any
	if st := b.call("PATCH", "/api/v1/tasks/"+id, map[string]any{"status": "doing"}, &upd); st != 200 || upd["status"] != "doing" {
		t.Fatal(st, upd)
	}
	if st := b.call("POST", "/api/v1/tasks/"+id+"/comments", map[string]any{"body": "ได้ข้อมูลครึ่งหนึ่งแล้ว"}, nil); st != 201 {
		t.Fatal(st)
	}

	// Reminders: one "due soon" now, one "overdue" later, never twice.
	e.app.Server.RunTaskRemindersOnce(context.Background())
	bws.waitFor("notification.new", func(d map[string]any) bool { return d["type"] == "task.due" })
	if st := a.call("PATCH", "/api/v1/tasks/"+id, map[string]any{"dueAt": time.Now().Add(-time.Minute).UnixMilli()}, nil); st != 200 {
		t.Fatal(st)
	}
	e.app.Server.RunTaskRemindersOnce(context.Background())
	e.app.Server.RunTaskRemindersOnce(context.Background())
	bws.waitFor("notification.new", func(d map[string]any) bool { return d["type"] == "task.overdue" })
	var notes map[string]any
	b.call("GET", "/api/v1/notifications", nil, &notes)
	overdue := 0
	for _, n := range notes["items"].([]any) {
		if n.(map[string]any)["type"] == "task.overdue" {
			overdue++
		}
	}
	if overdue != 1 {
		t.Fatal("overdue reminders", overdue)
	}
	var got map[string]any
	b.call("GET", "/api/v1/tasks/"+id, nil, &got)
	if got["overdue"] != true || len(got["comments"].([]any)) < 3 {
		t.Fatal("overdue flag / history", got)
	}

	// Done; reassign by the creator; admin overview.
	if st := b.call("PATCH", "/api/v1/tasks/"+id, map[string]any{"status": "done"}, &upd); st != 200 || upd["completedAt"] == nil || upd["overdue"] == true {
		t.Fatal(st, upd)
	}
	if st := a.call("PATCH", "/api/v1/tasks/"+id, map[string]any{"assigneeId": c.id(), "status": "todo"}, &upd); st != 200 || upd["assigneeId"] != c.id() {
		t.Fatal(st, upd)
	}
	if st := b.call("GET", "/api/v1/tasks/"+id, nil, nil); st != 404 {
		t.Fatal("previous assignee still sees task", st)
	}
	a.call("GET", "/api/v1/tasks?orgId="+org+"&view=all", nil, &list)
	if len(list) != 1 {
		t.Fatal("admin list", list)
	}
	if st := a.call("PATCH", "/api/v1/tasks/"+id, map[string]any{"assigneeId": "stranger"}, nil); st != 400 {
		t.Fatal("assigned to non-member", st)
	}
}
