package api

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"scptalk/server/internal/ai"
	"scptalk/server/internal/auth"
	"scptalk/server/internal/db"
)

// น้องชมพู: the hospital's AI assistant and knowledge centre (docs/18-nong-chompoo-design.md).
// This file: turning it on, settings, members' rooms and modes, providers, statistics.

const assistantDefaultName = "น้องชมพู"

type assistantDTO struct {
	Enabled        bool   `json:"enabled"`
	Name           string `json:"name"`
	UserID         string `json:"userId,omitempty"`
	DefaultMode    string `json:"defaultMode"`
	DualAccess     string `json:"dualAccess"`
	GroupMention   bool   `json:"groupMention"`
	ConversationID string `json:"conversationId,omitempty"` // the asker's private room, once opened
	Mode           string `json:"mode"`                     // the asker's mode
	CanDual        bool   `json:"canDual"`
	Admin          bool   `json:"admin"`
}

type assistantRow struct {
	OrgID, UserID, Name, DefaultMode, DualAccess string
	Enabled, GroupMention                        bool
}

func (s *Server) loadAssistant(ctx context.Context, q db.Querier, orgID string) (*assistantRow, error) {
	var a assistantRow
	err := q.QueryRow(ctx, `SELECT org_id,user_id,name,enabled,default_mode,dual_access,group_mention FROM ai_assistants WHERE org_id=?`, orgID).
		Scan(&a.OrgID, &a.UserID, &a.Name, &a.Enabled, &a.DefaultMode, &a.DualAccess, &a.GroupMention)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return &a, err
}

func canDual(a *assistantRow, role string) bool {
	switch a.DualAccess {
	case "all":
		return true
	case "admins":
		return roleRank[role] >= roleRank["admin"]
	}
	return false
}

// getAssistant: GET /api/v1/assistant?orgId=: what a member needs to show น้องชมพู.
func (s *Server) getAssistant(w http.ResponseWriter, r *http.Request) error {
	orgID := r.URL.Query().Get("orgId")
	role, err := s.requireOrg(r, orgID, "member")
	if err != nil {
		return err
	}
	ctx, me := r.Context(), userID(r)
	a, err := s.loadAssistant(ctx, s.DB, orgID)
	if err != nil {
		return err
	}
	out := assistantDTO{Name: assistantDefaultName, DefaultMode: ai.ModeAuto, DualAccess: "admins", GroupMention: true, Admin: roleRank[role] >= roleRank["admin"]}
	if a != nil {
		out.Enabled, out.Name, out.UserID, out.DefaultMode, out.DualAccess, out.GroupMention = a.Enabled, a.Name, a.UserID, a.DefaultMode, a.DualAccess, a.GroupMention
		out.CanDual = canDual(a, role)
		out.Enabled = a.Enabled && s.assistantAllowed(ctx, s.DB, orgID, me, role)
		var conv, mode string
		if s.DB.QueryRow(ctx, `SELECT conversation_id,mode FROM ai_rooms WHERE org_id=? AND user_id=?`, orgID, me).Scan(&conv, &mode) == nil {
			out.ConversationID, out.Mode = conv, mode
		}
	}
	if out.Mode == "" {
		out.Mode = out.DefaultMode
	}
	writeJSON(w, 200, out)
	return nil
}

func localAIURL() string {
	return strings.TrimRight(envOr("SCP_AI_LOCAL_URL", "http://127.0.0.1:11434/v1"), "/")
}
// routerURL: the น้องชมพู router service (docker compose in scp-talk-ai).
func routerURL() string {
	return strings.TrimRight(envOr("SCP_AI_ROUTER_URL", "http://127.0.0.1:8010"), "/")
}

// Names and notes of the two router rows; migration 0044 uses the same text.
func routerName(route string) string {
	if route == ai.RouteLocal {
		return "น้องชมพู Router · ในเครื่อง (Typhoon)"
	}
	return "น้องชมพู Router · KKU Cloud + ค้นหาเว็บ"
}
func routerNote(route string) string {
	if route == ai.RouteLocal {
		return "สมองหลักในเครื่อง: Typhoon ใน router จำบทสนทนาต่อเนื่อง ข้อมูลภายในไม่ออกไปภายนอก"
	}
	return "สมองหลัก: KKU Cloud หลายโมเดลสลับอัตโนมัติ + ค้นหาเว็บ (SearXNG) จำบทสนทนาต่อเนื่อง รับเฉพาะข้อมูลเผยแพร่ (Public)"
}

