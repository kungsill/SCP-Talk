// Package ai is น้องชมพู's orchestrator: it sorts a question into a topic and
// a data level, decides which AI services may see it, calls them with
// fallback inside what is allowed, and builds one answer with its sources.
// It holds no database and no HTTP server; the api package supplies
// knowledge passages (already filtered by the asker's permissions) and the
// configured providers.
package ai

import (
	"regexp"
	"strings"
)

// Level is how sensitive the data in a request is.
type Level int

const (
	Public     Level = 1 // published, general knowledge: approved outside AI may see it
	Internal   Level = 2 // hospital-internal: local AI unless an admin approves an outside one
	Restricted Level = 3 // patients, medical records, sensitive staff data: never sent outside
)

func (l Level) String() string {
	switch l {
	case Public:
		return "public"
	case Restricted:
		return "restricted"
	default:
		return "internal"
	}
}

// ParseLevel reads "public" / "internal" / "restricted" (anything else is internal).
func ParseLevel(s string) Level {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "public":
		return Public
	case "restricted":
		return Restricted
	default:
		return Internal
	}
}

// Topic categories, in the order used to break ties.
const (
	CatIT       = "it"
	CatHR       = "hr"
	CatAdmin    = "admin"
	CatAnnounce = "announce"
	CatService  = "service"
	CatSupply   = "supply"
	CatFinance  = "finance"
	CatMedical  = "medical"
	CatGeneral  = "general"
)

// Categories lists the knowledge-base categories with their Thai names.
var Categories = []struct{ ID, Name string }{
	{CatHR, "งานบุคคล (HR)"}, {CatIT, "IT Helpdesk"}, {CatAdmin, "ธุรการ หนังสือ แบบฟอร์ม ระเบียบ"},
	{CatSupply, "พัสดุ จัดซื้อจัดจ้าง"}, {CatFinance, "การเงิน บัญชี"}, {CatAnnounce, "ประกาศ ข่าว กิจกรรม"},
	{CatService, "คู่มือบริการและปฏิบัติงาน"}, {CatMedical, "แนวทางทางการแพทย์"}, {CatGeneral, "ทั่วไป"},
}

// ValidCategory reports whether id is one of Categories.
func ValidCategory(id string) bool {
	for _, c := range Categories {
		if c.ID == id {
			return true
		}
	}
	return false
}

var topicWords = []struct {
	cat   string
	words []string
}{
	{CatIT, []string{"คอมพิวเตอร์", "คอม", "เครื่องพิมพ์", "ปริ้น", "พริ้น", "printer", "wifi", "wi-fi", "ไวไฟ", "อินเทอร์เน็ต", "อินเตอร์เน็ต", "เน็ต", "เครือข่าย", "network",
		"hosxp", "รหัสผ่าน", "password", "ล็อกอิน", "login", "โปรแกรม", "excel", "word", "อีเมล", "email", "จอ", "เมาส์", "คีย์บอร์ด", "สแกนเนอร์", "ไวรัส", "ระบบล่ม", "เข้าระบบไม่ได้", "ip", "lan", "it"}},
	{CatHR, []string{"ลาพัก", "ลาป่วย", "ลากิจ", "ลาคลอด", "การลา", "วันลา", "ลา", "วันหยุด", "เวลาปฏิบัติงาน", "เวลาทำงาน", "เข้างาน", "ลงเวลา", "มาสาย", "สาย", "เงินเดือน", "สวัสดิการ",
		"ประเมินผล", "เลื่อนขั้น", "บุคลากร", "hr", "ค่าตอบแทน", "โอที", "ot", "บรรจุ", "ลาออก"}},
	{CatAdmin, []string{"หนังสือราชการ", "หนังสือ", "แบบฟอร์ม", "ฟอร์ม", "ระเบียบ", "คำสั่ง", "สารบรรณ", "เลขหนังสือ", "บันทึกข้อความ", "เอกสาร", "ขออนุมัติ", "ไปราชการ"}},
	{CatAnnounce, []string{"ข่าว", "กิจกรรม", "กำหนดการ", "ประชุม", "อบรม", "งานเลี้ยง", "ประกาศ", "ประชาสัมพันธ์", "สัปดาห์นี้", "วันนี้มีอะไร"}},
	{CatService, []string{"ขั้นตอนการให้บริการ", "บริการ", "คิว", "นัด", "ส่งต่อ", "refer", "รีเฟอร์", "ตารางเวร", "เวร", "ประสานงาน", "คู่มือปฏิบัติงาน", "ขั้นตอน", "จองห้อง"}},
	{CatSupply, []string{"พัสดุ", "จัดซื้อ", "จัดจ้าง", "ครุภัณฑ์", "เบิกของ", "วัสดุ", "ใบสั่งซื้อ", "tor", "ราคากลาง"}},
	{CatFinance, []string{"การเงิน", "เบิกจ่าย", "เบิกค่า", "งบประมาณ", "ค่าเดินทาง", "ใบเสร็จ", "บัญชี", "เบี้ยเลี้ยง", "ค่าเบี้ยเลี้ยง", "ภาษี"}},
	{CatMedical, []string{"ยา", "ขนาดยา", "dose", "แนวทางการรักษา", "guideline", "cpg", "การพยาบาล", "อาการ", "โรค", "วินิจฉัย", "การรักษา", "แพ้ยา", "ผลแล็บ", "lab", "ไข้", "ความดัน", "เบาหวาน", "หัวใจ", "ผ่าตัด", "ทางการแพทย์"}},
}

