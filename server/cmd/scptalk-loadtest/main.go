// Command scptalk-loadtest simulates a hospital's worth of staff against a
// TEST server (never the live one): everyone signed in with the real-time
// connection open, chatting in department groups and one org-wide group,
// opening the chat list and reading chats. It reports how long each action
// takes and how fast messages reach the other people.
//
//	scptalk-loadtest -url http://127.0.0.1:18089 -users 300 -rate 2 -duration 2m
//
// The server must run with SCP_TRUST_PROXY=true and SCP_REGISTRATION_MODE=open
// (each simulated person gets its own X-Forwarded-For, like real phones).
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

var (
	base     = flag.String("url", "http://127.0.0.1:18089", "test server")
	users    = flag.Int("users", 300, "simulated staff")
	deptSize = flag.Int("dept", 12, "people per department group")
	rate     = flag.Float64("rate", 2, "messages per person per minute")
	duration = flag.Duration("duration", 2*time.Minute, "how long to keep chatting")
	tag      = flag.String("tag", strconv.FormatInt(time.Now().Unix(), 36), "name prefix")
)

var client = &http.Client{Timeout: 30 * time.Second, Transport: &http.Transport{MaxIdleConnsPerHost: 2000, MaxConnsPerHost: 0}}

type person struct {
	i      int
	id     string
	token  string
	ip     string
	dept   string
	allOrg string
}

// ---- timing ----

type stats struct {
	mu   sync.Mutex
	ms   map[string][]float64
	errs map[string]int
}

func newStats() *stats { return &stats{ms: map[string][]float64{}, errs: map[string]int{}} }
func (s *stats) add(k string, d time.Duration) {
	s.mu.Lock()
	s.ms[k] = append(s.ms[k], float64(d.Microseconds())/1000)
	s.mu.Unlock()
}
func (s *stats) fail(k string) { s.mu.Lock(); s.errs[k]++; s.mu.Unlock() }
func pct(v []float64, p float64) float64 {
	if len(v) == 0 {
		return 0
	}
	i := int(float64(len(v)-1) * p)
	return v[i]
}
func (s *stats) print(title string, secs float64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	fmt.Printf("\n== %s\n%-22s %8s %8s %8s %8s %8s %8s %6s\n", title, "action", "count", "per_sec", "p50_ms", "p95_ms", "p99_ms", "max_ms", "errors")
	keys := make([]string, 0, len(s.ms))
	for k := range s.ms {
		keys = append(keys, k)
	}
	for k := range s.errs {
		if _, ok := s.ms[k]; !ok {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	for _, k := range keys {
		v := s.ms[k]
		sort.Float64s(v)
		mx := 0.0
		if len(v) > 0 {
			mx = v[len(v)-1]
		}
		fmt.Printf("%-22s %8d %8.1f %8.1f %8.1f %8.1f %8.1f %6d\n", k, len(v), float64(len(v))/secs, pct(v, .5), pct(v, .95), pct(v, .99), mx, s.errs[k])
	}
}

// ---- HTTP ----

func call(p *person, st *stats, name, method, path string, body any, out any) error {
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, *base+path, rd)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Forwarded-For", p.ip)
	if p.token != "" {
		req.Header.Set("Authorization", "Bearer "+p.token)
	}
	t := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		st.fail(name)
		return err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	st.add(name, time.Since(t))
	if resp.StatusCode >= 300 {
		st.fail(name)
		return fmt.Errorf("%s %s: %d %s", method, path, resp.StatusCode, strings.TrimSpace(string(data)))
	}
	if out != nil {
		return json.Unmarshal(data, out)
	}
	return nil
}

func parallel(n, workers int, f func(i int)) {
	var wg sync.WaitGroup
	ch := make(chan int)
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range ch {
				f(i)
			}
		}()
	}
	for i := 0; i < n; i++ {
		ch <- i
	}
	close(ch)
	wg.Wait()
}

func must(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "setup failed:", err)
		os.Exit(1)
	}
}

