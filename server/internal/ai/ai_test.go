package ai

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestAnalyzeTopicsAndTasks(t *testing.T) {
	cases := []struct {
		q, cat, task string
		needs        bool
	}{
		{"เครื่องพิมพ์ชั้น 2 ปริ้นไม่ออก ทำยังไงดี", CatIT, TaskQA, false},
		{"Wi-Fi โรงพยาบาลรหัสผ่านอะไร", CatIT, TaskQA, false},
		{"ลาพักผ่อนต้องยื่นล่วงหน้ากี่วัน", CatHR, TaskQA, true},
		{"ขอแบบฟอร์มขออนุมัติไปราชการ", CatAdmin, TaskQA, true},
		{"เดือนนี้มีกิจกรรมอะไรบ้าง", CatAnnounce, TaskQA, true},
		{"ช่วยร่างหนังสือขอบคุณวิทยากร", CatAdmin, TaskDraft, false},
		{"สรุปข้อความนี้ให้หน่อย", CatGeneral, TaskSummarize, false},
		{"สูตร VLOOKUP ใน excel ใช้ยังไง", CatIT, TaskQA, false},
		{"เล่ามุกตลกให้ฟังหน่อย", CatGeneral, TaskQA, false},
		{"ระเบียบการเบิกค่าเดินทางไปราชการของโรงพยาบาล", CatFinance, TaskQA, true},
	}
	for _, c := range cases {
		a := Analyze(c.q)
		if a.Category != c.cat || a.Task != c.task || a.NeedsSources != c.needs {
			t.Errorf("%q: got %s/%s needs=%v, want %s/%s needs=%v", c.q, a.Category, a.Task, a.NeedsSources, c.cat, c.task, c.needs)
		}
	}
	if a := Analyze("เล่ามุกตลกให้ฟังหน่อย"); a.Level != Public {
		t.Error("general chit-chat should be public", a.Level)
	}
	if a := Analyze("ลาพักผ่อนต้องยื่นล่วงหน้ากี่วัน"); a.Level != Internal {
		t.Error("hospital rules are internal", a.Level)
	}
	if a := Analyze("ช่วยสรุปบันทึกการประชุมนี้: " + strings.Repeat("ก", 50)); a.Level != Internal {
		t.Error("pasted text to work on is internal", a.Level)
	}
	if a := Analyze("ผู้ป่วยไข้สูง ควรให้ยาอะไร"); !a.Diagnosis || a.Category != CatMedical || !a.NeedsSources {
		t.Error("diagnosis request", a)
	}
}

func TestSensitiveDataIsRefusedBeforeAnyAI(t *testing.T) {
	for _, q := range []string{
		"ผลแล็บของคนไข้เลขบัตร 1-1017-00230-70-1 ปกติไหม", // valid checksum
		"HN 1234567 นัดวันไหน",
		"คนไข้ชื่อสมศรี เตียง 5 แพ้ยาอะไร",
		"เบอร์ 081-234-5678 ของใคร",
		"ขอดูเวชระเบียนผู้ป่วย",
	} {
		a := Analyze(q)
		if a.Level != Restricted || a.Refusal == "" {
			t.Errorf("%q should be refused as restricted", q)
		}
		calls := 0
		res := Answer(context.Background(), func(context.Context, ProviderConfig, []Message, int) (Reply, error) {
			calls++
			return Reply{Text: "x"}, nil
		},
			Request{Question: q, Analysis: a, Providers: []ProviderConfig{local()}})
		if res.Outcome != "refused" || calls != 0 {
			t.Errorf("%q: outcome %s, calls %d", q, res.Outcome, calls)
		}
	}
	if Sensitive("รหัส 1234567890123 ไม่ใช่เลขบัตรจริง") { // checksum fails
		t.Error("13 digits without a valid checksum is not a national ID")
	}
}