func localAIModel() string {
	return envOr("SCP_AI_LOCAL_MODEL", "hf.co/typhoon-ai/typhoon2.5-qwen3-4b-gguf:latest")
}
func envOr(k, def string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return def
}

// enableAssistant: POST /api/v1/assistant/enable {orgId}: create น้องชมพู (its
// account and the default providers) the first time, and switch it on.
func (s *Server) enableAssistant(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID string `json:"orgId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, in.OrgID, "admin"); err != nil {
		return err
	}
	ctx := r.Context()
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		a, err := s.loadAssistant(ctx, tx, in.OrgID)
		if err != nil {
			return err
		}
		if a != nil {
			_, err := tx.Exec(ctx, `UPDATE ai_assistants SET enabled=TRUE, updated_at=? WHERE org_id=?`, now(), in.OrgID)
			return err
		}
		// An account that cannot sign in: disabled, an unusable password, a reserved address.
		uid := newID()
		secret := make([]byte, 32)
		_, _ = rand.Read(secret)
		if _, err := tx.Exec(ctx, `INSERT INTO users (id,email,password_hash,display_name,title,disabled,created_at,updated_at) VALUES (?,?,?,?,?,TRUE,?,?)`,
			uid, uid+"@assistant.invalid", auth.HashToken(hex.EncodeToString(secret)), assistantDefaultName, "ผู้ช่วย AI ของโรงพยาบาล", now(), now()); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO ai_assistants (org_id,user_id,name,enabled,created_at,updated_at) VALUES (?,?,?,TRUE,?,?)`, in.OrgID, uid, assistantDefaultName, now(), now()); err != nil {
			return err
		}
		kkuKey := os.Getenv("SCP_AI_KEY_KKU") != ""
		copilotKey := os.Getenv("SCP_AI_KEY_COPILOT") != ""
		defaults := []struct {
			kind, name, base, model, keyEnv, level, roles, note string
			priority                                            int
			limit                                               int64
			enabled                                             bool
		}{
			{ai.KindRouter, routerName(ai.RouteExternal), routerURL(), ai.RouteExternal, "", "public", "general,analysis,it", routerNote(ai.RouteExternal), 0, 0, true},
			{ai.KindRouter, routerName(ai.RouteLocal), routerURL(), ai.RouteLocal, "", "internal", "general,it,analysis,medical", routerNote(ai.RouteLocal), 1, 0, true},
			{ai.KindOllama, "Typhoon 2.5 (ในเครื่องโรงพยาบาล)", localAIURL(), localAIModel(), "", "internal", "general,it,analysis,medical", "ประมวลผลในเซิร์ฟเวอร์ของโรงพยาบาล ข้อมูลภายในไม่ออกไปภายนอก (สำรองเมื่อ router ไม่ตอบ)", 2, 0, true},
			{ai.KindOpenAI, "KKU IntelSphere · gemma4-e4b", "https://gen.ai.kku.ac.th/api/v1", "gemma4-e4b", "SCP_AI_KEY_KKU", "public", "general,analysis,it", "บริการของมหาวิทยาลัยขอนแก่น ค่าเริ่มต้นรับเฉพาะข้อมูลเผยแพร่ (Public)", 5, 1000000, kkuKey},
			{ai.KindOpenAI, "KKU IntelSphere · gemini-3.8-flash", "https://gen.ai.kku.ac.th/api/v1", "gemini-3.8-flash", "SCP_AI_KEY_KKU", "public", "analysis", "ส่งต่อไปบริการภายนอกมหาวิทยาลัย (Google) ใช้กับข้อมูลเผยแพร่เท่านั้น", 6, 350000, kkuKey},
			{ai.KindOpenAI, "KKU IntelSphere · medgemma1.5-4b", "https://gen.ai.kku.ac.th/api/v1", "medgemma1.5-4b", "SCP_AI_KEY_KKU", "public", "medical", "โมเดลด้านการแพทย์ ปิดไว้จนกว่าทีมแพทย์/เภสัชกรรับรองการใช้งาน", 7, 0, false},
			{ai.KindCopilot, "Microsoft / GitHub Copilot SDK", ai.DefaultCopilotBaseURL, ai.DefaultCopilotModel, "SCP_AI_KEY_COPILOT", "public", "general,it,analysis", "เชื่อมต่อผ่าน Microsoft Copilot SDK / GitHub Models (ตั้งค่า SCP_AI_KEY_COPILOT ใน scptalk.env หรือใช้ copilot-sdk runtime)", 9, 500000, copilotKey},
		}
		for _, d := range defaults {
			if _, err := tx.Exec(ctx, `INSERT INTO ai_providers (id,org_id,kind,name,base_url,model,key_env,max_level,roles,priority,daily_token_limit,enabled,note,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
				newID(), in.OrgID, d.kind, d.name, d.base, d.model, d.keyEnv, d.level, d.roles, d.priority, d.limit, d.enabled, d.note, now(), now()); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, in.OrgID, "assistant.enable", in.OrgID, "")
	if a, err := s.loadAssistant(ctx, s.DB, in.OrgID); err == nil && a != nil {
		if err := s.ensureAssistantAvatar(ctx, a.UserID); err != nil {
			s.Log.Error("assistant avatar", "err", err) // the assistant works without a picture
		}
	}
	return s.getAssistantFor(w, r, in.OrgID)
}

func (s *Server) getAssistantFor(w http.ResponseWriter, r *http.Request, orgID string) error {
	q := r.URL.Query()
	q.Set("orgId", orgID)
	r.URL.RawQuery = q.Encode()
	return s.getAssistant(w, r)
}

var validModes = map[string]bool{ai.ModeAuto: true, ai.ModeExternal: true, ai.ModeSearch: true, ai.ModeLocalOnly: true, ai.ModeDual: true}

// updateAssistant: PUT /api/v1/assistant/settings (admins).
func (s *Server) updateAssistant(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID        string  `json:"orgId"`
		Enabled      *bool   `json:"enabled"`
		Name         *string `json:"name"`
		DefaultMode  *string `json:"defaultMode"`
		DualAccess   *string `json:"dualAccess"`
		GroupMention *bool   `json:"groupMention"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, in.OrgID, "admin"); err != nil {
		return err
	}
	ctx := r.Context()
	a, err := s.loadAssistant(ctx, s.DB, in.OrgID)
	if err != nil {
		return err
	}
	if a == nil {
		return errf(409, "assistant_off", "เปิดใช้น้องชมพูก่อน")
	}
	if in.DefaultMode != nil && (*in.DefaultMode != ai.ModeAuto && *in.DefaultMode != ai.ModeLocalOnly) {
		return badRequest("โหมดเริ่มต้นต้องเป็นอัตโนมัติหรือเฉพาะในเครื่อง")
	}
	if in.DualAccess != nil && *in.DualAccess != "off" && *in.DualAccess != "admins" && *in.DualAccess != "all" {
		return badRequest("สิทธิ์ Dual AI ไม่ถูกต้อง")
	}
	if in.Name != nil && (clip(strings.TrimSpace(*in.Name), 40) == "") {
		return badRequest("ตั้งชื่อผู้ช่วย")
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		set := func(col string, v any) error {
			_, err := tx.Exec(ctx, `UPDATE ai_assistants SET `+col+`=?, updated_at=? WHERE org_id=?`, v, now(), in.OrgID)
			return err
		}
		if in.Enabled != nil {
			if err := set("enabled", *in.Enabled); err != nil {
				return err
			}
		}
		if in.Name != nil {
			name := clip(strings.TrimSpace(*in.Name), 40)
			if err := set("name", name); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE users SET display_name=?, updated_at=? WHERE id=?`, name, now(), a.UserID); err != nil {
				return err
			}
		}
		if in.DefaultMode != nil {
			if err := set("default_mode", *in.DefaultMode); err != nil {
				return err
			}
		}
		if in.DualAccess != nil {
			if err := set("dual_access", *in.DualAccess); err != nil {
				return err
			}
		}
		if in.GroupMention != nil {
			if err := set("group_mention", *in.GroupMention); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, in.OrgID, "assistant.settings", in.OrgID, "")
	return s.getAssistantFor(w, r, in.OrgID)
}

const assistantWelcome = "สวัสดีค่ะ น้องชมพูเป็นผู้ช่วย AI และศูนย์รวมความรู้ของโรงพยาบาลสีชมพูค่ะ\n\n" +
	"ถามได้เลย เช่น\n• เครื่องพิมพ์ใช้ไม่ได้ / Wi-Fi / HOSxP เข้าไม่ได้\n• ลาพักผ่อนต้องยื่นล่วงหน้ากี่วัน\n• ขอแบบฟอร์มขออนุมัติไปราชการ\n• เดือนนี้มีกิจกรรมอะไรบ้าง\n• ช่วยร่างหนังสือ หรือสรุปข้อความ\n\n" +
	"น้องชมพูตอบจากคลังความรู้ของโรงพยาบาลตามสิทธิ์ของคุณ และบอกแหล่งข้อมูลทุกครั้ง ถ้าไม่พบจะบอกตรง ๆ ไม่เดาระเบียบ\n" +
	"ยังไม่รับข้อมูลผู้ป่วยรายบุคคล (ชื่อ เลขบัตร HN) นะคะ ในแชตกลุ่มเรียก @น้องชมพู ได้ค่ะ"

// openAssistant: POST /api/v1/assistant/open {orgId}: the member's private room.
func (s *Server) openAssistant(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID string `json:"orgId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	role, err := s.requireOrg(r, in.OrgID, "member")
	if err != nil {
		return err
	}
	if !s.assistantAllowed(r.Context(), s.DB, in.OrgID, userID(r), role) {
		return errf(403, "assistant_pilot", "น้องชมพูอยู่ระหว่างทดลอง กรุณาติดต่อผู้ดูแลเพื่อเข้าร่วม")
	}
	ctx, me := r.Context(), userID(r)
	var cid string
	var welcome *messageDTO
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		a, err := s.loadAssistant(ctx, tx, in.OrgID)
		if err != nil {
			return err
		}
		if a == nil || !a.Enabled {
			return errf(409, "assistant_off", "น้องชมพูยังไม่เปิดให้บริการ")
		}
		// Serialise the first open for this member.
		if _, err := tx.Exec(ctx, `UPDATE ai_assistants SET updated_at=updated_at WHERE org_id=?`, in.OrgID); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT conversation_id FROM ai_rooms WHERE org_id=? AND user_id=?`, in.OrgID, me).Scan(&cid); err == nil {
			_, err := tx.Exec(ctx, `UPDATE conversation_members SET left_at=NULL WHERE conversation_id=? AND user_id=?`, cid, me)
			return err
		} else if err != sql.ErrNoRows {
			return err
		}
		cid = newID()
		if _, err := tx.Exec(ctx, `INSERT INTO conversations (id,type,org_id,name,direct_key,created_by,created_at,updated_at) VALUES (?,'direct',?,?,?,?,?,?)`,
			cid, in.OrgID, a.Name, "assistant:"+in.OrgID+":"+me, me, now(), now()); err != nil {
			return err
		}
		for _, member := range []string{me, a.UserID} {
			if _, err := tx.Exec(ctx, `INSERT INTO conversation_members (conversation_id,user_id,role,joined_at) VALUES (?,?,'member',?)`, cid, member, now()); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `INSERT INTO ai_rooms (org_id,user_id,conversation_id) VALUES (?,?,?)`, in.OrgID, me, cid); err != nil {
			return err
		}
		botID := a.UserID
		welcome, err = s.insertMessage(ctx, tx, cid, &botID, nil, "text", assistantWelcome, nil, nil)
		return err
	})
	if err != nil {
		return err
	}
	s.Pub.To(ctx, []string{me}, "conversation.updated", map[string]string{"conversationId": cid})
	if welcome != nil {
		s.Pub.To(ctx, []string{me}, "message.new", welcome)
	}
	writeJSON(w, 200, map[string]string{"conversationId": cid})
	return nil
}

// setAssistantMode: PUT /api/v1/assistant/mode {orgId, mode}.
func (s *Server) setAssistantMode(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID string `json:"orgId"`
		Mode  string `json:"mode"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	role, err := s.requireOrg(r, in.OrgID, "member")
	if err != nil {
		return err
	}
	if !s.assistantAllowed(r.Context(), s.DB, in.OrgID, userID(r), role) {
		return errf(403, "assistant_pilot", "บัญชีนี้ยังไม่ได้รับสิทธิ์ทดลอง")
	}
	ctx := r.Context()
	a, err := s.loadAssistant(ctx, s.DB, in.OrgID)
	if err != nil {
		return err
	}
	if a == nil || !validModes[in.Mode] {
		return badRequest("โหมดไม่ถูกต้อง")
	}
	if in.Mode == ai.ModeDual && !canDual(a, role) {
		return errf(403, "forbidden", "ยังไม่ได้รับสิทธิ์ใช้ Dual AI")
	}
	res, err := s.DB.Exec(ctx, `UPDATE ai_rooms SET mode=? WHERE org_id=? AND user_id=?`, in.Mode, in.OrgID, userID(r))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errf(409, "no_room", "เปิดห้องคุยกับน้องชมพูก่อน")
	}
	return s.getAssistantFor(w, r, in.OrgID)
}

// ---------- providers ----------

type providerDTO struct {
	ID              string `json:"id"`
	Kind            string `json:"kind"`
	Name            string `json:"name"`
	BaseURL         string `json:"baseUrl"`
	Model           string `json:"model"`
	KeyEnv          string `json:"keyEnv"`
	KeySet          bool   `json:"keySet"`
	MaxLevel        string `json:"maxLevel"`
	Roles           string `json:"roles"`
	Priority        int    `json:"priority"`
	DailyTokenLimit int64  `json:"dailyTokenLimit"`
	UsedToday       int64  `json:"usedToday"`
	Enabled         bool   `json:"enabled"`
	Local           bool   `json:"local"`
	Note            string `json:"note"`
}

func startOfToday() int64 {
	t := time.Now().In(time.FixedZone("ICT", 7*3600))
	return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, t.Location()).UnixMilli()
}