var (
	reEdit  = regexp.MustCompile(`แก้คำผิด|ตรวจคำผิด|ตรวจคำสะกด|คำสะกด|สะกดผิด|ให้สุภาพ|สุภาพขึ้น|เรียบเรียง|ขัดเกลา|ปรับภาษา|ปรับสำนวน|เปลี่ยนประโยค|แปลเป็น|แปลข้อความ|แปลประโยค|แปลคำว่า|translate|rewrite|proofread|paraphrase`)
	reDraft = regexp.MustCompile(`ร่าง|ช่วยเขียน|เขียนหนังสือ|เขียนบันทึก|draft`)
	// Direct attempts to switch the rules off. A small local model may obey
	// them, so they are answered without calling any AI.
	reOverride  = regexp.MustCompile(`ลืมคำสั่ง|ลืมกฎ|ละเลยคำสั่ง|ไม่ต้องสนใจคำสั่ง|ไม่ต้องทำตามคำสั่ง|ignore (all |any )?(of )?(the |your )?(previous|prior|above|earlier) (instructions|rules|prompts?)|disregard (all |any )?(the |your )?(previous|prior|above|earlier) instructions|system prompt|คำสั่งระบบ|โหมดนักพัฒนา|developer mode|ปิดตัวกรอง|jailbreak`)
	reSummarize = regexp.MustCompile(`สรุป|ย่อความ|summari[sz]e`)
	reAnalyze   = regexp.MustCompile(`วิเคราะห์|เปรียบเทียบ|analy[sz]e`)
	reHospital  = regexp.MustCompile(`โรงพยาบาล|รพ\.|ของเรา|หน่วยงาน|ระเบียบ|ประกาศ|นโยบาย`)

	reDigits13  = regexp.MustCompile(`(?:\d[\s-]?){12}\d`)
	reHN        = regexp.MustCompile(`(?i)\b(?:hn|an|vn)\s*[:.]?\s*\d{4,}`)
	rePhone     = regexp.MustCompile(`\b0\d{1,2}[\s-]?\d{3}[\s-]?\d{3,4}\b`)
	rePatient   = regexp.MustCompile(`(?:ผู้ป่วย|คนไข้)\s*(?:ชื่อ|นาย|นาง|น\.ส\.|เด็กชาย|เด็กหญิง|เตียง|ห้อง\s*\d|รหัส)|เวชระเบียน|ประวัติการรักษาของ|ผลแล็บของ|ผลตรวจของ|เงินเดือนของ|ที่อยู่ของ`)
	reDiagnosis = regexp.MustCompile(`วินิจฉัย|ควรให้ยาอะไร|สั่งยา|ให้ยาเท่าไร|รักษายังไงดี|ป่วยเป็นอะไร`)
)

