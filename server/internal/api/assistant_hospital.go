package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var thaiPrefixes = []string{
	"ว่าที่ร้อยตรีหญิง", "ว่าที่ร้อยตรี", "ว่าที่ ร.ต.หญิง", "ว่าที่ ร.ต.",
	"นางสาว", "น.ส.", "น.พ.", "นพ.", "พ.ญ.", "พญ.", "ทพญ.", "ทพ.", "ภก.", "ภญ.",
	"นาย", "นาง",
}

func bareThaiName(name string) string {
	s := strings.TrimSpace(name)
	// Strip leading number prefix like "35. " from Refer schedule entries
	if idx := strings.Index(s, ". "); idx > 0 && idx <= 4 {
		if _, err := strconv.Atoi(strings.TrimSpace(s[:idx])); err == nil {
			s = strings.TrimSpace(s[idx+2:])
		}
	}
	for _, p := range thaiPrefixes {
		if strings.HasPrefix(s, p) {
			s = strings.TrimSpace(strings.TrimPrefix(s, p))
			break
		}
	}
	return strings.Join(strings.Fields(s), " ")
}

type referScheduleResp struct {
	Success  bool `json:"success"`
	Calendar []struct {
		Day    int `json:"day"`
		Shifts struct {
			Morning   []string `json:"morning"`
			Afternoon []string `json:"afternoon"`
			Night     []string `json:"night"`
		} `json:"shifts"`
	} `json:"calendar"`
	Staff []string `json:"staff"`
}

func fetchReferSchedule(ctx context.Context, year, month int) (*referScheduleResp, error) {
	base := strings.TrimRight(os.Getenv("SCP_REFER_BASE_URL"), "/")
	if base == "" {
		base = "https://refer.kpsnana.com"
	}
	u := fmt.Sprintf("%s/api/get_schedule.php?year=%d&month=%d", base, year, month)
	req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "SCPTalk-Assistant/1.0")
	token := os.Getenv("SCP_ASSISTANT_BRIDGE_REFER")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-SCP-Bridge", token) // some PHP hosts drop Authorization
	}
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("refer status %d", resp.StatusCode)
	}
	var out referScheduleResp
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256<<10)).Decode(&out); err != nil {
		return nil, err
	}
	return &out, nil
}

var thaiMonthNames = []string{
	"", "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
	"กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม",
}

var dayNumRe = regexp.MustCompile(`วันที่\s*(\d{1,2})`)

// answerAssistantRefer answers questions about Refer shifts directly from https://refer.kpsnana.com/api/get_schedule.php.
// hospitalBridge names the hospital system a question is handed to instead of
// the AI (as runAssistant does), or "" for a question the AI answers.
func hospitalBridge(q string) string {
	switch {
	case isReferQuestion(q):
		return "เวรรีเฟอร์"
	case isBillingQuestion(q):
		return "ค่าไฟห้องพัก"
	case isOffRequest(q):
		return "คำขอวัน off/แลกเวร"
	}
	if _, _, ok := rosterQuestion(q); ok {
		return "เวรของฉัน"
	}
	return ""
}

func isOffRequest(q string) bool {
	return strings.Contains(q, "ขอวัน off") || strings.Contains(q, "ขอวันoff") || strings.Contains(q, "ขอแลกเวร")
}

func isReferQuestion(q string) bool {
	lower := strings.ToLower(q)
	return strings.Contains(lower, "เวรรีเฟอร์") ||
		strings.Contains(lower, "เวร refer") ||
		strings.Contains(lower, "เวรrefer") ||
		strings.Contains(lower, "ตารางรีเฟอร์") ||
		strings.Contains(lower, "ตาราง refer") ||
		strings.Contains(lower, "คิวรีเฟอร์") ||
		strings.Contains(lower, "คิว refer") ||
		strings.HasPrefix(lower, "/refer") ||
		strings.HasPrefix(lower, "/เวรรีเฟอร์")
}

