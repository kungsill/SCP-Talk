package ai

import (
	"math"
	"regexp"
	"sort"
	"strings"
	"unicode"
)

// Passage is a piece of knowledge the asker is allowed to read.
type Passage struct {
	SourceKind string // "kb" | "wiki" | "announcement" | a future internal system
	SourceID   string
	Title      string
	Version    string // document version, if any
	Updated    int64  // ms since epoch
	Category   string
	Level      Level
	Text       string
	Link       string // where to open it in SCP Talk
	Score      float64
}

// Terms splits text for matching. Thai is written without spaces, so runs of
// Thai letters become overlapping three-letter pieces; other words stay whole.
func Terms(text string) []string {
	var out []string
	var run []rune
	thai := false
	flush := func() {
		if len(run) == 0 {
			return
		}
		if thai {
			if len(run) < 3 {
				out = append(out, string(run))
			}
			for i := 0; i+3 <= len(run); i++ {
				out = append(out, string(run[i:i+3]))
			}
		} else if len(run) >= 2 {
			out = append(out, string(run))
		}
		run = run[:0]
	}
	for _, r := range strings.ToLower(text) {
		isThai := r >= 0x0E00 && r <= 0x0E7F
		isWord := isThai || unicode.IsLetter(r) || unicode.IsDigit(r)
		if !isWord || (len(run) > 0 && isThai != thai) {
			flush()
		}
		if isWord {
			thai = isThai
			run = append(run, r)
		}
	}
	flush()
	return out
}

// Chunk cuts a document into pieces of about size characters, on paragraph
// and line breaks where possible, so each answer cites a focused passage.
func Chunk(text string, size int) []string {
	if size <= 0 {
		size = 700
	}
	text = strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")
	var paras []string
	for _, p := range strings.Split(text, "\n") {
		if p = strings.TrimSpace(p); p != "" {
			paras = append(paras, p)
		}
	}
	var out []string
	var cur strings.Builder
	push := func() {
		if s := strings.TrimSpace(cur.String()); s != "" {
			out = append(out, s)
		}
		cur.Reset()
	}
	for _, p := range paras {
		r := []rune(p)
		for len(r) > size { // one very long paragraph
			if cur.Len() > 0 {
				push()
			}
			out = append(out, string(r[:size]))
			r = r[size-size/8:] // small overlap keeps a sentence that crosses the cut
		}
		if len([]rune(cur.String()))+len(r)+1 > size && cur.Len() > 0 {
			push()
		}
		if cur.Len() > 0 {
			cur.WriteString("\n")
		}
		cur.WriteString(string(r))
	}
	push()
	return out
}

