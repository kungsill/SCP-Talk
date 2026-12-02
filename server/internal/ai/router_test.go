package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func routerRow(route string) ProviderConfig {
	p := ProviderConfig{ID: "router-" + route, Kind: KindRouter, Name: "Router " + route, BaseURL: "http://127.0.0.1:8010", Model: route, Enabled: true, Remaining: -1, Priority: 0}
	if route == RouteLocal {
		p.MaxLevel, p.Roles, p.Priority = Internal, []string{"general", "it", "analysis", "medical"}, 1
	} else {
		p.MaxLevel, p.Roles = Public, []string{"general", "analysis", "it"}
	}
	return p
}

func TestRouterRowsFollowThePolicy(t *testing.T) {
	cloud, loc := routerRow(RouteExternal), routerRow(RouteLocal)
	if cloud.Local() || !loc.Local() {
		t.Fatal("the external router row sends data out; the local one does not")
	}
	all := []ProviderConfig{cloud, loc, local()}
	if got := Eligible(all, Internal, ModeExternal, "general"); len(got) != 2 || got[0].ID != "router-local" {
		t.Fatal("internal data stays local even when the asker prefers the cloud", got)
	}
	if got := Eligible(all, Public, ModeExternal, "general"); got[0].ID != "router-external" {
		t.Fatal("cloud first when chosen", got)
	}
	if got := Eligible(all, Public, ModeLocalOnly, "general"); len(got) != 2 || got[0].ID != "router-local" {
		t.Fatal("local only", got)
	}
	cloud.MaxLevel = Restricted
	if got := Eligible([]ProviderConfig{cloud}, Restricted, ModeAuto, "general"); len(got) != 0 {
		t.Fatal("restricted never goes out through the router", got)
	}
}

func TestRouterRoutingAndMemory(t *testing.T) {
	var calls []ProviderConfig
	call := func(_ context.Context, p ProviderConfig, _ []Message, _ int) (Reply, error) {
		calls = append(calls, p)
		src := "KKU Cloud (gemma4-e4b)"
		if p.Router.Route == RouteSearch {
			src = "SearXNG + KKU Cloud (gemma4-e4b)"
		}
		return Reply{Text: "คำตอบค่ะ", Source: src}, nil
	}
	providers := []ProviderConfig{routerRow(RouteLocal), routerRow(RouteExternal), local()}

	// A public question about today: web search through the cloud row, with the web note.
	q := "ราคาทองคำวันนี้เท่าไหร่"
	res := Answer(context.Background(), call, Request{Question: q, Analysis: Analyze(q), Providers: providers, Session: "scptalk:c1"})
	if res.Outcome != "answered" || !res.Web || calls[0].Router.Route != RouteSearch || calls[0].Router.Session != "scptalk:c1:cloud" || calls[0].Router.Question != q {
		t.Fatalf("search: %+v %+v", res, calls)
	}
	if !strings.Contains(res.Text, "ค้นหาเว็บ") || strings.Contains(res.Text, generalNote) {
		t.Fatal("web note", res.Text)
	}
	// A plain public question in auto: the cloud, no search.
	calls = nil
	g := "เล่ามุกตลกให้ฟังหน่อย"
	res = Answer(context.Background(), call, Request{Question: g, Analysis: Analyze(g), Providers: providers, Session: "scptalk:c1"})
	if calls[0].Router.Route != RouteExternal || res.Web {
		t.Fatalf("auto: %+v", calls)
	}
	// Internal knowledge: the local row and the local memory only.
	calls = nil
	a := Analyze("ลาพักผ่อนต้องยื่นล่วงหน้ากี่วัน")
	leave := Passage{Title: "ระเบียบการลา", Level: Internal, Text: "ยื่นล่วงหน้า 3 วันทำการ"}
	Answer(context.Background(), call, Request{Question: "ลาพักผ่อนต้องยื่นล่วงหน้ากี่วัน", Analysis: a, Passages: []Passage{leave}, Mode: ModeSearch, Providers: providers, Session: "scptalk:c1"})
	if len(calls) != 1 || calls[0].ID != "router-local" || calls[0].Router.Route != RouteLocal || calls[0].Router.Session != "scptalk:c1:local" {
		t.Fatalf("internal must stay local, even in search mode: %+v", calls)
	}
	// Dual: the merge is not remembered.
	calls = nil
	Answer(context.Background(), call, Request{Question: g, Analysis: Analyze(g), Mode: ModeDual, Providers: providers, Session: "scptalk:c1"})
	if len(calls) != 3 || calls[2].Router.Session != "" {
		t.Fatalf("dual merge: %+v", calls)
	}
}

func TestCallRouter(t *testing.T) {
	var got map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/ask-chompoo" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		_ = json.NewEncoder(w).Encode(map[string]string{"source": "KKU Cloud (m)", "reply": "<think>x</think>สวัสดีค่ะ"})
	}))
	defer srv.Close()
	p := routerRow(RouteExternal)
	p.BaseURL = srv.URL
	p.Router = RouterCall{Route: RouteExternal, Session: "s:cloud", Question: "คำถาม"}
	r, err := Call(context.Background(), p, []Message{{Role: "system", Content: "กฎ"}, {Role: "user", Content: "<ข้อมูลอ้างอิง>…</ข้อมูลอ้างอิง>\n\nคำถาม: คำถาม"}}, 100)
	if err != nil || r.Text != "สวัสดีค่ะ" || r.Source != "KKU Cloud (m)" {
		t.Fatal(r, err)
	}
	if got["prompt"] != "คำถาม" || got["system"] != "กฎ" || got["mode"] != "external" || got["remember"] != true || !strings.Contains(got["full_prompt"].(string), "<ข้อมูลอ้างอิง>") {
		t.Fatal("request", got)
	}
	// A local row can never be asked to send data out.
	l := routerRow(RouteLocal)
	l.BaseURL = srv.URL
	l.Router.Route = RouteSearch
	if _, err := Call(context.Background(), l, nil, 10); err == nil {
		t.Fatal("local row widened to search")
	}
	// The router's own failure text counts as no answer, so fallback happens.
	fail := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{"source": "Chompoo Local", "reply": "ขออภัยค่ะ ชมพูประมวลผลในเครื่องไม่สำเร็จ"})
	}))
	defer fail.Close()
	l = routerRow(RouteLocal)
	l.BaseURL = fail.URL
	if _, err := Call(context.Background(), l, []Message{{Role: "user", Content: "q"}}, 10); err == nil {
		t.Fatal("failure text accepted as an answer")
	}
}