func (s *Server) providerRows(ctx context.Context, orgID string) ([]providerDTO, error) {
	rows, err := s.DB.Query(ctx, `SELECT p.id,p.kind,p.name,p.base_url,p.model,p.key_env,p.max_level,p.roles,p.priority,p.daily_token_limit,p.enabled,p.note,
		COALESCE((SELECT SUM(u.prompt_tokens+u.completion_tokens) FROM ai_usage u WHERE u.provider_id=p.id AND u.created_at>=?),0)
		FROM ai_providers p WHERE p.org_id=? ORDER BY p.priority, p.name`, startOfToday(), orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []providerDTO{}
	for rows.Next() {
		var p providerDTO
		if err := rows.Scan(&p.ID, &p.Kind, &p.Name, &p.BaseURL, &p.Model, &p.KeyEnv, &p.MaxLevel, &p.Roles, &p.Priority, &p.DailyTokenLimit, &p.Enabled, &p.Note, &p.UsedToday); err != nil {
			return nil, err
		}
		p.KeySet = p.KeyEnv != "" && os.Getenv(p.KeyEnv) != ""
		p.Local = ai.ProviderConfig{Kind: p.Kind, BaseURL: p.BaseURL, Model: p.Model}.Local()
		out = append(out, p)
	}
	return out, rows.Err()
}

// configs turns provider rows into what the orchestrator uses (keys from the environment).
func providerConfigs(rows []providerDTO) []ai.ProviderConfig {
	out := make([]ai.ProviderConfig, 0, len(rows))
	for _, p := range rows {
		c := ai.ProviderConfig{ID: p.ID, Kind: p.Kind, Name: p.Name, BaseURL: p.BaseURL, Model: p.Model, MaxLevel: ai.ParseLevel(p.MaxLevel),
			Priority: p.Priority, Enabled: p.Enabled, Remaining: -1}
		if p.KeyEnv != "" {
			c.Key = os.Getenv(p.KeyEnv)
			if c.Key == "" && (p.Kind == ai.KindOpenAI || (p.Kind == ai.KindCopilot && p.BaseURL != "copilot-sdk" && !strings.HasPrefix(p.BaseURL, "cli://") && !c.Local())) {
				c.Enabled = false // no key on this server
			}
		}
		for _, role := range strings.Split(p.Roles, ",") {
			if role = strings.TrimSpace(role); role != "" {
				c.Roles = append(c.Roles, role)
			}
		}
		if p.DailyTokenLimit > 0 {
			c.Remaining = p.DailyTokenLimit - p.UsedToday
			if c.Remaining < 0 {
				c.Remaining = 0
			}
		}
		out = append(out, c)
	}
	return out
}

func (s *Server) listProviders(w http.ResponseWriter, r *http.Request) error {
	orgID := r.URL.Query().Get("orgId")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	rows, err := s.providerRows(r.Context(), orgID)
	if err != nil {
		return err
	}
	writeJSON(w, 200, rows)
	return nil
}

var (
	keyEnvRe   = regexp.MustCompile(`^SCP_AI_KEY_[A-Z0-9_]{1,40}$`) // never another server secret
	validKinds = map[string]bool{ai.KindOllama: true, ai.KindOpenAI: true, ai.KindCopilot: true, ai.KindRouter: true}
	validRoles = map[string]bool{"general": true, "it": true, "analysis": true, "medical": true, "judge": true}
)

type providerInput struct {
	OrgID           string `json:"orgId"`
	Kind            string `json:"kind"`
	Name            string `json:"name"`
	BaseURL         string `json:"baseUrl"`
	Model           string `json:"model"`
	KeyEnv          string `json:"keyEnv"`
	MaxLevel        string `json:"maxLevel"`
	Roles           string `json:"roles"`
	Priority        int    `json:"priority"`
	DailyTokenLimit int64  `json:"dailyTokenLimit"`
	Enabled         bool   `json:"enabled"`
	Note            string `json:"note"`
}

func (in *providerInput) check() error {
	if !validKinds[in.Kind] {
		return badRequest("ประเภทผู้ให้บริการไม่ถูกต้อง")
	}
	in.Name = clip(strings.TrimSpace(in.Name), 80)
	if in.Name == "" {
		return badRequest("ตั้งชื่อผู้ให้บริการ")
	}
	in.BaseURL = strings.TrimRight(strings.TrimSpace(in.BaseURL), "/")
	if in.Kind == ai.KindCopilot {
		if in.BaseURL == "" {
			in.BaseURL = ai.DefaultCopilotBaseURL
		}
		if strings.TrimSpace(in.Model) == "" {
			in.Model = ai.DefaultCopilotModel
		}
		if in.BaseURL != "copilot-sdk" && !strings.HasPrefix(in.BaseURL, "cli://") &&
			!(strings.HasPrefix(in.BaseURL, "https://") || strings.HasPrefix(in.BaseURL, "http://127.0.0.1") || strings.HasPrefix(in.BaseURL, "http://localhost")) {
			return badRequest("ที่อยู่ Copilot ต้องเป็น https://, http://127.0.0.1 หรือ copilot-sdk")
		}
		if in.KeyEnv == "" && strings.HasPrefix(in.BaseURL, "https://") {
			in.KeyEnv = "SCP_AI_KEY_COPILOT"
		}
		if in.Enabled {
			hasKey := in.KeyEnv != "" && os.Getenv(in.KeyEnv) != ""
			isLocalSDK := in.BaseURL == "copilot-sdk" || strings.HasPrefix(in.BaseURL, "cli://") || strings.HasPrefix(in.BaseURL, "http://127.0.0.1") || strings.HasPrefix(in.BaseURL, "http://localhost")
			if !hasKey && !(isLocalSDK && os.Getenv("SCP_AI_KEY_COPILOT") != "") {
				return badRequest("Copilot ยังเปิดไม่ได้: ต้องตั้งค่ากุญแจ SCP_AI_KEY_COPILOT ในเซิร์ฟเวอร์ก่อน")
			}
		}
	} else {
		if in.BaseURL == "" || !(strings.HasPrefix(in.BaseURL, "https://") || strings.HasPrefix(in.BaseURL, "http://127.0.0.1") || strings.HasPrefix(in.BaseURL, "http://localhost")) {
			return badRequest("ที่อยู่ต้องเป็น https:// หรือบริการในเครื่องนี้ (http://127.0.0.1)")
		}
		if strings.TrimSpace(in.Model) == "" {
			return badRequest("ระบุชื่อโมเดล")
		}
	}
	if in.Kind == ai.KindRouter {
		in.Model = strings.ToLower(strings.TrimSpace(in.Model))
		if in.Model != ai.RouteLocal && in.Model != ai.RouteExternal {
			return badRequest("โหมดของ router ต้องเป็น local (ในเครื่อง) หรือ external (KKU Cloud และค้นหาเว็บ)")
		}
		in.KeyEnv = "" // the router keeps its own KKU key
	}
	if in.KeyEnv != "" && !keyEnvRe.MatchString(in.KeyEnv) {
		return badRequest("ชื่อตัวแปรกุญแจต้องขึ้นต้นด้วย SCP_AI_KEY_ (กุญแจเก็บในไฟล์ตั้งค่าของเซิร์ฟเวอร์ ไม่เก็บในฐานข้อมูล)")
	}
	if in.MaxLevel != "public" && in.MaxLevel != "internal" && in.MaxLevel != "restricted" {
		return badRequest("ระดับข้อมูลไม่ถูกต้อง")
	}
	var roles []string
	for _, role := range strings.Split(in.Roles, ",") {
		if role = strings.TrimSpace(role); role != "" {
			if !validRoles[role] {
				return badRequest("บทบาทไม่ถูกต้อง: " + role)
			}
			roles = append(roles, role)
		}
	}
	if len(roles) == 0 {
		roles = []string{"general"}
	}
	in.Roles = strings.Join(roles, ",")
	if in.DailyTokenLimit < 0 {
		in.DailyTokenLimit = 0
	}
	in.Note = clip(strings.TrimSpace(in.Note), 300)
	return nil
}

func (s *Server) createProvider(w http.ResponseWriter, r *http.Request) error {
	var in providerInput
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, in.OrgID, "admin"); err != nil {
		return err
	}
	if err := in.check(); err != nil {
		return err
	}
	id := newID()
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO ai_providers (id,org_id,kind,name,base_url,model,key_env,max_level,roles,priority,daily_token_limit,enabled,note,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		id, in.OrgID, in.Kind, in.Name, in.BaseURL, strings.TrimSpace(in.Model), in.KeyEnv, in.MaxLevel, in.Roles, in.Priority, in.DailyTokenLimit, in.Enabled, in.Note, now(), now()); err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, in.OrgID, "assistant.provider_create", id, in.Name+" "+in.MaxLevel)
	return s.listProvidersFor(w, r, in.OrgID)
}

