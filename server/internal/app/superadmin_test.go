package app

import (
	"context"
	"strconv"
	"strings"
	"testing"
	"time"
)

func (e *env) makeSuperadmin(c *client) {
	e.t.Helper()
	if _, err := e.app.Server.DB.Exec(context.Background(), `UPDATE users SET is_superadmin = TRUE WHERE id = ?`, c.id()); err != nil {
		e.t.Fatal(err)
	}
}

func TestSuperadmin(t *testing.T) {
	e := newEnv(t)
	boss := e.register("Boss", "web")
	e.makeSuperadmin(boss)
	nurse := e.register("Nurse", "web")
	plain := e.register("Plain", "web")

	t.Run("only superadmins reach the admin API", func(t *testing.T) {
		for _, p := range []string{"/api/v1/admin/users", "/api/v1/admin/audit"} {
			if st := plain.call("GET", p, nil, nil); st != 403 {
				t.Fatalf("%s for a normal user: %d", p, st)
			}
		}
		if st := plain.call("POST", "/api/v1/admin/users/"+nurse.id()+"/disable", nil, nil); st != 403 {
			t.Fatalf("disable by a normal user: %d", st)
		}
		var me map[string]any
		boss.call("GET", "/api/v1/me", nil, &me)
		if me["superadmin"] != true {
			t.Fatalf("me: %v", me)
		}
		var pm map[string]any
		plain.call("GET", "/api/v1/me", nil, &pm)
		if pm["superadmin"] != nil {
			t.Fatalf("plain me: %v", pm)
		}
	})

	t.Run("accounts can be searched", func(t *testing.T) {
		var us []map[string]any
		if st := boss.call("GET", "/api/v1/admin/users?q=nurse", nil, &us); st != 200 || len(us) != 1 || us[0]["id"] != nurse.id() || us[0]["disabled"] != false {
			t.Fatalf("search: %d %v", st, us)
		}
	})

	t.Run("reset gives a one-time password that must be changed at once", func(t *testing.T) {
		var out map[string]any
		if st := boss.call("POST", "/api/v1/admin/users/"+nurse.id()+"/reset-password", nil, &out); st != 200 {
			t.Fatalf("reset: %d %v", st, out)
		}
		tmp, _ := out["temporaryPassword"].(string)
		if len(tmp) != 10 {
			t.Fatalf("temporary password %q", tmp)
		}
		if st := nurse.call("GET", "/api/v1/me", nil, nil); st != 401 {
			t.Fatalf("old session survives: %d", st)
		}
		var resp map[string]any
		if st := e.call("", "POST", "/api/v1/auth/login", map[string]any{"email": nurse.user["email"], "password": tmp, "platform": "t"}, &resp); st != 200 || resp["user"].(map[string]any)["mustChangePassword"] != true {
			t.Fatalf("login with temporary password: %d %v", st, resp)
		}
		c := clientFrom(e, resp)
		if st := c.call("GET", "/api/v1/orgs", nil, nil); st != 403 {
			t.Fatalf("usable before change: %d", st)
		}
		if st := c.call("POST", "/api/v1/me/password", map[string]any{"currentPassword": tmp, "newPassword": "Nurse2569x"}, nil); st != 204 {
			t.Fatalf("change: %d", st)
		}
		nurse = c
		var self map[string]any
		if st := boss.call("POST", "/api/v1/admin/users/"+boss.id()+"/reset-password", nil, &self); st != 400 {
			t.Fatalf("reset self: %d", st)
		}
	})

	t.Run("imported staff go back to the org's temporary password", func(t *testing.T) {
		var org map[string]any
		boss.call("POST", "/api/v1/orgs", map[string]any{"name": "รพ."}, &org)
		id := nid("710050012345")
		e.importStaff(org["id"].(string), time.Now(), id)
		st, resp, _ := e.idLogin(id, tempPW)
		if st != 200 {
			t.Fatalf("staff login: %d", st)
		}
		uid := resp["user"].(map[string]any)["id"].(string)
		var out map[string]any
		if st := boss.call("POST", "/api/v1/admin/users/"+uid+"/reset-password", nil, &out); st != 200 || out["temporaryPassword"] != "" {
			t.Fatalf("staff reset: %d %v", st, out)
		}
		if st, _, _ := e.idLogin(id, tempPW); st != 200 {
			t.Fatalf("staff temporary password after reset: %d", st)
		}
	})

	t.Run("suspend and enable", func(t *testing.T) {
		if st := boss.call("POST", "/api/v1/admin/users/"+nurse.id()+"/disable", nil, nil); st != 204 {
			t.Fatalf("disable: %d", st)
		}
		if st := nurse.call("GET", "/api/v1/me", nil, nil); st != 401 {
			t.Fatalf("suspended session still works: %d", st)
		}
		var er apiErr
		if st := e.call("", "POST", "/api/v1/auth/login", map[string]any{"email": nurse.user["email"], "password": "Nurse2569x"}, &er); st != 403 || er.Error.Code != "account_disabled" {
			t.Fatalf("suspended login: %d %+v", st, er)
		}
		var us []map[string]any
		boss.call("GET", "/api/v1/admin/users?q=nurse", nil, &us)
		if us[0]["disabled"] != true {
			t.Fatalf("status not shown: %v", us)
		}
		if st := boss.call("POST", "/api/v1/admin/users/"+boss.id()+"/disable", nil, nil); st != 400 {
			t.Fatalf("disable self: %d", st)
		}
		if st := boss.call("POST", "/api/v1/admin/users/"+nurse.id()+"/enable", nil, nil); st != 204 {
			t.Fatalf("enable: %d", st)
		}
		if st := e.call("", "POST", "/api/v1/auth/login", map[string]any{"email": nurse.user["email"], "password": "Nurse2569x"}, nil); st != 200 {
			t.Fatalf("login after enable: %d", st)
		}
		if st := boss.call("POST", "/api/v1/admin/users/nope/disable", nil, nil); st != 404 {
			t.Fatalf("unknown user: %d", st)
		}
	})

	t.Run("summary counts and status filters", func(t *testing.T) {
		boss.call("POST", "/api/v1/admin/users/"+plain.id()+"/disable", nil, nil)
		defer boss.call("POST", "/api/v1/admin/users/"+plain.id()+"/enable", nil, nil)
		var sum map[string]float64
		if st := boss.call("GET", "/api/v1/admin/summary", nil, &sum); st != 200 {
			t.Fatalf("summary: %d", st)
		}
		var all []map[string]any
		boss.call("GET", "/api/v1/admin/users", nil, &all)
		if int(sum["total"]) != len(all) || sum["disabled"] != 1 || sum["superadmins"] != 1 || sum["active"] != sum["total"]-1 || sum["mustChange"] < 1 {
			t.Fatalf("summary %v for %d accounts", sum, len(all))
		}
		var off []map[string]any
		boss.call("GET", "/api/v1/admin/users?status=disabled", nil, &off)
		if len(off) != 1 || off[0]["id"] != plain.id() {
			t.Fatalf("disabled filter: %v", off)
		}
		var waiting []map[string]any
		boss.call("GET", "/api/v1/admin/users?status=mustChange", nil, &waiting)
		if len(waiting) != int(sum["mustChange"]) {
			t.Fatalf("mustChange filter: %d vs %v", len(waiting), sum["mustChange"])
		}
		if st := plain.call("GET", "/api/v1/admin/summary", nil, nil); st != 401 && st != 403 {
			t.Fatalf("summary for others: %d", st)
		}
	})

	t.Run("audit log shows who did what to whom", func(t *testing.T) {
		var log []map[string]any
		if st := boss.call("GET", "/api/v1/admin/audit?user="+nurse.id()+"&action=admin.", nil, &log); st != 200 {
			t.Fatalf("audit: %d", st)
		}
		var actions []string
		for _, a := range log {
			actions = append(actions, a["action"].(string))
			if a["actorName"] != "Boss" || a["targetName"] != "Nurse" {
				t.Fatalf("names: %v", a)
			}
		}
		if strings.Join(actions, ",") != "admin.user_enabled,admin.user_disabled,admin.password_reset" {
			t.Fatalf("actions newest first: %v", actions)
		}
		var page []map[string]any
		boss.call("GET", "/api/v1/admin/audit?limit=1", nil, &page)
		if len(page) != 1 {
			t.Fatalf("limit: %d", len(page))
		}
		var older []map[string]any
		boss.call("GET", "/api/v1/admin/audit?limit=200&before="+jsonNum(page[0]["createdAt"]), nil, &older)
		for _, a := range older {
			if a["createdAt"].(float64) >= page[0]["createdAt"].(float64) {
				t.Fatalf("before not applied")
			}
		}
		var logins []map[string]any
		boss.call("GET", "/api/v1/admin/audit?action=auth.login", nil, &logins)
		if len(logins) == 0 {
			t.Fatal("no login entries")
		}
	})
}

func jsonNum(v any) string { return strconv.FormatInt(int64(v.(float64)), 10) }