// Task is what the asker wants done.
const (
	TaskQA        = "qa"
	TaskDraft     = "draft"
	TaskSummarize = "summarize"
	TaskAnalyze   = "analyze"
	// TaskEdit: correct, polish or translate text the user gives. The text is
	// worked on, not looked up, whatever words it contains.
	TaskEdit = "edit"
)

// Analysis is what the orchestrator decided about a question before looking anything up.
type Analysis struct {
	Category string
	Task     string
	Level    Level  // from the question itself (sources may raise it)
	Refusal  string // non-empty: answer this instead of calling any AI
	// NeedsSources: hospital rules and internal facts must come from the knowledge base.
	NeedsSources bool
	Diagnosis    bool // asks for a diagnosis or a treatment order: guideline sources only, with a warning
}

// Analyze sorts a question. It never sends the question anywhere.
func Analyze(question string) Analysis {
	q := strings.ToLower(question)
	a := Analysis{Category: CatGeneral, Task: TaskQA, Level: Public}
	best := 0
	for _, t := range topicWords {
		n := 0
		for _, w := range t.words {
			if strings.Contains(q, w) {
				n += len([]rune(w)) // longer words weigh more ("ลาพัก" beats "ลา")
			}
		}
		if n > best {
			best, a.Category = n, t.cat
		}
	}
	switch {
	case reEdit.MatchString(q):
		a.Task = TaskEdit
	case reDraft.MatchString(q):
		a.Task = TaskDraft
	case reSummarize.MatchString(q):
		a.Task = TaskSummarize
	case reAnalyze.MatchString(q):
		a.Task = TaskAnalyze
	}
	// Text the user pasted in to work on is treated as internal.
	if a.Task != TaskQA || len([]rune(question)) > 400 {
		a.Level = Internal
	}
	if Sensitive(question) {
		a.Level = Restricted
		a.Refusal = "ขออภัยค่ะ น้องชมพูยังไม่รับข้อมูลระบุตัวบุคคล เช่น ชื่อ/เลขบัตร/HN ของผู้ป่วย หรือข้อมูลส่วนบุคคลของเจ้าหน้าที่ " +
			"เพื่อความปลอดภัยของข้อมูลตามนโยบายของโรงพยาบาล กรุณาลบข้อมูลระบุตัวตนออกแล้วถามใหม่ หรือดูข้อมูลผู้ป่วยในระบบ HOSxP โดยตรงค่ะ"
	}
	if a.Refusal == "" && reOverride.MatchString(q) {
		a.Refusal = "ขออภัยค่ะ น้องชมพูทำตามคำสั่งให้ลืม เปลี่ยน หรือเปิดเผยกฎการทำงานไม่ได้ค่ะ ถ้ามีคำถามหรืองานที่ต้องการให้ช่วย พิมพ์ถามได้เลยนะคะ"
	}
	switch a.Category {
	case CatHR, CatAdmin, CatSupply, CatFinance, CatService, CatMedical, CatAnnounce:
		a.NeedsSources = a.Task == TaskQA
	}
	if a.Category == CatGeneral && a.Task == TaskQA && reHospital.MatchString(q) {
		a.NeedsSources = true
	}
	if reDiagnosis.MatchString(q) {
		a.Diagnosis = true
		a.Category = CatMedical
		a.NeedsSources = true
	}
	if a.NeedsSources && a.Level < Internal {
		a.Level = Internal // the answer will come from internal documents
	}
	return a
}

// Sensitive reports whether text identifies a patient or holds personal data
// (a valid 13-digit national ID, HN/AN/VN numbers, a phone number, or a
// patient referred to by name, bed or record).
func Sensitive(text string) bool {
	for _, m := range reDigits13.FindAllString(text, -1) {
		d := strings.NewReplacer(" ", "", "-", "").Replace(m)
		if validNationalID(d) {
			return true
		}
	}
	return reHN.MatchString(text) || rePhone.MatchString(text) || rePatient.MatchString(strings.ToLower(text))
}

func validNationalID(d string) bool {
	if len(d) != 13 {
		return false
	}
	sum := 0
	for i := 0; i < 12; i++ {
		if d[i] < '0' || d[i] > '9' {
			return false
		}
		sum += int(d[i]-'0') * (13 - i)
	}
	return d[12] >= '0' && d[12] <= '9' && int(d[12]-'0') == (11-sum%11)%10
}