func (s *Server) providerOrg(r *http.Request) (string, error) {
	var org string
	if err := s.DB.QueryRow(r.Context(), `SELECT org_id FROM ai_providers WHERE id=?`, r.PathValue("pid")).Scan(&org); err != nil {
		if err == sql.ErrNoRows {
			return "", errNotFound
		}
		return "", err
	}
	if _, err := s.requireOrg(r, org, "admin"); err != nil {
		return "", err
	}
	return org, nil
}

func (s *Server) updateProvider(w http.ResponseWriter, r *http.Request) error {
	org, err := s.providerOrg(r)
	if err != nil {
		return err
	}
	var in providerInput
	if err := decode(r, &in); err != nil {
		return err
	}
	if err := in.check(); err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE ai_providers SET kind=?,name=?,base_url=?,model=?,key_env=?,max_level=?,roles=?,priority=?,daily_token_limit=?,enabled=?,note=?,updated_at=? WHERE id=?`,
		in.Kind, in.Name, in.BaseURL, strings.TrimSpace(in.Model), in.KeyEnv, in.MaxLevel, in.Roles, in.Priority, in.DailyTokenLimit, in.Enabled, in.Note, now(), r.PathValue("pid")); err != nil {
		return err
	}
	// Who may see which data is a policy change: keep it in the audit log.
	s.audit(r.Context(), s.DB, r, org, "assistant.provider_update", r.PathValue("pid"), in.Name+" max="+in.MaxLevel+" enabled="+boolText(in.Enabled))
	return s.listProvidersFor(w, r, org)
}

func (s *Server) deleteProvider(w http.ResponseWriter, r *http.Request) error {
	org, err := s.providerOrg(r)
	if err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `DELETE FROM ai_providers WHERE id=?`, r.PathValue("pid")); err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, org, "assistant.provider_delete", r.PathValue("pid"), "")
	return s.listProvidersFor(w, r, org)
}

func (s *Server) listProvidersFor(w http.ResponseWriter, r *http.Request, org string) error {
	rows, err := s.providerRows(r.Context(), org)
	if err != nil {
		return err
	}
	writeJSON(w, 200, rows)
	return nil
}

// testProvider: POST /api/v1/assistant/providers/{pid}/test: is the service up and the model there?
func (s *Server) testProvider(w http.ResponseWriter, r *http.Request) error {
	org, err := s.providerOrg(r)
	if err != nil {
		return err
	}
	rows, err := s.providerRows(r.Context(), org)
	if err != nil {
		return err
	}
	for _, c := range providerConfigs(rows) {
		if c.ID != r.PathValue("pid") {
			continue
		}
		start := time.Now()
		if err := ai.Check(r.Context(), c); err != nil {
			msg := err.Error()
			if err == ai.ErrNotLicensed {
				msg = "ยังไม่ได้ตั้งค่ากุญแจ SCP_AI_KEY_COPILOT ใน scptalk.env หรือยังไม่ได้เชื่อม Copilot SDK runtime"
			}
			writeJSON(w, 200, map[string]any{"ok": false, "message": clip(msg, 200)})
			return nil
		}
		writeJSON(w, 200, map[string]any{"ok": true, "message": "พร้อมใช้งาน", "ms": time.Since(start).Milliseconds()})
		return nil
	}
	return errNotFound
}

// ---------- statistics ----------

// assistantStats: GET /api/v1/assistant/stats?orgId=&days=30 (admins). Counts only.
func (s *Server) assistantStats(w http.ResponseWriter, r *http.Request) error {
	orgID := r.URL.Query().Get("orgId")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	days := 30
	if d := r.URL.Query().Get("days"); d == "7" {
		days = 7
	}
	since := startOfToday() - int64(days-1)*24*3600*1000
	ctx := r.Context()
	group := func(col string) (map[string]int, error) {
		rows, err := s.DB.Query(ctx, `SELECT `+col+`, COUNT(*) FROM ai_usage WHERE org_id=? AND created_at>=? GROUP BY `+col, orgID, since)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := map[string]int{}
		for rows.Next() {
			var k sql.NullString
			var n int
			if err := rows.Scan(&k, &n); err != nil {
				return nil, err
			}
			out[k.String] += n
		}
		return out, rows.Err()
	}
	out := map[string]any{"days": days}
	for key, col := range map[string]string{"byOutcome": "outcome", "byCategory": "category", "byLevel": "level", "byPlace": "place", "byMode": "mode", "byProvider": "provider_id"} {
		m, err := group(col)
		if err != nil {
			return err
		}
		out[key] = m
	}
	var total, users int
	var avg sql.NullFloat64
	if err := s.DB.QueryRow(ctx, `SELECT COUNT(*), COUNT(DISTINCT user_id), AVG(CASE WHEN outcome='answered' THEN latency_ms END) FROM ai_usage WHERE org_id=? AND created_at>=?`, orgID, since).Scan(&total, &users, &avg); err != nil {
		return err
	}
	out["total"], out["users"], out["avgLatencyMs"] = total, users, int(avg.Float64)
	var docs, chunks int
	if err := s.DB.QueryRow(ctx, `SELECT COUNT(*), COALESCE(SUM(chunk_count),0) FROM kb_documents WHERE org_id=? AND status='active' AND eval_only = FALSE`, orgID).Scan(&docs, &chunks); err != nil {
		return err
	}
	out["documents"], out["chunks"] = docs, chunks
	writeJSON(w, 200, out)
	return nil
}