func (s *Server) answerAssistantRefer(ctx context.Context, job assistantJob, a *assistantRow, question string) bool {
	lower := strings.ToLower(question)
	if !isReferQuestion(question) {
		return false
	}

	bkk := time.FixedZone("Asia/Bangkok", 7*3600)
	target := time.Now().In(bkk)
	specificDay := true

	if strings.Contains(lower, "พรุ่งนี้") {
		target = target.AddDate(0, 0, 1)
	} else if strings.Contains(lower, "มะรืน") {
		target = target.AddDate(0, 0, 2)
	} else if strings.Contains(lower, "เมื่อวาน") {
		target = target.AddDate(0, 0, -1)
	} else if m := regexp.MustCompile(`(\d{4})-(\d{2})-(\d{2})`).FindStringSubmatch(question); len(m) == 4 {
		if t, err := time.ParseInLocation("2006-01-02", m[0], bkk); err == nil {
			target = t
		}
	} else if m := dayNumRe.FindStringSubmatch(question); len(m) == 2 {
		if d, err := strconv.Atoi(m[1]); err == nil && d >= 1 && d <= 31 {
			target = time.Date(target.Year(), target.Month(), d, 0, 0, 0, 0, bkk)
		}
	} else if strings.Contains(lower, "เดือนนี้") || strings.Contains(lower, "ของฉัน") {
		specificDay = false
	}

	sched, err := fetchReferSchedule(ctx, target.Year(), int(target.Month()))
	if err != nil || sched == nil || !sched.Success {
		s.postAssistant(ctx, job, "ขณะนี้ติดต่อระบบจองคิว Refer (https://refer.kpsnana.com) ไม่ได้ชั่วคราวค่ะ กรุณาลองใหม่อีกครั้ง หรือเปิดดูที่ https://refer.kpsnana.com/ ค่ะ", a)
		return true
	}

	monthLabel := fmt.Sprintf("%s %d", thaiMonthNames[int(target.Month())], target.Year()+543)

	// Check if user is asking for their own shifts
	if strings.Contains(lower, "ของฉัน") || (!specificDay && job.Place == "direct" && !strings.Contains(lower, "ทั้งหมด")) {
		var myName string
		_ = s.DB.QueryRow(ctx, `SELECT display_name FROM users WHERE id=?`, job.AskerID).Scan(&myName)
		bareMe := bareThaiName(myName)
		if bareMe != "" {
			var lines []string
			for _, d := range sched.Calendar {
				var slots []string
				for _, n := range d.Shifts.Morning {
					if bareThaiName(n) == bareMe {
						slots = append(slots, "เช้า (08:30–16:30)")
					}
				}
				for _, n := range d.Shifts.Afternoon {
					if bareThaiName(n) == bareMe {
						slots = append(slots, "บ่าย (16:30–00:30)")
					}
				}
				for _, n := range d.Shifts.Night {
					if bareThaiName(n) == bareMe {
						slots = append(slots, "ดึก (00:30–08:30)")
					}
				}
				if len(slots) > 0 {
					lines = append(lines, fmt.Sprintf("• วันที่ %d %s: เวร%s", d.Day, monthLabel, strings.Join(slots, ", ")))
				}
			}
			var sb strings.Builder
			sb.WriteString(fmt.Sprintf("📋 ตารางเวร Refer ของคุณ (%s) ประจำเดือน%s\n", myName, monthLabel))
			if len(lines) == 0 {
				sb.WriteString("ไม่พบรายการจองเวร Refer ของคุณในเดือนนี้ค่ะ\n")
			} else {
				sb.WriteString(strings.Join(lines, "\n") + "\n")
			}
			sb.WriteString("\n🔗 เปิดระบบจองคิว Refer: https://refer.kpsnana.com/")
			s.postAssistant(ctx, job, sb.String(), a)
			return true
		}
	}

	day := target.Day()
	var found *struct {
		Morning   []string
		Afternoon []string
		Night     []string
	}
	for _, c := range sched.Calendar {
		if c.Day == day {
			found = &struct {
				Morning   []string
				Afternoon []string
				Night     []string
			}{c.Shifts.Morning, c.Shifts.Afternoon, c.Shifts.Night}
			break
		}
	}

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("🚑 ตารางเวร Refer วันที่ %d %s\n\n", day, monthLabel))
	if found == nil {
		sb.WriteString("ไม่พบข้อมูลตารางเวรของวันนี้ค่ะ\n")
	} else {
		fmtSlot := func(list []string) string {
			if len(list) == 0 {
				return "— (ยังไม่มีผู้จอง)"
			}
			return strings.Join(list, ", ")
		}
		sb.WriteString("🌅 เวรเช้า (08:30–16:30):\n" + fmtSlot(found.Morning) + "\n\n")
		sb.WriteString("🌤️ เวรบ่าย (16:30–00:30):\n" + fmtSlot(found.Afternoon) + "\n\n")
		sb.WriteString("🌙 เวรดึก (00:30–08:30):\n" + fmtSlot(found.Night) + "\n")
	}
	sb.WriteString("\n🔗 จอง/ดูตารางเต็ม: https://refer.kpsnana.com/")
	s.postAssistant(ctx, job, sb.String(), a)
	return true
}

