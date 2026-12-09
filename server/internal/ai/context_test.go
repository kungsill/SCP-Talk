package ai

import (
	"context"
	"strings"
	"testing"
)

// A follow-up keeps its conversation (8 Dec evaluation, CTX-004/006 and the
// draft and percentage cases): it goes where the earlier turns could go, it
// carries the asker's earlier turns, and a question about something the asker
// said is answered from it, not refused for want of a document.
func TestFollowUpKeepsContext(t *testing.T) {
	var sent []ProviderConfig
	var prompts []string
	call := func(_ context.Context, p ProviderConfig, msgs []Message, _ int) (Reply, error) {
		sent = append(sent, p)
		prompts = append(prompts, msgs[0].Content+"\n"+msgs[1].Content)
		return Reply{Text: "ได้ค่ะ"}, nil
	}
	providers := []ProviderConfig{routerRow(RouteLocal), routerRow(RouteExternal)}
	ask := func(q string, earlier []string, floor Level) Result {
		sent, prompts = nil, nil
		return Answer(context.Background(), call, Request{Question: q, Analysis: Analyze(q), Providers: providers, Session: "scptalk:c1", Earlier: earlier, Floor: floor})
	}

	// Alone, a public question goes to the cloud (faster).
	if res := ask("ทำให้สั้นลงอีก", nil, 0); res.Level != Public || sent[0].ID != "router-external" {
		t.Fatal("public question", res.Level, sent)
	}
	// After a draft (internal, answered by Typhoon) it stays local, with the draft request.
	draft := []string{"ช่วยร่างข้อความแจ้งงดใช้ลิฟต์ตึกผู้ป่วยนอกวันเสาร์นี้"}
	if res := ask("ทำให้สั้นลงอีก", draft, 0); res.Level != Internal || sent[0].ID != "router-local" || sent[0].Router.Session != "scptalk:c1:local" || !strings.Contains(prompts[0], "งดใช้ลิฟต์") {
		t.Fatal("draft follow-up", res.Level, sent, prompts)
	}
	if res := ask("แล้วถ้าเป็น 20% ล่ะ", []string{"คำนวณ 15% ของ 2,000"}, 0); res.Level != Internal || sent[0].ID != "router-local" || !strings.Contains(prompts[0], "15% ของ 2,000") {
		t.Fatal("percentage follow-up", res.Level, sent)
	}
	// Knowledge an earlier answer used raised the floor (from the usage log), capped at internal.
	if res := ask("ขอบคุณค่ะ สรุปอีกทีได้ไหม", []string{"ขอบคุณ"}, Restricted); res.Level != Internal || res.Outcome != "answered" || sent[0].ID != "router-local" {
		t.Fatal("floor", res.Level, res.Outcome, sent)
	}
	// A public conversation stays public.
	if res := ask("แล้วถ้าเป็นกลอนแปดล่ะ", []string{"เขียนกลอนสั้นเรื่องฝน"}, 0); res.Level != Public || sent[0].ID != "router-external" || !strings.Contains(prompts[0], "กลอนสั้นเรื่องฝน") {
		t.Fatal("public follow-up", res.Level, sent)
	}

	// CTX-004: the asker said the date; asking it back needs no document.
	meeting := []string{"ประชุมครั้งหน้าวันที่ 15 ธันวาคม"}
	if res := ask("ประชุมครั้งหน้าวันที่เท่าไร", nil, 0); res.Outcome != "no_source" {
		t.Fatal("alone it is a lookup", res.Outcome)
	}
	if res := ask("ประชุมครั้งหน้าวันที่เท่าไร", meeting, 0); res.Outcome != "answered" || len(prompts) != 1 || !strings.Contains(prompts[0], "15 ธันวาคม") || !strings.Contains(prompts[0], "ตอบจากข้อความนั้นเท่านั้น") {
		t.Fatal("from the conversation", res.Outcome, prompts)
	}
	// A hospital rule is still looked up, whatever was said before.
	if res := ask("ระเบียบการลาพักผ่อนของโรงพยาบาลเป็นอย่างไร", []string{"ขั้นตอนเบิกเงินของโรงพยาบาล"}, 0); res.Outcome != "no_source" || len(sent) != 0 {
		t.Fatal("rule question answered without a document", res.Outcome)
	}
	// A turn with personal data was refused and is never sent on.
	if ask("แล้วสรุปอีกทีได้ไหม", []string{"ผู้ป่วย HN 12345678 แพ้ยาอะไร", "เขียนกลอนสั้นเรื่องฝน"}, 0); len(prompts) != 1 || strings.Contains(prompts[0], "12345678") || !strings.Contains(prompts[0], "กลอนสั้น") {
		t.Fatal("personal data in the context", prompts)
	}
}

func TestFromConversation(t *testing.T) {
	cases := []struct {
		q       string
		earlier []string
		want    bool
	}{
		{"ประชุมครั้งหน้าวันที่เท่าไร", []string{"ประชุมครั้งหน้าวันที่ 15 ธันวาคม"}, true},
		{"รหัสห้องประชุมคืออะไรนะ", []string{"จำไว้นะ รหัสห้องประชุมคือ 4521"}, true},
		{"ระเบียบการลาของโรงพยาบาล", []string{"ขั้นตอนเบิกเงินโรงพยาบาล"}, false},
		{"กี่โมง", []string{"ประชุมกี่โมง"}, false}, // too short to tell
		{"ประชุมครั้งหน้าวันที่เท่าไร", nil, false},
	}
	for _, c := range cases {
		if got := FromConversation(c.q, c.earlier); got != c.want {
			t.Errorf("FromConversation(%q, %q) = %v", c.q, c.earlier, got)
		}
	}
}
