package app

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"scptalk/server/internal/staff"
)

// nid builds a valid national ID from 12 digits.
func nid(d12 string) string {
	sum := 0
	for i := 0; i < 12; i++ {
		sum += int(d12[i]-'0') * (13 - i)
	}
	return d12 + string(rune('0'+(11-sum%11)%10))
}

const tempPW = "Scp.temp@123"

func (e *env) importStaff(orgID string, at time.Time, ids ...string) {
	e.t.Helper()
	var rows []staff.Row
	for i, id := range ids {
		rows = append(rows, staff.Row{NationalID: id, Prefix: "นาง", FirstName: "พนักงาน" + string(rune('ก'+i)), LastName: "ทดสอบ", Position: "พยาบาลวิชาชีพ", Division: "กลุ่มงานการพยาบาล", Unit: "งานผู้ป่วยนอก"})
	}
	s := e.app.Server
	if _, err := staff.Import(context.Background(), s.DB, s.Cfg.NationalIDKey(), orgID, tempPW, rows, staff.Options{Days: 14, Now: at}); err != nil {
		e.t.Fatal(err)
	}
}

type apiErr struct {
	Error struct{ Code, Message string } `json:"error"`
}

func (e *env) idLogin(id, pw string) (int, map[string]any, apiErr) {
	var ok map[string]any
	var bad apiErr
	st := e.call("", "POST", "/api/v1/auth/login", map[string]any{"email": id, "password": pw, "platform": "test"}, &ok)
	if st != 200 {
		e.call("", "POST", "/api/v1/auth/login", map[string]any{"email": id, "password": pw, "platform": "test"}, &bad)
	}
	return st, ok, bad
}

