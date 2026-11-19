package app

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"scptalk/server/internal/config"
	"scptalk/server/internal/staff"
)

// fakeGAS behaves like the hospital's Apps Script web apps: a POST runs the
// action and answers with a redirect that is then fetched with GET.
type fakeGAS struct {
	mu      sync.Mutex
	got     []map[string]string
	results map[string][]byte
	n       int
}

func (g *fakeGAS) last() map[string]string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.got[len(g.got)-1]
}

func (g *fakeGAS) handler(t *testing.T) http.Handler {
	people := map[string]map[string]any{} // idCard -> user
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		g.mu.Lock()
		defer g.mu.Unlock()
		switch {
		case r.URL.Path == "/echo":
			w.Write(g.results[r.URL.Query().Get("k")])
			return
		case r.URL.Path == "/dash" && r.URL.Query().Get("action") == "getDashboard":
			w.Write([]byte(`{"success":true,"depts":[{"name":"กลุ่มงานการพยาบาล","members":[{"name":"พนักงานก ทดสอบ","id":"x","role":"เจ้าหน้าที่ทั่วไป","totalCourses":2,"completedCourses":[{"name":"PDPA","url":"https://drive.google.com/file/d/1"}]}]}]}`))
			return
		case r.Method != http.MethodPost || r.URL.Path != "/exec":
			http.NotFound(w, r)
			return
		}
		var in map[string]string
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
			t.Error("not JSON", err)
		}
		g.got = append(g.got, in)
		var out any
		switch in["action"] {
		case "login":
			if in["passcode"] != "10999" {
				out = map[string]any{"status": "error", "message": "รหัสผ่านไม่ถูกต้อง"}
				break
			}
			if strings.HasPrefix(in["idCard"], "9") {
				out = map[string]any{"status": "error", "message": "ไม่พบเลขบัตรประชาชนในระบบ"}
				break
			}
			u := map[string]any{"name": "คน " + in["idCard"][:4], "role": "เจ้าหน้าที่ทั่วไป", "group": "กลุ่มงานการพยาบาล", "idCard": in["idCard"]}
			people[in["idCard"]] = u
			out = map[string]any{"status": "success", "user": u,
				"requirements":    []any{map[string]any{"options": []any{map[string]any{"name": "PDPA<br>ข้อมูลส่วนบุคคล", "link": "https://example.org/pdpa", "needsLogin": false, "lamdub": 1}}}},
				"courses":         []any{map[string]any{"name": "PDPA<br>ข้อมูลส่วนบุคคล", "lamdub": 1}},
				"uploadedCourses": []any{}}
		case "upload":
			out = map[string]any{"status": "success"}
		case "getDashboard":
			out = map[string]any{"status": "success", "summary": []any{map[string]any{"name": "scoped to " + in["role"] + "/" + in["group"], "percent": 50}}}
		}
		b, _ := json.Marshal(out)
		g.n++
		k := strings.Repeat("k", g.n)
		g.results[k] = b
		http.Redirect(w, r, "/echo?k="+k, http.StatusFound)
	})
}