func TestRankThaiWithoutSpaces(t *testing.T) {
	ps := []Passage{
		{Title: "ระเบียบการลา", Text: "การลาพักผ่อนประจำปี ให้ยื่นใบลาล่วงหน้าไม่น้อยกว่า 3 วันทำการ ผ่านหัวหน้างาน"},
		{Title: "คู่มือเครื่องพิมพ์", Text: "หากเครื่องพิมพ์กระดาษติด ให้เปิดฝาด้านหลังแล้วดึงกระดาษออก"},
		{Title: "ประกาศกีฬาสี", Text: "ขอเชิญร่วมงานกีฬาสีประจำปี วันศุกร์ที่ 5 ธันวาคม"},
	}
	got := Rank("อยากทราบว่าลาพักผ่อนต้องยื่นล่วงหน้ากี่วันคะ", ps, 3)
	if len(got) == 0 || got[0].Title != "ระเบียบการลา" {
		t.Fatalf("leave question: %+v", got)
	}
	got = Rank("เครื่องพิมพ์กระดาษติด", ps, 3)
	if len(got) == 0 || got[0].Title != "คู่มือเครื่องพิมพ์" {
		t.Fatalf("printer question: %+v", got)
	}
	if got := Rank("วิธีต่อ VPN จากบ้าน", ps, 3); len(got) != 0 {
		t.Fatalf("unrelated question matched: %+v", got)
	}
	chunks := Chunk(strings.Repeat("ย่อหน้าหนึ่ง\n", 200), 300)
	if len(chunks) < 5 {
		t.Fatal("chunking", len(chunks))
	}
	for _, c := range chunks {
		if len([]rune(c)) > 300 {
			t.Fatal("chunk too long", len([]rune(c)))
		}
	}
}

func local() ProviderConfig {
	return ProviderConfig{ID: "typhoon", Kind: KindOllama, Name: "Typhoon", BaseURL: "http://127.0.0.1:11434/v1", Model: "typhoon", MaxLevel: Internal, Roles: []string{"general", "it", "analysis"}, Priority: 1, Enabled: true, Remaining: -1}
}
func kku() ProviderConfig {
	return ProviderConfig{ID: "kku", Kind: KindOpenAI, Name: "KKU", BaseURL: "https://gen.ai.kku.ac.th/api/v1", Model: "gemma4-e4b", MaxLevel: Public, Roles: []string{"general", "analysis"}, Priority: 2, Enabled: true, Remaining: 1000}
}

func TestPolicyDecidesWhoSeesData(t *testing.T) {
	all := []ProviderConfig{kku(), local()}
	if got := Eligible(all, Internal, ModeAuto, "general"); len(got) != 1 || got[0].ID != "typhoon" {
		t.Fatal("internal data must stay local by default", got)
	}
	if got := Eligible(all, Public, ModeAuto, "analysis"); len(got) != 2 {
		t.Fatal("public data may use the approved outside AI", got)
	}
	if got := Eligible(all, Public, ModeLocalOnly, "general"); len(got) != 1 || got[0].ID != "typhoon" {
		t.Fatal("local-only mode", got)
	}
	k := kku()
	k.MaxLevel = Restricted // even a careless admin setting
	if got := Eligible([]ProviderConfig{k}, Restricted, ModeAuto, "general"); len(got) != 0 {
		t.Fatal("restricted data never goes outside", got)
	}
	k = kku()
	k.Remaining = 0
	if got := Eligible([]ProviderConfig{k}, Public, ModeAuto, "general"); len(got) != 0 {
		t.Fatal("quota used up", got)
	}
	c := ProviderConfig{ID: "copilot", Kind: KindCopilot, MaxLevel: Public, Roles: []string{"it"}, Enabled: true, Remaining: -1}
	if _, err := Call(context.Background(), c, nil, 10); !errors.Is(err, ErrNotLicensed) {
		t.Fatal("copilot stand-in must not answer", err)
	}
}

