package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"scptalk/server/internal/auth"
	"scptalk/server/internal/db"
)

type botAction struct {
	Label   string `json:"label"`
	Type    string `json:"type"` // link or reply; no implicit booking/cancellation.
	URL     string `json:"url,omitempty"`
	Reply   string `json:"reply,omitempty"`
	Keyword string `json:"keyword,omitempty"`
}
type botDTO struct {
	ID          string      `json:"id"`
	AppID       string      `json:"appId"`
	UserID      string      `json:"userId"`
	Name        string      `json:"name"`
	Description string      `json:"description"`
	Welcome     string      `json:"welcome"`
	Actions     []botAction `json:"actions"`
	Enabled     bool        `json:"enabled"`
	AvatarID    *string     `json:"avatarFileId"`
	Origin      string      `json:"origin"`
}

const botCols = `b.id,b.app_id,b.user_id,b.name,b.description,b.welcome,b.actions,b.enabled,u.avatar_file_id,a.origin,a.revoked_at`
const botFrom = ` FROM chat_bots b JOIN users u ON u.id=b.user_id JOIN notify_apps a ON a.id=b.app_id `

func scanBot(row scanner) (*botDTO, error) {
	b := &botDTO{}
	var actions string
	var avatar sql.NullString
	var revoked sql.NullInt64
	if err := row.Scan(&b.ID, &b.AppID, &b.UserID, &b.Name, &b.Description, &b.Welcome, &actions, &b.Enabled, &avatar, &b.Origin, &revoked); err != nil {
		return nil, err
	}
	if err := json.Unmarshal([]byte(actions), &b.Actions); err != nil {
		return nil, err
	}
	if b.Actions == nil {
		b.Actions = []botAction{}
	}
	if avatar.Valid {
		b.AvatarID = &avatar.String
	}
	b.Enabled = b.Enabled && !revoked.Valid
	return b, nil
}
func (s *Server) conversationBot(ctx context.Context, q db.Querier, convID string) (*botDTO, error) {
	b, err := scanBot(q.QueryRow(ctx, `SELECT `+botCols+botFrom+` JOIN bot_rooms br ON br.bot_id=b.id WHERE br.conversation_id=?`, convID))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return b, err
}
func (s *Server) listBots(w http.ResponseWriter, r *http.Request) error {
	org := r.URL.Query().Get("orgId")
	role, err := s.requireOrg(r, org, "member")
	if err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT `+botCols+botFrom+` WHERE b.org_id=? ORDER BY b.created_at`, org)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []*botDTO{}
	for rows.Next() {
		b, err := scanBot(rows)
		if err != nil {
			return err
		}
		if b.Enabled || roleRank[role] >= roleRank["admin"] {
			out = append(out, b)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}
func validBotURL(value, origin string) bool {
	u, err := url.Parse(value)
	return err == nil && len(value) <= 2048 && u.Scheme == "https" && u.User == nil && u.Opaque == "" && "https://"+strings.ToLower(u.Host) == origin
}
func (s *Server) saveBot(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		AppID       string      `json:"appId"`
		Name        string      `json:"name"`
		Description string      `json:"description"`
		Welcome     string      `json:"welcome"`
		Actions     []botAction `json:"actions"`
		Enabled     bool        `json:"enabled"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	in.Name = strings.TrimSpace(in.Name)
	in.Welcome = strings.TrimSpace(in.Welcome)
	if in.Name == "" || utf8.RuneCountInString(in.Name) > 80 || in.Welcome == "" || utf8.RuneCountInString(in.Welcome) > 2000 || utf8.RuneCountInString(in.Description) > 200 {
		return badRequest("ใส่ชื่อบอตไม่เกิน 80 ตัวอักษร คำอธิบายไม่เกิน 200 และข้อความต้อนรับไม่เกิน 2000 ตัวอักษร")
	}
	var org, origin string
	if err := s.DB.QueryRow(r.Context(), `SELECT org_id,origin FROM notify_apps WHERE id=? AND revoked_at IS NULL`, in.AppID).Scan(&org, &origin); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, org, "admin"); err != nil {
		return err
	}
	if len(in.Actions) > 6 {
		return badRequest("ตั้งเมนูได้ไม่เกิน 6 ปุ่ม")
	}
	if in.Actions == nil {
		in.Actions = []botAction{}
	}
	seen := map[string]bool{}
	for i := range in.Actions {
		a := &in.Actions[i]
		a.Label = strings.TrimSpace(a.Label)
		a.Keyword = strings.TrimSpace(a.Keyword)
		if a.Label == "" || utf8.RuneCountInString(a.Label) > 40 || utf8.RuneCountInString(a.Keyword) > 40 {
			return badRequest("ชื่อปุ่มและคำสั่งต้องไม่เกิน 40 ตัวอักษร")
		}
		local := map[string]bool{}
		for _, key := range []string{a.Label, a.Keyword} {
			if key == "" {
				continue
			}
			k := strings.ToLower(key)
			if local[k] {
				continue
			}
			if seen[k] {
				return badRequest("ชื่อปุ่มหรือคำสั่งซ้ำกัน")
			}
			seen[k] = true
			local[k] = true
		}
		switch a.Type {
		case "link":
			if !validBotURL(a.URL, origin) {
				return badRequest("ลิงก์เมนูต้องอยู่ในโดเมนเว็บไซต์ที่เชื่อมกับบอต")
			}
			a.Reply = ""
		case "reply":
			a.Reply = strings.TrimSpace(a.Reply)
			if a.Reply == "" || utf8.RuneCountInString(a.Reply) > 4000 {
				return badRequest("ข้อความตอบกลับต้องมี 1–4000 ตัวอักษร")
			}
			a.URL = ""
		default:
			return badRequest("เมนูต้องเป็นเปิดเว็บไซต์หรือตอบข้อความ")
		}
	}
	var id, botUser string
	creating := r.Method == "POST"
	if creating {
		id, botUser = newID(), newID()
	} else {
		id = r.PathValue("id")
		if err := s.DB.QueryRow(r.Context(), `SELECT user_id FROM chat_bots WHERE id=? AND app_id=? AND org_id=?`, id, in.AppID, org).Scan(&botUser); err != nil {
			return err
		}
	}
	raw, _ := json.Marshal(in.Actions)
	err := s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		if creating {
			// A bot is an inert chat identity, not a staff login or directory member.
			secret, _, err := auth.NewRefreshToken()
			if err != nil {
				return err
			}
			if _, err := tx.Exec(r.Context(), `INSERT INTO users (id,email,password_hash,display_name,disabled,created_at,updated_at) VALUES (?,?,?,?,TRUE,?,?)`, botUser, botUser+"@bots.invalid", auth.HashToken(secret), in.Name, now(), now()); err != nil {
				return err
			}
			_, err = tx.Exec(r.Context(), `INSERT INTO chat_bots (id,app_id,org_id,user_id,name,description,welcome,actions,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`, id, in.AppID, org, botUser, in.Name, in.Description, in.Welcome, string(raw), in.Enabled, now(), now())
			return err
		}
		if _, err := tx.Exec(r.Context(), `UPDATE chat_bots SET name=?,description=?,welcome=?,actions=?,enabled=?,updated_at=? WHERE id=?`, in.Name, in.Description, in.Welcome, string(raw), in.Enabled, now(), id); err != nil {
			return err
		}
		_, err := tx.Exec(r.Context(), `UPDATE users SET display_name=?,updated_at=? WHERE id=?`, in.Name, now(), botUser)
		return err
	})
	if db.IsUniqueViolation(err) {
		return errf(409, "bot_exists", "เว็บไซต์นี้มีบอตแล้ว กรุณาแก้ไขบอตเดิม")
	}
	if err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, org, "bot.save", id, in.Name)
	if creating {
		if err := s.ensureDefaultAvatar(r.Context(), botUser, botPicture); err != nil {
			s.Log.Error("bot avatar", "err", err) // the bot works without a picture; an admin can upload one
		}
	}
	s.publishBotRooms(r.Context(), id)
	b, err := scanBot(s.DB.QueryRow(r.Context(), `SELECT `+botCols+botFrom+` WHERE b.id=?`, id))
	if err != nil {
		return err
	}
	status := 200
	if creating {
		status = 201
	}
	writeJSON(w, status, b)
	return nil
}
func (s *Server) botAvatar(w http.ResponseWriter, r *http.Request) error {
	var org, uid string
	if err := s.DB.QueryRow(r.Context(), `SELECT org_id,user_id FROM chat_bots WHERE id=?`, r.PathValue("id")).Scan(&org, &uid); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, org, "admin"); err != nil {
		return err
	}
	err := s.setAvatarFor(w, r, uid, false)
	if err == nil {
		s.publishBotRooms(r.Context(), r.PathValue("id"))
	}
	return err
}

