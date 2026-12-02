package app

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"scptalk/server/internal/config"
)

// Test pictures carry their meaning in their size: width = pose, height =
// person. The fake face service reads the size and answers like the real one.
const (
	poseFront = 40 + iota
	poseLeft
	poseRight
	poseBlink
	poseSmile
	poseMasked
	poseBlurry
	poseDark // evening light: dim and soft, still clearly the person
)

var people = map[int][]float64{ // height → embedding
	60: {1, 0.1, 0, 0},
	61: {0, 1, 0.1, 0},
	62: {0, 0.1, 1, 0},
}

func facePicture(t *testing.T, pose, person int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, pose, person))
	for x := 0; x < pose; x++ {
		for y := 0; y < person; y++ {
			img.Set(x, y, color.RGBA{180, 140, 120, 255})
		}
	}
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func fakeFaceService(t *testing.T, token string) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token {
			w.WriteHeader(401)
			return
		}
		cfg, err := jpeg.DecodeConfig(r.Body)
		if err != nil {
			_ = json.NewEncoder(w).Encode(map[string]any{"error": "not_an_image"})
			return
		}
		m := map[string]any{"faces": 1, "landmarks": true, "yaw": 0.0, "blink": 0.05, "smile": 0.1, "mask": 8.0,
			"embedding": people[cfg.Height], "brightness": 120.0, "sharpness": 300.0}
		switch cfg.Width {
		case poseLeft:
			m["yaw"] = 0.3
		case poseRight:
			m["yaw"] = -0.3
		case poseBlink:
			m["blink"] = 0.9
		case poseSmile:
			m["smile"] = 0.8
		case poseMasked:
			m["mask"] = 45.0
		case poseBlurry:
			m["sharpness"] = 3.0
		case poseDark:
			m["brightness"], m["sharpness"], m["face_brightness"], m["face_sharpness"] = 18.0, 6.0, 22.0, 7.0
		}
		_ = json.NewEncoder(w).Encode(m)
	}))
}

var stepPose = map[string]int{"turn_left": poseLeft, "turn_right": poseRight, "blink": poseBlink, "smile": poseSmile}

func multipartBody(t *testing.T, fields map[string]string, files map[string][]byte) ([]byte, string) {
	t.Helper()
	var b bytes.Buffer
	mw := multipart.NewWriter(&b)
	for k, v := range fields {
		_ = mw.WriteField(k, v)
	}
	for k, v := range files {
		fw, _ := mw.CreateFormFile(k, k+".jpg")
		_, _ = fw.Write(v)
	}
	_ = mw.Close()
	return b.Bytes(), mw.FormDataContentType()
}