func uploadEvidence(e *env, c *client, org, course, name string, content []byte) int {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	mw.WriteField("courseName", course)
	fw, _ := mw.CreateFormFile("file", name)
	fw.Write(content)
	mw.Close()
	req, _ := http.NewRequest("POST", e.url+"/api/v1/training/upload?orgId="+org, &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+c.token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	resp.Body.Close()
	return resp.StatusCode
}

// Online training from the knowledge base: no second login; the server calls
// the scripts with the member's sealed national ID.
func TestTrainingBridge(t *testing.T) {
	g := &fakeGAS{results: map[string][]byte{}}
	gas := httptest.NewServer(g.handler(t))
	defer gas.Close()
	e := newEnv(t, func(c *config.Config) {
		c.TrainingURL, c.TrainingDashboardURL, c.TrainingPasscode = gas.URL+"/exec", gas.URL+"/dash", "10999"
	})
	nurse := e.register("Nurse", "web")
	owner, org := setupOrg(e, nurse)

	var info map[string]any
	e.call("", "GET", "/api/v1/server-info", nil, &info)
	if info["training"] != true {
		t.Fatal("server-info training", info["training"])
	}

	// An email account links its national ID once.
	var bad apiErr
	if st := owner.call("GET", "/api/v1/training/me?orgId="+org, nil, &bad); st != 409 || bad.Error.Code != "need_national_id" {
		t.Fatal("before linking", st, bad)
	}
	if st := owner.call("POST", "/api/v1/training/national-id", map[string]any{"nationalId": "1234567890123"}, nil); st != 400 {
		t.Fatal("bad checksum accepted", st)
	}
	ownerID := nid("110170023070")
	if st := owner.call("POST", "/api/v1/training/national-id", map[string]any{"nationalId": ownerID}, nil); st != 204 {
		t.Fatal("link", st)
	}
	var me struct {
		User         map[string]string `json:"user"`
		Requirements []any             `json:"requirements"`
		Overview     bool              `json:"overview"`
		AcademyURL   string            `json:"academyUrl"`
	}
	if st := owner.call("GET", "/api/v1/training/me?orgId="+org, nil, &me); st != 200 || me.User["name"] != "คน 1101" || len(me.Requirements) != 1 || !me.Overview {
		t.Fatal("me", st, me)
	}
	if _, leaked := me.User["idCard"]; leaked {
		t.Fatal("the national ID went to the browser")
	}
	if got := g.last(); got["idCard"] != ownerID || got["passcode"] != "10999" {
		t.Fatal("script call", got)
	}

	// Evidence: PDF only, at most 5MB; the script gets a data URL.
	if st := uploadEvidence(e, owner, org, "PDPA<br>ข้อมูลส่วนบุคคล", "x.png", []byte("\x89PNG")); st != 400 {
		t.Fatal("non-PDF accepted", st)
	}
	if st := uploadEvidence(e, owner, org, "PDPA<br>ข้อมูลส่วนบุคคล", "cert.pdf", []byte("%PDF-1.4 cert")); st != 204 {
		t.Fatal("upload", st)
	}
	up := g.last()
	if up["action"] != "upload" || up["idCard"] != ownerID || up["courseName"] != "PDPA<br>ข้อมูลส่วนบุคคล" ||
		up["fileName"] != "คน 1101_PDPA ข้อมูลส่วนบุคคล.pdf" || !strings.HasPrefix(up["fileData"], "data:application/pdf;base64,") {
		t.Fatal("upload call", up)
	}

	// The progress table is scoped by the role the script gave, not by the browser.
	var sum struct {
		Summary []map[string]any `json:"summary"`
	}
	if st := owner.call("GET", "/api/v1/training/summary?orgId="+org+"&role=ผู้ดูแลระบบ", nil, &sum); st != 200 || sum.Summary[0]["name"] != "scoped to เจ้าหน้าที่ทั่วไป/กลุ่มงานการพยาบาล" {
		t.Fatal("summary", st, sum)
	}

	// Organization overview: admins only.
	var over struct {
		Depts []map[string]any `json:"depts"`
	}
	if st := nurse.call("GET", "/api/v1/training/overview?orgId="+org, nil, nil); st != 403 {
		t.Fatal("member saw the overview", st)
	}
	if st := owner.call("GET", "/api/v1/training/overview?orgId="+org, nil, &over); st != 200 || len(over.Depts) != 1 {
		t.Fatal("overview", st, over)
	}
	if m := over.Depts[0]["members"].([]any)[0].(map[string]any); m["id"] != nil || m["name"] != "พนักงานก ทดสอบ" {
		t.Fatal("overview member", m)
	}

	// Staff who sign in by national ID are linked by signing in.
	staffID := nid("310050012345")
	e.importStaff(org, time.Now(), staffID)
	if st, _, b := e.idLogin(staffID, tempPW); st != 200 {
		t.Fatal("staff login", st, b)
	}
	var sealed sql.NullString
	e.app.Server.DB.QueryRow(context.Background(), `SELECT u.national_id_enc FROM users u WHERE u.display_name LIKE 'นางพนักงาน%'`).Scan(&sealed)
	if !sealed.Valid || strings.Contains(sealed.String, staffID) {
		t.Fatal("sealed at sign-in", sealed)
	}
	// Someone else's number is refused.
	if st := nurse.call("POST", "/api/v1/training/national-id", map[string]any{"nationalId": staffID}, nil); st != 400 {
		t.Fatal("took another account's national ID", st)
	}

	// A person the script does not know: its message is shown.
	stranger := nid("910050012345")
	nurse.call("POST", "/api/v1/training/national-id", map[string]any{"nationalId": stranger}, nil)
	if st := nurse.call("GET", "/api/v1/training/me?orgId="+org, nil, &bad); st != 422 || !strings.Contains(bad.Error.Message, "ไม่พบเลขบัตรประชาชน") {
		t.Fatal("unknown person", st, bad)
	}

	// The HR file can link everyone at once; nothing else changes.
	rep, err := staff.LinkNationalIDs(context.Background(), e.app.Server.DB, e.app.Server.Cfg.NationalIDKey(),
		[]staff.Row{{NationalID: staffID}, {NationalID: "123"}, {NationalID: nid("510050012345")}}, false)
	if err != nil || rep.Linked != 1 || rep.Invalid != 1 || rep.NotFound != 1 {
		t.Fatal("link", rep, err)
	}
}

// Without the settings the feature is off.
func TestTrainingOff(t *testing.T) {
	e := newEnv(t)
	alice := e.register("Alice", "web")
	_, org := setupOrg(e)
	if st := alice.call("GET", "/api/v1/training/me?orgId="+org, nil, nil); st != 404 {
		t.Fatal("training without settings", st)
	}
}