// deleteBot removes a bot for good: it leaves the directory and every
// person's room with it disappears from their chat list. The messages stay
// in the database (they are tied to sent notifications), the bot's inert
// account stays disabled, and the SCP Notify site keeps working; the site can
// get a new bot later, which starts fresh rooms.
func (s *Server) deleteBot(w http.ResponseWriter, r *http.Request) error {
	ctx, id := r.Context(), r.PathValue("id")
	var org, name string
	if err := s.DB.QueryRow(ctx, `SELECT org_id,name FROM chat_bots WHERE id=?`, id).Scan(&org, &name); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, org, "admin"); err != nil {
		return err
	}
	type room struct{ user, id string }
	var rooms []room
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		rows, err := tx.Query(ctx, `SELECT user_id,conversation_id FROM bot_rooms WHERE bot_id=?`, id)
		if err != nil {
			return err
		}
		for rows.Next() {
			var x room
			if err := rows.Scan(&x.user, &x.id); err != nil {
				rows.Close()
				return err
			}
			rooms = append(rooms, x)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE conversation_members SET left_at=? WHERE left_at IS NULL AND conversation_id IN (SELECT conversation_id FROM bot_rooms WHERE bot_id=?)`, now(), id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM bot_rooms WHERE bot_id=?`, id); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM chat_bots WHERE id=?`, id)
		return err
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, org, "bot.delete", id, name)
	for _, x := range rooms {
		s.Pub.To(ctx, []string{x.user}, "conversation.removed", map[string]string{"conversationId": x.id})
	}
	w.WriteHeader(204)
	return nil
}

func (s *Server) publishBotRooms(ctx context.Context, id string) {
	rows, err := s.DB.Query(ctx, `SELECT user_id,conversation_id FROM bot_rooms WHERE bot_id=?`, id)
	if err != nil {
		s.Log.Error("bot rooms unavailable", "err", err)
		return
	}
	type room struct{ user, id string }
	rooms := []room{}
	for rows.Next() {
		var x room
		if err := rows.Scan(&x.user, &x.id); err != nil {
			rows.Close()
			return
		}
		rooms = append(rooms, x)
	}
	rows.Close()
	for _, x := range rooms {
		s.Pub.To(ctx, []string{x.user}, "conversation.updated", map[string]string{"conversationId": x.id})
	}
}
func (s *Server) insertBotMessage(ctx context.Context, tx *db.Tx, b *botDTO, convID, text string, actions []botAction) (*messageDTO, error) {
	m, err := s.insertMessage(ctx, tx, convID, &b.UserID, nil, "text", text, nil, nil)
	if err != nil {
		return nil, err
	}
	if actions == nil {
		actions = []botAction{}
	}
	raw, _ := json.Marshal(actions)
	if _, err := tx.Exec(ctx, `UPDATE messages SET bot_actions=? WHERE id=?`, string(raw), m.ID); err != nil {
		return nil, err
	}
	m.BotActions = actions
	return m, nil
}
func (s *Server) ensureBotRoom(ctx context.Context, tx *db.Tx, b *botDTO, uid string) (string, *messageDTO, error) {
	// Serialise first-open/first-delivery creation for this bot on both databases.
	if _, err := tx.Exec(ctx, `UPDATE chat_bots SET updated_at=updated_at WHERE id=?`, b.ID); err != nil {
		return "", nil, err
	}
	var cid string
	err := tx.QueryRow(ctx, `SELECT conversation_id FROM bot_rooms WHERE bot_id=? AND user_id=?`, b.ID, uid).Scan(&cid)
	if err == nil {
		if _, err := tx.Exec(ctx, `UPDATE conversation_members SET left_at=NULL WHERE conversation_id=? AND user_id=?`, cid, uid); err != nil {
			return "", nil, err
		}
		return cid, nil, nil
	}
	if err != sql.ErrNoRows {
		return "", nil, err
	}
	cid = newID()
	var org string
	if err := tx.QueryRow(ctx, `SELECT org_id FROM chat_bots WHERE id=?`, b.ID).Scan(&org); err != nil {
		return "", nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO conversations (id,type,org_id,name,direct_key,created_by,created_at,updated_at) VALUES (?,'direct',?,?,?,?,?,?)`, cid, org, b.Name, "bot:"+b.ID+":"+uid, uid, now(), now()); err != nil {
		return "", nil, err
	}
	for _, member := range []string{uid, b.UserID} {
		if _, err := tx.Exec(ctx, `INSERT INTO conversation_members (conversation_id,user_id,role,joined_at) VALUES (?,?,'member',?)`, cid, member, now()); err != nil {
			return "", nil, err
		}
	}
	if _, err := tx.Exec(ctx, `INSERT INTO bot_rooms (bot_id,user_id,conversation_id) VALUES (?,?,?)`, b.ID, uid, cid); err != nil {
		return "", nil, err
	}
	m, err := s.insertBotMessage(ctx, tx, b, cid, b.Welcome, b.Actions)
	return cid, m, err
}
func (s *Server) openBot(w http.ResponseWriter, r *http.Request) error {
	var org string
	if err := s.DB.QueryRow(r.Context(), `SELECT org_id FROM chat_bots WHERE id=?`, r.PathValue("id")).Scan(&org); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, org, "member"); err != nil {
		return err
	}
	var cid string
	err := s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		b, err := scanBot(tx.QueryRow(r.Context(), `SELECT `+botCols+botFrom+` WHERE b.id=?`, r.PathValue("id")))
		if err != nil {
			return err
		}
		if !b.Enabled {
			return errf(409, "bot_disabled", "บอตนี้หยุดให้บริการแล้ว")
		}
		cid, _, err = s.ensureBotRoom(r.Context(), tx, b, userID(r))
		return err
	})
	if err != nil {
		return err
	}
	s.Pub.To(r.Context(), []string{userID(r)}, "conversation.updated", map[string]string{"conversationId": cid})
	writeJSON(w, 200, map[string]string{"conversationId": cid})
	return nil
}
func (s *Server) botReply(w http.ResponseWriter, r *http.Request, convID, clientID, typ, text string, actionIndex int) error {
	if typ != "" && typ != "text" {
		return badRequest("บอตรับข้อความหรือเมนูเท่านั้น")
	}
	if clientID == "" || len(clientID) > 64 || utf8.RuneCountInString(text) > 5000 {
		return badRequest("ข้อความหรือ clientMsgId ไม่ถูกต้อง")
	}
	if !s.msgLimiter.allow("bot:"+userID(r), 120) {
		return errf(429, "rate_limited", "ส่งคำสั่งถี่เกินไป")
	}
	// Pre-fetch live bot answer OUTSIDE the DB transaction so external HTTP calls never hold a SQLite lock.
	var preLiveText string
	var preLiveActions []botAction
	var hasPreLive bool
	if bPre, err := s.conversationBot(r.Context(), s.DB, convID); err == nil && bPre != nil && bPre.Enabled {
		var chosenPre *botAction
		textPre := text
		if actionIndex >= 0 && actionIndex < len(bPre.Actions) {
			chosenPre = &bPre.Actions[actionIndex]
			textPre = chosenPre.Label
		} else if strings.TrimSpace(text) != "" {
			for i := range bPre.Actions {
				a := &bPre.Actions[i]
				if strings.EqualFold(strings.TrimSpace(text), a.Label) || (a.Keyword != "" && strings.EqualFold(strings.TrimSpace(text), a.Keyword)) {
					chosenPre = a
					break
				}
			}
		}
		var myName string
		_ = s.DB.QueryRow(r.Context(), `SELECT display_name FROM users WHERE id=?`, userID(r)).Scan(&myName)
		preLiveText, preLiveActions, hasPreLive = s.liveBotAnswer(r.Context(), bPre, myName, textPre, chosenPre)
	}
	var sent, reply *messageDTO
	var botUser string
	duplicate := false
	err := s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		if _, _, err := convMembership(r.Context(), tx, convID, userID(r)); err != nil {
			return err
		}
		b, err := s.conversationBot(r.Context(), tx, convID)
		if err != nil {
			return err
		}
		if b == nil || !b.Enabled {
			return errf(409, "bot_disabled", "บอตนี้หยุดให้บริการแล้ว")
		}
		botUser = b.UserID
		if _, err := tx.Exec(r.Context(), `UPDATE conversations SET updated_at=updated_at WHERE id=?`, convID); err != nil {
			return err
		}
		old, err := scanMessage(tx.QueryRow(r.Context(), `SELECT `+messageCols+messageFrom+` WHERE m.sender_id=? AND m.client_msg_id=?`, userID(r), clientID))
		if err == nil {
			if old.ConversationID != convID {
				return badRequest("clientMsgId ใช้กับห้องอื่นแล้ว")
			}
			sent = old
			duplicate = true
			return nil
		}
		if err != sql.ErrNoRows {
			return err
		}
		var chosen *botAction
		if actionIndex >= 0 {
			if actionIndex >= len(b.Actions) {
				return badRequest("ไม่พบเมนู")
			}
			chosen = &b.Actions[actionIndex]
			text = chosen.Label
		} else {
			if strings.TrimSpace(text) == "" {
				return badRequest("ข้อความว่าง")
			}
			for i := range b.Actions {
				a := &b.Actions[i]
				if strings.EqualFold(strings.TrimSpace(text), a.Label) || (a.Keyword != "" && strings.EqualFold(strings.TrimSpace(text), a.Keyword)) {
					chosen = a
					break
				}
			}
		}
		me := userID(r)
		sent, err = s.insertMessage(r.Context(), tx, convID, &me, &clientID, "text", text, nil, nil)
		if err != nil {
			return err
		}
		answer := "เลือกเมนูด้านล่าง หรือพิมพ์คำสั่ง เช่น เวรวันนี้, เวรพรุ่งนี้, เวรของฉัน ได้เลยครับ"
		actions := b.Actions
		if chosen != nil {
			if chosen.Type == "reply" {
				answer = chosen.Reply
				actions = nil
			} else {
				answer = "เปิดเว็บไซต์เพื่อทำรายการ: " + chosen.Label
				actions = []botAction{*chosen}
			}
		}
		if hasPreLive {
			answer = preLiveText
			actions = preLiveActions
		}
		reply, err = s.insertBotMessage(r.Context(), tx, b, convID, answer, actions)
		return err
	})
	if err != nil {
		return err
	}
	if !duplicate {
		s.Pub.To(r.Context(), []string{userID(r), botUser}, "message.new", sent)
		s.Pub.To(r.Context(), []string{userID(r), botUser}, "message.new", reply)
	}
	status := 201
	if duplicate {
		status = 200
	}
	writeJSON(w, status, sent)
	return nil
}
func (s *Server) botActionClick(w http.ResponseWriter, r *http.Request) error {
	index, err := strconv.Atoi(r.PathValue("index"))
	if err != nil || index < 0 {
		return badRequest("เมนูไม่ถูกต้อง")
	}
	var in struct {
		ClientMsgID string `json:"clientMsgId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, _, err := convMembership(r.Context(), s.DB, r.PathValue("id"), userID(r)); err != nil {
		return err
	}
	return s.botReply(w, r, r.PathValue("id"), in.ClientMsgID, "text", "", index)
}

func (s *Server) mirrorNotifyToBot(ctx context.Context, tx *db.Tx, appID, uid, text, link string) (*messageDTO, error) {
	b, err := scanBot(tx.QueryRow(ctx, `SELECT `+botCols+botFrom+` WHERE b.app_id=?`, appID))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !b.Enabled {
		return nil, nil
	}
	cid, _, err := s.ensureBotRoom(ctx, tx, b, uid)
	if err != nil {
		return nil, err
	}
	var actions []botAction
	if link != "" {
		actions = []botAction{{Label: "ดูรายละเอียด", Type: "link", URL: link}}
	}
	return s.insertBotMessage(ctx, tx, b, cid, text, actions)
}

var botReferHTTPClient = &http.Client{Timeout: 8 * time.Second}

type botReferCacheEntry struct {
	data      *botReferScheduleResp
	expiresAt time.Time
}

var (
	botReferCacheMu sync.RWMutex
	botReferCache   = map[string]botReferCacheEntry{}
)

type botReferScheduleResp struct {
	Success  bool `json:"success"`
	Calendar []struct {
		Day    int `json:"day"`
		Shifts struct {
			Morning   []string `json:"morning"`
			Afternoon []string `json:"afternoon"`
			Night     []string `json:"night"`
		} `json:"shifts"`
	} `json:"calendar"`
}

var botThaiMonthsShort = [...]string{"", "ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."}
var botThaiWeekdays = [...]string{"อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"}

func fetchBotReferSchedule(ctx context.Context, year, month int) (*botReferScheduleResp, error) {
	key := fmt.Sprintf("%04d-%02d", year, month)
	botReferCacheMu.RLock()
	if ent, ok := botReferCache[key]; ok && time.Now().Before(ent.expiresAt) && ent.data != nil {
		botReferCacheMu.RUnlock()
		return ent.data, nil
	}
	botReferCacheMu.RUnlock()

	u := fmt.Sprintf("https://refer.kpsnana.com/api/get_schedule.php?year=%d&month=%d", year, month)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "SCPTalk-Bot/1.0")
	// get_schedule.php answers only signed-in staff or SCP Talk with the shared bridge key.
	if token := os.Getenv("SCP_ASSISTANT_BRIDGE_REFER"); token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-SCP-Bridge", token)
	}
	resp, err := botReferHTTPClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var out botReferScheduleResp
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	if out.Success {
		botReferCacheMu.Lock()
		botReferCache[key] = botReferCacheEntry{data: &out, expiresAt: time.Now().Add(60 * time.Second)}
		botReferCacheMu.Unlock()
	}
	return &out, nil
}

func (s *Server) liveBotAnswer(ctx context.Context, b *botDTO, displayName, text string, chosen *botAction) (string, []botAction, bool) {
	if !strings.Contains(strings.ToLower(b.Name), "refer") && !strings.Contains(strings.ToLower(b.AppID), "refer") {
		return "", nil, false
	}
	// Do not override explicit external link clicks
	if chosen != nil && chosen.Type == "link" {
		return "", nil, false
	}
	q := strings.ToLower(strings.TrimSpace(text))
	if chosen != nil && chosen.Keyword != "" {
		q += " " + strings.ToLower(chosen.Keyword)
	}

	loc := time.FixedZone("Asia/Bangkok", 7*3600)
	nowT := time.Now().In(loc)

	linkActions := []botAction{
		{Label: "เปิดหน้าจองคิว Refer", Type: "link", URL: "https://refer.kpsnana.com/"},
		{Label: "ดูตารางเวรรวมทั้งเดือน", Type: "link", URL: "https://refer.kpsnana.com/view_schedule.php"},
	}

	if strings.Contains(q, "พรุ่งนี้") {
		target := nowT.AddDate(0, 0, 1)
		return formatReferDay(ctx, target, "พรุ่งนี้"), linkActions, true
	}
	if strings.Contains(q, "วันนี้") {
		return formatReferDay(ctx, nowT, "วันนี้"), linkActions, true
	}
	if strings.Contains(q, "ของฉัน") || strings.Contains(q, "เวรฉัน") || strings.Contains(q, "ตารางฉัน") {
		return formatReferMine(ctx, nowT, displayName), linkActions, true
	}
	return "", nil, false
}

func formatReferDay(ctx context.Context, target time.Time, label string) string {
	sched, err := fetchBotReferSchedule(ctx, target.Year(), int(target.Month()))
	if err != nil || !sched.Success {
		return fmt.Sprintf("ไม่สามารถดึงตารางเวร Refer จากระบบได้ในขณะนี้ (%v)\nกรุณาเปิดดูที่เว็บไซต์ https://refer.kpsnana.com/view_schedule.php", err)
	}
	d := target.Day()
	var m, a, n []string
	for _, entry := range sched.Calendar {
		if entry.Day == d {
			m, a, n = entry.Shifts.Morning, entry.Shifts.Afternoon, entry.Shifts.Night
			break
		}
	}
	joinOrEmpty := func(list []string) string {
		if len(list) == 0 {
			return "— ยังไม่มีผู้จอง —"
		}
		return strings.Join(list, ", ")
	}
	beYear := target.Year() + 543
	header := fmt.Sprintf("📅 ตารางเวร Refer %s (วัน%sที่ %d %s %d)", label, botThaiWeekdays[int(target.Weekday())], d, botThaiMonthsShort[int(target.Month())], beYear)
	return fmt.Sprintf("%s\n\n☀️ เวรเช้า (08:30–16:30)\n%s\n\n🌤️ เวรบ่าย (16:30–00:30)\n%s\n\n🌙 เวรดึก (00:30–08:30)\n%s",
		header, joinOrEmpty(m), joinOrEmpty(a), joinOrEmpty(n))
}

func formatReferMine(ctx context.Context, target time.Time, displayName string) string {
	sched, err := fetchBotReferSchedule(ctx, target.Year(), int(target.Month()))
	if err != nil || !sched.Success {
		return fmt.Sprintf("ไม่สามารถดึงตารางเวร Refer ได้ในขณะนี้ (%v)", err)
	}
	// Strip common Thai prefixes for flexible matching
	clean := strings.TrimSpace(displayName)
	for _, pref := range []string{"น.ส.", "นางสาว", "นาง", "นาย", "พญ.", "นพ."} {
		clean = strings.TrimSpace(strings.TrimPrefix(clean, pref))
	}
	parts := strings.Fields(clean)
	matchName := clean
	if len(parts) > 0 {
		matchName = parts[0] // first name is usually unique & matches even if prefix differs
	}
	beYear := target.Year() + 543
	var lines []string
	for _, entry := range sched.Calendar {
		check := func(list []string, icon, slot string) {
			for _, person := range list {
				if clean != "" && (strings.Contains(person, clean) || (len(parts) >= 2 && strings.Contains(person, parts[0]) && strings.Contains(person, parts[1])) || (len(parts) == 1 && strings.Contains(person, matchName))) {
					lines = append(lines, fmt.Sprintf("• วันที่ %d %s — %s เวร%s", entry.Day, botThaiMonthsShort[int(target.Month())], icon, slot))
				}
			}
		}
		check(entry.Shifts.Morning, "☀️", "เช้า")
		check(entry.Shifts.Afternoon, "🌤️", "บ่าย")
		check(entry.Shifts.Night, "🌙", "ดึก")
	}
	if len(lines) == 0 {
		return fmt.Sprintf("🩺 ตารางเวร Refer ของคุณ %s (%s %d)\n\nยังไม่พบรายการเวรในเดือนนี้ครับ", displayName, botThaiMonthsShort[int(target.Month())], beYear)
	}
	return fmt.Sprintf("🩺 ตารางเวร Refer ของคุณ %s (%s %d)\n\n%s\n\nรวมทั้งหมด %d เวรครับ",
		displayName, botThaiMonthsShort[int(target.Month())], beYear, strings.Join(lines, "\n"), len(lines))
}