type billingApiResp struct {
	OK       bool `json:"ok"`
	Found    bool `json:"found"`
	Resident struct {
		EmpCode      string  `json:"empCode"`
		FullName     string  `json:"fullName"`
		PositionName string  `json:"positionName"`
		FreeUnits    float64 `json:"freeUnits"`
		UnitRate     float64 `json:"unitRate"`
		BuildingName string  `json:"buildingName"`
		RoomNo       string  `json:"roomNo"`
	} `json:"resident"`
	Charges []struct {
		Month        string  `json:"month"`
		BuildingName string  `json:"buildingName"`
		RoomNo       string  `json:"roomNo"`
		PrevMeter    float64 `json:"prevMeter"`
		CurrMeter    float64 `json:"currMeter"`
		UnitsUsed    float64 `json:"unitsUsed"`
		Occupants    int     `json:"occupants"`
		PooledFree   float64 `json:"pooledFree"`
		ExcessUnits  float64 `json:"excessUnits"`
		FreeUnits    float64 `json:"freeUnits"`
		ExcessShare  float64 `json:"excessShare"`
		UnitRate     float64 `json:"unitRate"`
		Amount       float64 `json:"amount"`
	} `json:"charges"`
	// Summary fields
	Month     string  `json:"month"`
	Rooms     int     `json:"rooms"`
	Residents int     `json:"residents"`
	Recorded  int     `json:"recorded"`
	Units     float64 `json:"units"`
	Amount    float64 `json:"amount"`
}

// answerAssistantBilling answers room electricity bill questions from SCP Billing Center (billing.kpsnana.com/room/index.php).
func isBillingQuestion(q string) bool {
	lower := strings.ToLower(q)
	return strings.HasPrefix(lower, "/ค่าไฟ") ||
		strings.Contains(lower, "ค่าไฟห้องพัก") ||
		strings.Contains(lower, "ค่าไฟบ้านพัก") ||
		strings.Contains(lower, "ค่าไฟของฉัน") ||
		strings.Contains(lower, "ยอดหักค่าไฟ") ||
		strings.Contains(lower, "มิเตอร์ไฟห้องพัก") ||
		(strings.Contains(lower, "ค่าไฟ") && (strings.Contains(lower, "เดือนนี้") || strings.Contains(lower, "ห้อง")))
}