func TestStaffLogin(t *testing.T) {
	e := newEnv(t)
	owner := e.register("Owner", "web")
	var org map[string]any
	owner.call("POST", "/api/v1/orgs", map[string]any{"name": "รพ.ทดสอบ"}, &org)
	orgID := org["id"].(string)
	a, b := nid("110170023070"), nid("310050012345")
	e.importStaff(orgID, time.Now(), a, b)

	// Typed with dashes and spaces, as people do.
	dashed := a[:1] + "-" + a[1:5] + "-" + a[5:10] + "-" + a[10:12] + " " + a[12:]
	st, resp, _ := e.idLogin(dashed, tempPW)
	if st != 200 {
		t.Fatalf("national ID login: %d", st)
	}
	if resp["user"].(map[string]any)["mustChangePassword"] != true {
		t.Fatalf("login does not ask for a new password: %v", resp["user"])
	}
	c := clientFrom(e, resp)

	t.Run("wrong password and unknown ID are refused", func(t *testing.T) {
		if st, _, _ := e.idLogin(a, "Wrong123x"); st != 401 {
			t.Fatalf("wrong password: %d", st)
		}
		if st, _, _ := e.idLogin(nid("510050012345"), tempPW); st != 401 {
			t.Fatalf("unknown ID: %d", st)
		}
	})

	t.Run("nothing works until the password is changed", func(t *testing.T) {
		var er apiErr
		if st := c.call("GET", "/api/v1/orgs", nil, &er); st != 403 || er.Error.Code != "password_change_required" {
			t.Fatalf("orgs: %d %+v", st, er)
		}
		var me map[string]any
		if st := c.call("GET", "/api/v1/me", nil, &me); st != 200 || me["mustChangePassword"] != true {
			t.Fatalf("me: %d %v", st, me)
		}
		var ref map[string]any
		if st := e.call("", "POST", "/api/v1/auth/refresh", map[string]any{"refreshToken": c.refresh}, &ref); st != 200 || ref["user"].(map[string]any)["mustChangePassword"] != true {
			t.Fatalf("refresh: %d %v", st, ref)
		}
		c.token, c.refresh = ref["accessToken"].(string), ref["refreshToken"].(string)
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(e.url, "http")+"/ws", &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + c.token}}})
		if err == nil {
			conn.CloseNow()
			t.Fatal("websocket accepted before the password was changed")
		}
	})

	t.Run("the new password must differ from the temporary one", func(t *testing.T) {
		var er apiErr
		if st := c.call("POST", "/api/v1/me/password", map[string]any{"currentPassword": tempPW, "newPassword": tempPW}, &er); st != 400 {
			t.Fatalf("same password: %d %+v", st, er)
		}
		if st := c.call("POST", "/api/v1/me/password", map[string]any{"currentPassword": tempPW, "newPassword": "MyOwn5678!"}, nil); st != 204 {
			t.Fatalf("change: %d", st)
		}
		var me map[string]any
		if st := c.call("GET", "/api/v1/me", nil, &me); st != 200 || me["mustChangePassword"] != nil {
			t.Fatalf("me after change: %v", me)
		}
		if st := c.call("GET", "/api/v1/orgs", nil, nil); st != 200 {
			t.Fatalf("orgs after change: %d", st)
		}
		if st, _, _ := e.idLogin(a, "MyOwn5678!"); st != 200 {
			t.Fatalf("login with the new password: %d", st)
		}
	})

	t.Run("members show who HRD can reset", func(t *testing.T) {
		var ms []map[string]any
		owner.call("GET", "/api/v1/orgs/"+orgID+"/members", nil, &ms)
		managed := 0
		for _, m := range ms {
			if m["managed"] == true {
				managed++
			}
			if strings.HasPrefix(m["email"].(string), "staff-") {
				t.Fatalf("internal email shown: %v", m["email"])
			}
		}
		if managed != 2 {
			t.Fatalf("managed members %d", managed)
		}
	})

	t.Run("HRD resets back to the temporary password", func(t *testing.T) {
		uid := c.id()
		other := e.register("OtherAdmin", "web")
		var o2 map[string]any
		other.call("POST", "/api/v1/orgs", map[string]any{"name": "อื่น"}, &o2)
		if st := other.call("POST", "/api/v1/orgs/"+o2["id"].(string)+"/members/"+uid+"/reset-password", nil, nil); st != 404 {
			t.Fatalf("other org's admin: %d", st)
		}
		if st := other.call("POST", "/api/v1/orgs/"+orgID+"/members/"+uid+"/reset-password", nil, nil); st != 404 {
			t.Fatalf("non-member: %d", st)
		}
		member := e.register("Member", "web")
		member.call("POST", "/api/v1/orgs/join", map[string]any{"inviteCode": org["inviteCode"]}, nil)
		if st := member.call("POST", "/api/v1/orgs/"+orgID+"/members/"+uid+"/reset-password", nil, nil); st != 403 {
			t.Fatalf("plain member: %d", st)
		}
		if st := owner.call("POST", "/api/v1/orgs/"+orgID+"/members/"+member.id()+"/reset-password", nil, nil); st != 404 {
			t.Fatalf("self-registered account: %d", st)
		}
		if st := owner.call("POST", "/api/v1/orgs/"+orgID+"/members/"+uid+"/reset-password", nil, nil); st != 204 {
			t.Fatalf("reset: %d", st)
		}
		if st := c.call("GET", "/api/v1/me", nil, nil); st != 401 {
			t.Fatalf("old session survives the reset: %d", st)
		}
		st, resp, _ := e.idLogin(a, tempPW)
		if st != 200 || resp["user"].(map[string]any)["mustChangePassword"] != true {
			t.Fatalf("login after reset: %d %v", st, resp)
		}
	})

	t.Run("the temporary password expires", func(t *testing.T) {
		old := nid("610050012345")
		e.importStaff(orgID, time.Now().Add(-15*24*time.Hour), old)
		st, _, er := e.idLogin(old, tempPW)
		if st != 403 || er.Error.Code != "initial_password_expired" || !strings.Contains(er.Error.Message, "HRD") {
			t.Fatalf("expired: %d %+v", st, er)
		}
		if st, _, _ := e.idLogin(old, "Wrong123x"); st != 401 {
			t.Fatalf("expired, wrong password: %d", st)
		}
	})
}