func main() {
	flag.Parse()
	setup := newStats()
	people := make([]*person, *users)
	start := time.Now()

	// 1. Sign up everyone (as the HR import would create them).
	var firstErr atomic.Value
	parallel(*users, 32, func(i int) {
		p := &person{i: i, ip: fmt.Sprintf("10.%d.%d.%d", i/65536%256, i/256%256, i%256+1)}
		var out struct {
			AccessToken string `json:"accessToken"`
			User        struct {
				ID string `json:"id"`
			} `json:"user"`
		}
		err := call(p, setup, "register", "POST", "/api/v1/auth/register", map[string]any{
			"email": fmt.Sprintf("load-%s-%d@load.local", *tag, i), "password": "Load-test-123!", "displayName": fmt.Sprintf("ทดสอบ %d", i), "platform": "web"}, &out)
		if err != nil {
			firstErr.CompareAndSwap(nil, err)
			return
		}
		p.id, p.token = out.User.ID, out.AccessToken
		people[i] = p
	})
	if e := firstErr.Load(); e != nil {
		must(e.(error))
	}
	admin := people[0]
	var org struct {
		ID         string `json:"id"`
		InviteCode string `json:"inviteCode"`
	}
	must(call(admin, setup, "create_org", "POST", "/api/v1/orgs", map[string]any{"name": "โรงพยาบาลทดสอบโหลด " + *tag}, &org))
	parallel(*users-1, 32, func(i int) {
		_ = call(people[i+1], setup, "join_org", "POST", "/api/v1/orgs/join", map[string]any{"inviteCode": org.InviteCode}, nil)
	})

	// 2. One org-wide group with everybody, and department groups.
	ids := make([]string, 0, *users)
	for _, p := range people[1:] {
		ids = append(ids, p.id)
	}
	var big struct {
		ID string `json:"id"`
	}
	must(call(admin, setup, "create_group", "POST", "/api/v1/conversations/group", map[string]any{"orgId": org.ID, "name": "รวมใจ (ทดสอบ)", "memberIds": ids}, &big))
	for d := 0; d*(*deptSize) < *users; d++ {
		lo, hi := d*(*deptSize), min((d+1)*(*deptSize), *users)
		owner := people[lo]
		var mem []string
		for _, p := range people[lo+1 : hi] {
			mem = append(mem, p.id)
		}
		if len(mem) == 0 {
			mem = []string{admin.id}
		}
		var g struct {
			ID string `json:"id"`
		}
		must(call(owner, setup, "create_group", "POST", "/api/v1/conversations/group", map[string]any{"orgId": org.ID, "name": fmt.Sprintf("หน่วยงาน %d", d+1), "memberIds": mem}, &g))
		for _, p := range people[lo:hi] {
			p.dept, p.allOrg = g.ID, big.ID
		}
	}
	setupSecs := time.Since(start).Seconds()
	setup.print(fmt.Sprintf("setup: %d people, %d departments (%.1fs)", *users, (*users+*deptSize-1) / *deptSize, setupSecs), setupSecs)

	// 3. Everyone opens the app: real-time connection + chat list.
	run := newStats()
	ctx, cancel := context.WithCancel(context.Background())
	var delivered, connected, dropped atomic.Int64
	wsURL := strings.Replace(*base, "http", "ws", 1) + "/ws?token="
	var wg sync.WaitGroup
	parallel(*users, 64, func(i int) {
		p := people[i]
		t := time.Now()
		c, _, err := websocket.Dial(ctx, wsURL+p.token, &websocket.DialOptions{HTTPHeader: http.Header{"X-Forwarded-For": {p.ip}}})
		if err != nil {
			run.fail("ws_connect")
			return
		}
		run.add("ws_connect", time.Since(t))
		c.SetReadLimit(1 << 20)
		connected.Add(1)
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer c.CloseNow()
			for {
				_, data, err := c.Read(ctx)
				if err != nil {
					if ctx.Err() == nil {
						dropped.Add(1)
					}
					return
				}
				var ev struct {
					Type string `json:"type"`
					Data struct {
						Body string `json:"body"`
					} `json:"data"`
				}
				if json.Unmarshal(data, &ev) != nil || ev.Type != "message.new" {
					continue
				}
				if at, ok := strings.CutPrefix(ev.Data.Body, "t="); ok {
					if ns, err := strconv.ParseInt(strings.Fields(at)[0], 10, 64); err == nil {
						run.add("delivery", time.Since(time.Unix(0, ns)))
						delivered.Add(1)
					}
				}
			}
		}()
		_ = call(p, run, "open_app_burst", "GET", "/api/v1/conversations", nil, nil) // everyone at the same moment
	})
	fmt.Printf("\nconnected %d / %d real-time connections\n", connected.Load(), *users)

	// 4. Chat for the duration: messages, chat list, reading a chat.
	var sent atomic.Int64
	var expected atomic.Int64
	deptMembers := map[string]int{}
	for _, p := range people {
		deptMembers[p.dept]++
	}
	t0 := time.Now()
	end := t0.Add(*duration)
	var act sync.WaitGroup
	for _, p := range people {
		act.Add(1)
		go func(p *person) {
			defer act.Done()
			gap := time.Duration(float64(time.Minute) / *rate)
			time.Sleep(time.Duration(rand.Int64N(int64(gap))))
			n := 0
			for time.Now().Before(end) {
				conv, fan := p.dept, deptMembers[p.dept]-1
				if rand.IntN(20) == 0 { // 1 in 20 goes to the org-wide group
					conv, fan = p.allOrg, *users-1
				}
				n++
				body := fmt.Sprintf("t=%d ข้อความทดสอบจากคนที่ %d", time.Now().UnixNano(), p.i)
				if call(p, run, "send_message", "POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"type": "text", "body": body, "clientMsgId": fmt.Sprintf("%s-%d-%d", *tag, p.i, n)}, nil) == nil {
					sent.Add(1)
					expected.Add(int64(fan + 1)) // the sender gets its own copy too
				}
				if rand.IntN(3) == 0 {
					_ = call(p, run, "open_chat_list", "GET", "/api/v1/conversations", nil, nil)
				}
				if rand.IntN(3) == 0 {
					_ = call(p, run, "read_chat", "GET", "/api/v1/conversations/"+p.dept+"/messages", nil, nil)
				}
				time.Sleep(gap/2 + time.Duration(rand.Int64N(int64(gap))))
			}
		}(p)
	}
	act.Wait()
	time.Sleep(3 * time.Second) // let the last messages arrive
	secs := time.Since(t0).Seconds()
	cancel()
	wg.Wait()
	run.print(fmt.Sprintf("%d people chatting for %s (about %.1f messages/person/minute)", *users, duration.String(), *rate), secs)
	exp := expected.Load()
	fmt.Printf("\nmessages sent: %d (%.1f/s) · deliveries expected %d, received %d (%.2f%%) · connections dropped: %d\n",
		sent.Load(), float64(sent.Load())/secs, exp, delivered.Load(), 100*float64(delivered.Load())/float64(max(exp, 1)), dropped.Load())
}