func (s *Server) answerAssistantBilling(ctx context.Context, job assistantJob, a *assistantRow, question string) bool {
	lower := strings.ToLower(question)
	if !isBillingQuestion(question) {
		return false
	}
	if job.Place != "direct" {
		s.postAssistant(ctx, job, "ข้อมูลค่าไฟห้องพักและยอดหักเงินเป็นข้อมูลส่วนบุคคลค่ะ กรุณาถามในห้องแชตส่วนตัวกับน้องชมพู หรือเปิดดูที่ https://billing.kpsnana.com/room/index.php ค่ะ", a)
		return true
	}

	var displayName, phone, backofficeID string
	_ = s.DB.QueryRow(ctx, `SELECT u.display_name, COALESCE(u.phone,''), COALESCE(m.backoffice_id,'')
		FROM users u LEFT JOIN org_members m ON m.user_id=u.id AND m.org_id=? WHERE u.id=?`, job.OrgID, job.AskerID).
		Scan(&displayName, &phone, &backofficeID)

	billingURL := strings.TrimRight(os.Getenv("SCP_BILLING_BRIDGE_URL"), "/")
	if billingURL == "" {
		billingURL = "http://127.0.0.1:8843/api_scp.php"
	}
	token := os.Getenv("SCP_ASSISTANT_BRIDGE_BILLING")
	if token == "" {
		// Not set up on this server: leave the question to the assistant.
		return false
	}

	payload := map[string]string{
		"operation": "resident_bill",
		"name":      displayName,
		"phone":     phone,
		"empCode":   backofficeID,
	}
	role, _ := orgRole(ctx, s.DB, job.OrgID, job.AskerID)
	if (strings.Contains(lower, "สรุป") || strings.Contains(lower, "ภาพรวม")) && roleRank[role] >= roleRank["admin"] {
		payload["operation"] = "summary"
	}

	raw, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(ctx, "POST", billingURL, bytes.NewReader(raw))
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-SCP-Token", token)

	client := &http.Client{Timeout: 8 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		s.postAssistant(ctx, job, "ขณะนี้ติดต่อระบบค่าไฟห้องพัก (https://billing.kpsnana.com/room/index.php) ไม่ได้ชั่วคราวค่ะ กรุณาลองใหม่อีกครั้งนะคะ", a)
		return true
	}
	defer resp.Body.Close()
	var out billingApiResp
	if resp.StatusCode != 200 || json.NewDecoder(io.LimitReader(resp.Body, 128<<10)).Decode(&out) != nil || !out.OK {
		s.postAssistant(ctx, job, "ไม่สามารถอ่านข้อมูลจากระบบค่าไฟห้องพักได้ในขณะนี้ค่ะ กรุณาเปิดตรวจโดยตรงที่ https://billing.kpsnana.com/room/index.php ค่ะ", a)
		return true
	}

	if payload["operation"] == "summary" {
		msg := fmt.Sprintf("⚡ สรุปค่าไฟห้องพัก ประจำเดือน %s\n• ห้องพักที่ใช้งาน: %d ห้อง (จดมิเตอร์แล้ว %d ห้อง)\n• ผู้พักอาศัย: %d คน\n• หน่วยไฟรวม: %.2f หน่วย\n• ยอดหักเงินรวม: %.2f บาท\n\n🔗 จัดการระบบห้องพัก: https://billing.kpsnana.com/housing.php",
			out.Month, out.Rooms, out.Recorded, out.Residents, out.Units, out.Amount)
		s.postAssistant(ctx, job, msg, a)
		return true
	}

	if !out.Found {
		msg := fmt.Sprintf("ไม่พบชื่อของคุณ (%s) ในทะเบียนผู้พักอาศัยของระบบค่าไฟห้องพักค่ะ\nหากคุณพักอยู่ในบ้านพักโรงพยาบาล สามารถเข้าตรวจสอบด้วยรหัสพนักงานและ PIN ได้ที่:\n🔗 https://billing.kpsnana.com/room/index.php", displayName)
		s.postAssistant(ctx, job, msg, a)
		return true
	}

	r := out.Resident
	var sb strings.Builder
	roomLabel := "ยังไม่ระบุห้องพัก"
	if r.BuildingName != "" || r.RoomNo != "" {
		roomLabel = strings.TrimSpace(r.BuildingName + " · ห้อง " + r.RoomNo)
	}
	sb.WriteString(fmt.Sprintf("🏠 ข้อมูลค่าไฟห้องพักของคุณ (%s)\n• รหัสพนักงาน: %s\n• ห้องพัก: %s\n• ตำแหน่ง/สิทธิ์: %s (ใช้ฟรี %.0f หน่วย/เดือน · ส่วนเกิน %.2f บาท/หน่วย)\n",
		r.FullName, r.EmpCode, roomLabel, r.PositionName, r.FreeUnits, r.UnitRate))

	if len(out.Charges) == 0 {
		sb.WriteString("\nยังไม่มีรายการจดมิเตอร์/หักค่าไฟในระบบค่ะ\n")
	} else {
		c := out.Charges[0]
		sb.WriteString(fmt.Sprintf("\n⚡ รอบบิลล่าสุด (%s):\n• เลขมิเตอร์: %.2f → %.2f (ใช้ไป %.2f หน่วย)\n• สิทธิ์ฟรีรวมของห้อง (%d คน): %.2f หน่วย\n• หน่วยเกินสิทธิ์ของส่วนคุณ: %.2f หน่วย\n• 💰 ยอดหักเงินเดือนนี้: %.2f บาท\n",
			c.Month, c.PrevMeter, c.CurrMeter, c.UnitsUsed, c.Occupants, c.PooledFree, c.ExcessShare, c.Amount))
	}
	sb.WriteString("\n🔗 ดูรายละเอียดและรูปถ่ายมิเตอร์: https://billing.kpsnana.com/room/index.php")
	s.postAssistant(ctx, job, sb.String(), a)
	return true
}