func TestAnswerFlow(t *testing.T) {
	var asked []string
	call := func(_ context.Context, p ProviderConfig, msgs []Message, _ int) (Reply, error) {
		asked = append(asked, p.ID)
		if p.ID == "typhoon-down" {
			return Reply{}, errors.New("down")
		}
		return Reply{Text: "คำตอบจาก " + p.ID + " [1] ค่ะ", PromptTokens: 10, CompletionTokens: 5}, nil
	}
	leave := Passage{SourceKind: "kb", Title: "ระเบียบการลา", Version: "2", Level: Internal, Text: "ยื่นล่วงหน้า 3 วันทำการ"}

	// A rule question without sources: "not found", no AI called.
	a := Analyze("ลาพักผ่อนต้องยื่นล่วงหน้ากี่วัน")
	res := Answer(context.Background(), call, Request{Question: "x", Analysis: a, Providers: []ProviderConfig{local(), kku()}})
	if res.Outcome != "no_source" || len(asked) != 0 || !strings.Contains(res.Text, "ไม่พบ") {
		t.Fatal("no source", res, asked)
	}
	// With the document: answered locally (internal), sources listed by the server.
	res = Answer(context.Background(), call, Request{Question: "ลาพักผ่อนต้องยื่นล่วงหน้ากี่วัน", Analysis: a, Passages: []Passage{leave}, Providers: []ProviderConfig{kku(), local()}})
	if res.Outcome != "answered" || res.ProviderID != "typhoon" || !strings.Contains(res.Text, "📚 แหล่งข้อมูล\n1. ระเบียบการลา · ฉบับ 2") {
		t.Fatalf("answered: %+v", res)
	}
	// The prompt carries the source as data and the rules.
	msgs := Prompt(Request{Question: "q", Analysis: a, Passages: []Passage{leave}})
	if !strings.Contains(msgs[1].Content, "<ข้อมูลอ้างอิง>") || !strings.Contains(msgs[0].Content, "ห้ามแต่งระเบียบ") {
		t.Fatal("prompt", msgs)
	}
	// Fallback stays inside what is allowed: local down, internal data -> no outside AI.
	asked = nil
	down := local()
	down.ID = "typhoon-down"
	res = Answer(context.Background(), call, Request{Question: "q", Analysis: a, Passages: []Passage{leave}, Providers: []ProviderConfig{down, kku()}})
	if res.Outcome != "error" || len(asked) != 1 || asked[0] != "typhoon-down" {
		t.Fatalf("fallback must not send internal data outside: %+v %v", res, asked)
	}
	// Public question: local down -> KKU answers.
	asked = nil
	g := Analyze("เล่ามุกตลกให้ฟังหน่อย")
	res = Answer(context.Background(), call, Request{Question: "q", Analysis: g, Providers: []ProviderConfig{down, kku()}})
	if res.Outcome != "answered" || res.ProviderID != "kku" || len(res.Tried) != 1 || !strings.Contains(res.Text, "ความรู้ทั่วไป") {
		t.Fatalf("public fallback: %+v", res)
	}
	// Dual: two allowed AIs and a merge into one answer.
	asked = nil
	res = Answer(context.Background(), call, Request{Question: "q", Analysis: g, Mode: ModeDual, Providers: []ProviderConfig{local(), kku()}})
	if res.Outcome != "answered" || len(res.Used) != 2 || len(asked) != 3 {
		t.Fatalf("dual: %+v %v", res, asked)
	}
	// A restricted document never reaches an AI.
	secret := leave
	secret.Level = Restricted
	asked = nil
	res = Answer(context.Background(), call, Request{Question: "q", Analysis: a, Passages: []Passage{secret}, Providers: []ProviderConfig{local()}})
	if res.Outcome != "refused" || len(asked) != 0 {
		t.Fatalf("restricted source: %+v", res)
	}
	// The AI found nothing in sources that only looked similar: standard "not found", no sources listed.
	nf := func(context.Context, ProviderConfig, []Message, int) (Reply, error) {
		return Reply{Text: "ไม่พบในคลังความรู้ค่ะ"}, nil
	}
	res = Answer(context.Background(), nf, Request{Question: "q", Analysis: a, Passages: []Passage{leave}, Providers: []ProviderConfig{local()}})
	if res.Outcome != "no_source" || strings.Contains(res.Text, "แหล่งข้อมูล") {
		t.Fatalf("model said not found: %+v", res)
	}
	if got := tidy("เนื้อหา\nค่ะ"); got != "เนื้อหา" {
		t.Fatal("tidy", got)
	}
	// Medical answers carry the clinical warning.
	m := Analyze("แนวทางการพยาบาลผู้ป่วยเบาหวาน")
	res = Answer(context.Background(), call, Request{Question: "q", Analysis: m, Passages: []Passage{{Title: "CPG เบาหวาน", Level: Internal, Text: "..."}}, Providers: []ProviderConfig{local()}})
	if !strings.Contains(res.Text, "ไม่ใช่การวินิจฉัย") {
		t.Fatal("medical note", res.Text)
	}
}