// Rank scores passages against the question (BM25 over Terms) and returns
// the best ones that cover enough of the question, highest first.
func Rank(question string, passages []Passage, limit int) []Passage {
	q := uniq(Terms(stripFiller(question)))
	if len(q) == 0 || len(passages) == 0 {
		return nil
	}
	docs := make([]map[string]int, len(passages))
	df := map[string]int{}
	total := 0
	for i, p := range passages {
		tf := map[string]int{}
		for _, t := range Terms(p.Title + "\n" + p.Text) {
			tf[t]++
		}
		docs[i] = tf
		for _, t := range q {
			if tf[t] > 0 {
				df[t]++
			}
		}
		for _, n := range tf {
			total += n
		}
	}
	avg := float64(total) / float64(len(passages))
	const k1, b = 1.2, 0.75
	n := float64(len(passages))
	idf := func(t string) float64 { return math.Log(1 + (n-float64(df[t])+0.5)/(float64(df[t])+0.5)) }
	weight := 0.0 // the whole question, rare pieces counting more
	for _, t := range q {
		d := math.Max(float64(df[t]), 1)          // a piece no document has weighs as a rare one, not more:
		weight += math.Log(1 + (n-d+0.5)/(d+0.5)) // in a small knowledge base it would outweigh any match
	}
	var out []Passage
	for i, p := range passages {
		length := 0
		for _, c := range docs[i] {
			length += c
		}
		score, matched, covered := 0.0, 0, 0.0
		for _, t := range q {
			f := float64(docs[i][t])
			if f == 0 {
				continue
			}
			matched++
			covered += idf(t)
			score += idf(t) * f * (k1 + 1) / (f + k1*(1-b+b*float64(length)/avg))
		}
		// Require a real share of the question to appear, not one common syllable.
		// Common pieces ("สำหรับ", "ที่ฉัน") are in almost every document, so the
		// share is weighted: a general request that only shares those gets no
		// passage. Real questions with a request in front ("อ้างอิงแหล่งที่มาด้วย:
		// …") cover about 0.3, so the bar is low; passages that still slip
		// through come with a prompt that says they may be unrelated.
		if float64(matched)/float64(len(q)) < 0.34 || covered/weight < 0.27 || score <= 0 {
			continue
		}
		// The document's title names its subject: a question its title answers
		// ("ค่าเช่าที่พัก…") ranks above a document that only shares the
		// surrounding words ("เหมาจ่าย", "ข้าราชการระดับ", "วันละ").
		inTitle := 0.0
		title := map[string]bool{}
		for _, t := range Terms(p.Title) {
			title[t] = true
		}
		for _, t := range q {
			if title[t] {
				inTitle += idf(t)
			}
		}
		p.Score = score * float64(matched) / float64(len(q)) * (1 + inTitle/weight)
		out = append(out, p)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Score > out[j].Score })
	if limit > 0 && len(out) > limit {
		out = out[:limit]
	}
	return out
}

// Polite and question words that documents never contain.
var filler = strings.NewReplacer(
	// Only words that are never part of a longer word ("คะ" is in "คะแนน", "ว่า" in "ว่าง").
	"น้องชมพู", " ", "@", " ", "ครับ", " ", "ค่ะ", " ", "หน่อย", " ", "อยากทราบ", " ", "อยากรู้", " ", "ขอถาม", " ",
	"สอบถาม", " ", "ช่วยบอก", " ", "ได้ไหม", " ", "อย่างไร", " ", "ยังไง", " ", "เท่าไหร่", " ", "เท่าไร", " ",
	"หรือเปล่า", " ", "หรือไม่", " ", "คืออะไร", " ",
)

func stripFiller(q string) string { return filler.Replace(strings.ToLower(q)) }

func uniq(in []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, s := range in {
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}

// followUpRe: words that point back at the conversation ("แล้วถ้า…",
// "…ล่ะ", "เมื่อกี้", "ทำให้…กว่านี้").
var followUpRe = regexp.MustCompile(`^(?:แล้ว|และ|ส่วน|งั้น)|ล่ะ|เมื่อกี้|เมื่อกี๊|ที่ว่า|ข้างบน|ข้างต้น|กว่านี้|อีกที|ลงอีก|ขึ้นอีก|ที่ให้จำ|ที่บอก|ที่ถามไป|อันนั้น|แบบนั้น|อันเดิม`)

// FollowUp reports whether a question carries on from earlier turns rather
// than standing alone: it points back, or it is a few words with no topic of
// its own ("ต้องทำยังไง", "เมื่อวานนะ").
func FollowUp(question string) bool {
	q := strings.TrimSpace(strings.ToLower(question))
	if followUpRe.MatchString(q) {
		return true
	}
	content := 0
	for _, r := range stripFiller(q) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.Is(unicode.Mn, r) {
			content++
		}
	}
	return content <= 12 && Analyze(question).Category == CatGeneral
}

// SearchText is what to look the question up by: a follow-up is searched
// together with the turns it follows (newest last, back to the question that
// started the topic, at most three); any other question by itself.
func SearchText(question string, earlier []string) string {
	if len(earlier) == 0 || !FollowUp(question) {
		return question
	}
	parts := []string{question}
	for i := len(earlier) - 1; i >= 0 && len(parts) <= 3; i-- {
		parts = append([]string{earlier[i]}, parts...)
		if !FollowUp(earlier[i]) {
			break
		}
	}
	return strings.Join(parts, " ")
}