type scanResult struct {
	Face struct {
		Status string `json:"status"`
		Score  *int   `json:"score"`
		Note   string `json:"note"`
	} `json:"face"`
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

// scan asks for a challenge and answers it with person's pictures; front and
// steps can be overridden to test refusals.
func scan(t *testing.T, c *client, org, kind string, person int, opts map[string]any) (int, scanResult) {
	t.Helper()
	var ch struct {
		ID    string   `json:"id"`
		Steps []string `json:"steps"`
	}
	if st := c.call("POST", "/api/v1/orgs/"+org+"/attendance/face/challenge", map[string]any{"kind": kind}, &ch); st != 201 || len(ch.Steps) != 2 || ch.Steps[0] == ch.Steps[1] {
		t.Fatal("challenge", st, ch)
	}
	if id, ok := opts["challenge"].(string); ok {
		ch.ID = id
	}
	files := map[string][]byte{"front": facePicture(t, poseFront, person)}
	if p, ok := opts["front"].(int); ok {
		files["front"] = facePicture(t, p, person)
	}
	for i, s := range ch.Steps {
		pose := stepPose[s]
		if _, ok := opts["wrongStep"]; ok {
			pose = poseFront
		}
		files[fmt.Sprintf("step%d", i)] = facePicture(t, pose, person)
	}
	fields := map[string]string{"challengeId": ch.ID}
	if _, ok := opts["review"]; ok {
		fields["review"] = "1"
	}
	body, ctype := multipartBody(t, fields, files)
	st, data, _ := c.raw("POST", "/api/v1/orgs/"+org+"/attendance/face/clock", ctype, body)
	var out scanResult
	_ = json.Unmarshal(data, &out)
	if id, ok := opts["keep"].(*string); ok {
		*id = ch.ID
	}
	return st, out
}

func enroll(t *testing.T, c *client, org string, person int, consent string, want int) {
	t.Helper()
	body, ctype := multipartBody(t, map[string]string{"consent": consent}, map[string][]byte{
		"front": facePicture(t, poseFront, person), "left": facePicture(t, poseLeft, person), "right": facePicture(t, poseRight, person),
	})
	if st, data, _ := c.raw("POST", "/api/v1/orgs/"+org+"/attendance/face/enroll", ctype, body); st != want {
		t.Fatalf("enroll %d %s", st, data)
	}
}

func TestFaceScan(t *testing.T) {
	const token = "face-token-0123456789abcdef"
	fs := fakeFaceService(t, token)
	defer fs.Close()
	e := newEnv(t, func(c *config.Config) { c.FaceURL, c.FaceToken = fs.URL, token })
	bob := e.register("Bob", "web")
	carol := e.register("Carol", "web")
	dan := e.register("Dan", "web")
	erin := e.register("Erin", "web")
	admin, org := setupOrg(e, bob, carol, dan, erin)
	settings(t, admin, org, map[string]any{"faceRequired": true, "faceThreshold": 80}, 200)
	base := "/api/v1/orgs/" + org + "/attendance"

	// Face scanning on: plain clocking (even with a photo) is closed.
	clockAt(t, bob, org, "in", nil, 400)

	t.Run("not registered goes to HRD", func(t *testing.T) {
		st, out := scan(t, carol, org, "in", 61, nil)
		if st != 200 || out.Face.Status != "review" {
			t.Fatal(st, out)
		}
	})

	t.Run("registration", func(t *testing.T) {
		enroll(t, bob, org, 60, "", 400) // no consent
		var me map[string]any
		bob.call("GET", base+"/face/me", nil, &me)
		if me["status"] != "none" {
			t.Fatal(me)
		}
		// A masked or mixed-person registration is refused.
		body, ctype := multipartBody(t, map[string]string{"consent": "yes"}, map[string][]byte{
			"front": facePicture(t, poseMasked, 60), "left": facePicture(t, poseLeft, 60), "right": facePicture(t, poseRight, 60)})
		if st, _, _ := bob.raw("POST", base+"/face/enroll", ctype, body); st != 422 {
			t.Fatal("masked registration", st)
		}
		body, ctype = multipartBody(t, map[string]string{"consent": "yes"}, map[string][]byte{
			"front": facePicture(t, poseFront, 60), "left": facePicture(t, poseLeft, 61), "right": facePicture(t, poseRight, 60)})
		if st, _, _ := bob.raw("POST", base+"/face/enroll", ctype, body); st != 422 {
			t.Fatal("two people", st)
		}
		enroll(t, bob, org, 60, "yes", 200)
		bob.call("GET", base+"/face/me", nil, &me)
		if me["status"] != "pending" {
			t.Fatal(me)
		}
		// Pending: scans work but go to HRD.
		if st, out := scan(t, bob, org, "in", 60, nil); st != 200 || out.Face.Status != "review" {
			t.Fatal("pending scan", st, out)
		}
		var list []struct {
			ID     string `json:"id"`
			UserID string `json:"userId"`
			Status string `json:"status"`
		}
		if st := bob.call("GET", base+"/face/enrollments", nil, nil); st != 403 {
			t.Fatal("members must not list registrations", st)
		}
		admin.call("GET", base+"/face/enrollments", nil, &list)
		if len(list) != 1 || list[0].Status != "pending" {
			t.Fatal(list)
		}
		if st, _, _ := carol.raw("GET", base+"/face/enrollments/"+list[0].ID+"/photo", "", nil); st != 404 {
			t.Fatal("colleague sees registration photo", st)
		}
		if st, _, _ := bob.raw("GET", base+"/face/enrollments/"+list[0].ID+"/photo", "", nil); st != 200 {
			t.Fatal("owner cannot see own registration photo", st)
		}
		if st := admin.call("POST", base+"/face/enrollments/"+list[0].ID+"/decision", map[string]any{"approve": true}, &list); st != 200 || list[0].Status != "active" {
			t.Fatal("approve", st, list)
		}
		if st, _, _ := admin.raw("GET", base+"/face/users/"+bob.user["id"].(string)+"/photo", "", nil); st != 200 {
			t.Fatal("admin compare photo", st)
		}
	})

	t.Run("pass, refusals and HRD review", func(t *testing.T) {
		if st, out := scan(t, bob, org, "out", 60, nil); st != 200 || out.Face.Status != "pass" || out.Face.Score == nil || *out.Face.Score < 80 {
			t.Fatal("pass", st, out)
		}
		enroll(t, dan, org, 62, "yes", 200)
		var list []struct {
			ID     string `json:"id"`
			UserID string `json:"userId"`
			Status string `json:"status"`
		}
		admin.call("GET", base+"/face/enrollments", nil, &list)
		for _, l := range list {
			if l.UserID == dan.user["id"].(string) && l.Status == "pending" {
				admin.call("POST", base+"/face/enrollments/"+l.ID+"/decision", map[string]any{"approve": true}, &list)
			}
		}
		// Sending to HRD is refused before three failed scans.
		if st, _ := scan(t, dan, org, "in", 61, map[string]any{"review": true}); st != 422 {
			t.Fatal("review allowed on the first failure", st)
		}
		for name, opts := range map[string]map[string]any{
			"mask":       {"front": poseMasked},
			"wrong step": {"wrongStep": true},
			"looking away": {"front": poseLeft},
		} {
			if st, out := scan(t, dan, org, "in", 62, opts); st != 422 || out.Error.Code != "face_failed" {
				t.Fatal(name, st, out)
			}
		}
		// Someone else's face on Dan's account is refused; after 3+ failures it
		// can be sent to HRD.
		if st, _ := scan(t, dan, org, "in", 61, nil); st != 422 {
			t.Fatal("other face", st)
		}
		if st, out := scan(t, dan, org, "in", 61, map[string]any{"review": true}); st != 200 || out.Face.Status != "review" {
			t.Fatal("send to HRD after 3 failures", st, out)
		}
		// A challenge is used once.
		var used string
		scan(t, dan, org, "out", 62, map[string]any{"keep": &used})
		if st, out := scan(t, dan, org, "out", 62, map[string]any{"challenge": used}); st != 400 || out.Error.Code != "challenge_expired" {
			t.Fatal("reused challenge", st, out)
		}

		var log struct {
			Records []struct {
				ID         string `json:"id"`
				UserID     string `json:"userId"`
				Kind       string `json:"kind"`
				FaceStatus string `json:"faceStatus"`
			} `json:"records"`
		}
		admin.call("GET", base+"/log", nil, &log)
		var danIn string
		for _, r := range log.Records {
			if r.UserID == dan.user["id"].(string) && r.Kind == "in" && r.FaceStatus == "review" {
				danIn = r.ID
			}
		}
		if danIn == "" {
			t.Fatal("review record missing", log)
		}
		if st := dan.call("POST", base+"/records/"+danIn+"/review", map[string]any{"approve": false}, nil); st != 403 {
			t.Fatal("member reviewed", st)
		}
		if st := admin.call("POST", base+"/records/"+danIn+"/review", map[string]any{"approve": false}, nil); st != 200 {
			t.Fatal("reject", st)
		}
		// Rejected: Dan's day has no clock-in any more, so he can clock in again.
		if st, out := scan(t, dan, org, "in", 62, nil); st != 200 || out.Face.Status != "pass" {
			t.Fatal("clock in after rejection", st, out)
		}
	})

	t.Run("evening light, failed and given-up scans", func(t *testing.T) {
		enroll(t, erin, org, 61, "yes", 200)
		// Registration still needs a bright, sharp picture.
		body, ctype := multipartBody(t, map[string]string{"consent": "yes"}, map[string][]byte{
			"front": facePicture(t, poseDark, 61), "left": facePicture(t, poseLeft, 61), "right": facePicture(t, poseRight, 61)})
		if st, data, _ := erin.raw("POST", base+"/face/enroll", ctype, body); st != 422 || !bytes.Contains(data, []byte("มืด")) {
			t.Fatal("dark registration", st, string(data))
		}
		var list []struct {
			ID     string `json:"id"`
			UserID string `json:"userId"`
			Status string `json:"status"`
		}
		admin.call("GET", base+"/face/enrollments", nil, &list)
		for _, l := range list {
			if l.UserID == erin.user["id"].(string) && l.Status == "pending" {
				admin.call("POST", base+"/face/enrollments/"+l.ID+"/decision", map[string]any{"approve": true}, &list)
			}
		}
		// A dim, soft evening picture of the right person clocks in.
		if st, out := scan(t, erin, org, "in", 61, map[string]any{"front": poseDark}); st != 200 || out.Face.Status != "pass" {
			t.Fatal("evening scan", st, out)
		}
		// Clocking out with someone else's face: refused, written down, and the
		// refusal says the picture was dark.
		st, out := scan(t, erin, org, "out", 60, map[string]any{"front": poseDark})
		if st != 422 || !strings.Contains(out.Error.Message, "มืด") {
			t.Fatal("wrong face", st, out)
		}
		var days []struct {
			Date           string `json:"date"`
			Status         string `json:"status"`
			ScanFailedKind string `json:"scanFailedKind"`
			ScanFailedAt   *int64 `json:"scanFailedAt"`
		}
		erin.call("GET", base+"/me", nil, &days)
		found := false
		for _, d := range days {
			if d.ScanFailedKind == "out" && d.ScanFailedAt != nil {
				found = true
			}
		}
		if !found {
			t.Fatal("history does not show the failed scan", days)
		}
		// Given up: told by the browser, or found when a new scan starts.
		var ch struct {
			ID       string `json:"id"`
			Attempts int    `json:"attempts"`
		}
		erin.call("POST", base+"/face/challenge", map[string]any{"kind": "out"}, &ch)
		var ab struct {
			Attempts int `json:"attempts"`
		}
		if st := erin.call("POST", base+"/face/challenge/"+ch.ID+"/abandon", map[string]any{"reason": "ไม่เห็นท่าหลับตา"}, &ab); st != 200 || ab.Attempts != 2 {
			t.Fatal("abandon", st, ab)
		}
		if st := bob.call("POST", base+"/face/challenge/"+ch.ID+"/abandon", map[string]any{}, nil); st != 404 {
			t.Fatal("someone else's challenge", st)
		}
		erin.call("POST", base+"/face/challenge", map[string]any{"kind": "out"}, &ch) // closed the app
		erin.call("POST", base+"/face/challenge", map[string]any{"kind": "out"}, &ch)
		if ch.Attempts != 3 {
			t.Fatal("unanswered scan not counted", ch)
		}
		// Three in a day: the scan can go to HRD (here with the wrong face).
		if st, out := scan(t, erin, org, "out", 60, map[string]any{"review": true}); st != 200 || out.Face.Status != "review" {
			t.Fatal("send to HRD", st, out)
		}
		var log struct {
			Failures []struct {
				UserID string `json:"userId"`
				Kind   string `json:"kind"`
				Reason string `json:"reason"`
				Score  *int   `json:"score"`
			} `json:"failures"`
		}
		if st := admin.call("GET", base+"/log", nil, &log); st != 200 {
			t.Fatal("log", st)
		}
		var reasons []string
		for _, f := range log.Failures {
			if f.UserID == erin.user["id"].(string) {
				reasons = append(reasons, f.Reason)
			}
		}
		if len(reasons) != 4 || !strings.Contains(reasons[0], "ไม่ตรง") || !strings.Contains(reasons[1], "ไม่เห็นท่าหลับตา") {
			t.Fatal("HRD log failures", reasons)
		}
		if st := erin.call("GET", base+"/log", nil, nil); st != 403 {
			t.Fatal("member reads the log", st)
		}
	})

	t.Run("withdraw consent", func(t *testing.T) {
		var me map[string]any
		if st := bob.call("DELETE", base+"/face/me", nil, &me); st != 200 || me["status"] != "none" {
			t.Fatal(st, me)
		}
		if st, _, _ := admin.raw("GET", base+"/face/users/"+bob.user["id"].(string)+"/photo", "", nil); st != 404 {
			t.Fatal("photo kept after withdrawal", st)
		}
	})
}
