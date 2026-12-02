package api

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"scptalk/server/internal/db"
)

// Tools have fixed endpoints and a server-selected actor. AI text never selects an account,
// URL, permission, or a write. Preparing a draft does not mutate a roster.
type assistantConnector struct {
	ID          string `json:"id"`
	OrgID       string `json:"orgId"`
	Kind        string `json:"kind"`
	Name        string `json:"name"`
	BaseURL     string `json:"baseUrl"`
	KeyEnv      string `json:"keyEnv"`
	Enabled     bool   `json:"enabled"`
	AllowDrafts bool   `json:"allowDrafts"`
	Configured  bool   `json:"configured"`
	Linked      bool   `json:"linked"`
	NotifyAppID string `json:"notifyAppId"`
}

func (s *Server) listAssistantDrafts(w http.ResponseWriter, r *http.Request) error {
	org := r.URL.Query().Get("orgId")
	if _, err := s.assistantToolAccess(r, org); err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT id,kind,summary,status,expires_at FROM ai_action_drafts WHERE org_id=? AND user_id=? ORDER BY created_at DESC LIMIT 30`, org, userID(r))
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, kind, summary, status string
		var expiry int64
		if err := rows.Scan(&id, &kind, &summary, &status, &expiry); err != nil {
			return err
		}
		if expiry <= now() && status == "pending" {
			status = "expired"
		}
		out = append(out, map[string]any{"id": id, "kind": kind, "summary": summary, "status": status, "expiresAt": expiry})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	checked := 0
	for _, d := range out {
		if d["status"] == "confirmed" && checked < 5 {
			checked++
			if s.syncAssistantDraft(r.Context(), org, userID(r), d["id"].(string)) {
				d["status"] = "completed"
			}
		}
	}
	writeJSON(w, 200, out)
	return nil
}

const connectorCols = `id,org_id,kind,name,base_url,key_env,enabled,allow_drafts,COALESCE(notify_app_id,'')`

func scanConnector(row interface{ Scan(...any) error }) (assistantConnector, error) {
	var c assistantConnector
	err := row.Scan(&c.ID, &c.OrgID, &c.Kind, &c.Name, &c.BaseURL, &c.KeyEnv, &c.Enabled, &c.AllowDrafts, &c.NotifyAppID)
	c.Configured = len(os.Getenv(c.KeyEnv)) >= 32
	return c, err
}

var bridgeKeyEnv = regexp.MustCompile(`^SCP_ASSISTANT_BRIDGE_[A-Z0-9_]{1,40}$`)

func bridgeURL(value string) bool {
	u, e := url.Parse(value)
	if e != nil || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Opaque != "" || u.Host == "" {
		return false
	}
	return u.Scheme == "https" || (u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost"))
}

func (s *Server) assistantToolAccess(r *http.Request, org string) (string, error) {
	role, err := s.requireOrg(r, org, "member")
	if err != nil {
		return "", err
	}
	a, err := s.loadAssistant(r.Context(), s.DB, org)
	if err != nil {
		return "", err
	}
	if a == nil || !a.Enabled || !s.assistantAllowed(r.Context(), s.DB, org, userID(r), role) {
		return "", errf(403, "assistant_unavailable", "ยังไม่มีสิทธิ์ใช้น้องชมพู")
	}
	return role, nil
}

func (s *Server) listAssistantConnectors(w http.ResponseWriter, r *http.Request) error {
	org := r.URL.Query().Get("orgId")
	role, err := s.assistantToolAccess(r, org)
	if err != nil {
		return err
	}
	admin := roleRank[role] >= roleRank["admin"]
	rows, err := s.DB.Query(r.Context(), `SELECT `+connectorCols+` FROM ai_connectors WHERE org_id=? ORDER BY name`, org)
	if err != nil {
		return err
	}
	list := []assistantConnector{}
	for rows.Next() {
		c, e := scanConnector(rows)
		if e != nil {
			rows.Close()
			return e
		}
		list = append(list, c)
	}
	rows.Close()
	out := []assistantConnector{}
	for _, c := range list {
		var n int
		if err := s.DB.QueryRow(r.Context(), `SELECT COUNT(*) FROM ai_connector_accounts WHERE connector_id=? AND user_id=?`, c.ID, userID(r)).Scan(&n); err != nil {
			return err
		}
		c.Linked = n > 0
		if !c.Linked && c.Kind == "ipd" && c.NotifyAppID != "" {
			_, e := s.assistantExternal(r.Context(), c, userID(r))
			c.Linked = e == nil
		}
		if !admin {
			if !c.Enabled {
				continue
			}
			c.BaseURL = ""
			c.KeyEnv = ""
		}
		out = append(out, c)
	}
	writeJSON(w, 200, out)
	return nil
}
func (s *Server) saveAssistantConnector(w http.ResponseWriter, r *http.Request) error {
	var in assistantConnector
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, in.OrgID, "admin"); err != nil {
		return err
	}
	in.Name = strings.TrimSpace(in.Name)
	in.BaseURL = strings.TrimRight(strings.TrimSpace(in.BaseURL), "/")
	if (in.Kind != "ipd" && in.Kind != "refer") || in.Name == "" || len(in.Name) > 160 || !bridgeURL(in.BaseURL) || !bridgeKeyEnv.MatchString(in.KeyEnv) {
		return badRequest("ตรวจชื่อ ชนิดระบบ URL HTTPS และชื่อตัวแปร SCP_ASSISTANT_BRIDGE_*")
	}
	if in.Kind == "refer" && in.AllowDrafts {
		return badRequest("Refer รุ่นนี้อ่านการจองเท่านั้น คำขอวัน off/แลกเวรใช้ IPD")
	}
	if in.NotifyAppID != "" {
		var n int
		if err := s.DB.QueryRow(r.Context(), `SELECT COUNT(*) FROM notify_apps WHERE id=? AND org_id=? AND revoked_at IS NULL`, in.NotifyAppID, in.OrgID).Scan(&n); err != nil {
			return err
		}
		if n != 1 || in.Kind != "ipd" {
			return badRequest("เลือกช่องทาง Notify ของ IPD ในองค์กรนี้เท่านั้น")
		}
	}
	if in.ID == "" {
		in.ID = newID()
		_, err := s.DB.Exec(r.Context(), `INSERT INTO ai_connectors(id,org_id,kind,name,base_url,key_env,enabled,allow_drafts,notify_app_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`, in.ID, in.OrgID, in.Kind, in.Name, in.BaseURL, in.KeyEnv, in.Enabled, in.AllowDrafts, nullIfEmpty(in.NotifyAppID), now(), now())
		if err != nil {
			return err
		}
	} else {
		res, err := s.DB.Exec(r.Context(), `UPDATE ai_connectors SET kind=?,name=?,base_url=?,key_env=?,enabled=?,allow_drafts=?,notify_app_id=?,updated_at=? WHERE id=? AND org_id=?`, in.Kind, in.Name, in.BaseURL, in.KeyEnv, in.Enabled, in.AllowDrafts, nullIfEmpty(in.NotifyAppID), now(), in.ID, in.OrgID)
		if err != nil {
			return err
		}
		n, _ := res.RowsAffected()
		if n != 1 {
			return errNotFound
		}
	}
	s.audit(r.Context(), s.DB, r, in.OrgID, "assistant.connector", in.ID, "")
	writeJSON(w, 200, map[string]string{"id": in.ID})
	return nil
}

func (s *Server) assistantConnectorAccounts(w http.ResponseWriter, r *http.Request) error {
	var org string
	if err := s.DB.QueryRow(r.Context(), `SELECT org_id FROM ai_connectors WHERE id=?`, r.PathValue("cid")).Scan(&org); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, org, "admin"); err != nil {
		return err
	}
	if r.Method == "GET" {
		rows, err := s.DB.Query(r.Context(), `SELECT user_id,external_id,verified_at FROM ai_connector_accounts WHERE connector_id=? ORDER BY user_id`, r.PathValue("cid"))
		if err != nil {
			return err
		}
		defer rows.Close()
		out := []map[string]any{}
		for rows.Next() {
			var uid, ext string
			var at int64
			if err := rows.Scan(&uid, &ext, &at); err != nil {
				return err
			}
			out = append(out, map[string]any{"userId": uid, "externalId": ext, "verifiedAt": at})
		}
		writeJSON(w, 200, out)
		return rows.Err()
	}
	var in struct {
		UserID     string `json:"userId"`
		ExternalID string `json:"externalId"`
		Remove     bool   `json:"remove"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	var count int
	if err := s.DB.QueryRow(r.Context(), `SELECT COUNT(*) FROM org_members WHERE org_id=? AND user_id=? AND status='active'`, org, in.UserID).Scan(&count); err != nil {
		return err
	}
	if count != 1 {
		return badRequest("ต้องเป็นสมาชิกองค์กรนี้")
	}
	if in.Remove {
		_, err := s.DB.Exec(r.Context(), `DELETE FROM ai_connector_accounts WHERE connector_id=? AND user_id=?`, r.PathValue("cid"), in.UserID)
		if err != nil {
			return err
		}
	} else {
		if !regexp.MustCompile(`^[A-Za-z0-9@._:-]{1,160}$`).MatchString(in.ExternalID) {
			return badRequest("ใช้รหัสบัญชีต้นทางที่ผู้ดูแลตรวจเจ้าของแล้ว")
		}
		_, err := s.DB.Exec(r.Context(), `INSERT INTO ai_connector_accounts(connector_id,user_id,external_id,verified_by,verified_at) VALUES(?,?,?,?,?) ON CONFLICT(connector_id,user_id) DO UPDATE SET external_id=excluded.external_id,verified_by=excluded.verified_by,verified_at=excluded.verified_at`, r.PathValue("cid"), in.UserID, in.ExternalID, userID(r), now())
		if err != nil {
			return err
		}
	}
	s.audit(r.Context(), s.DB, r, org, "assistant.mapping", in.UserID, "")
	writeJSON(w, 200, map[string]bool{"ok": true})
	return nil
}

type bridgeItem struct {
	Date   string `json:"date"`
	Label  string `json:"label"`
	Start  string `json:"start"`
	End    string `json:"end"`
	Status string `json:"status"`
}
type bridgeReply struct {
	Actor      string       `json:"actor"`
	Items      []bridgeItem `json:"items"`
	Summary    string       `json:"summary"`
	HandoffURL string       `json:"handoffUrl"`
	ExpiresAt  int64        `json:"expiresAt"`
	Status     string       `json:"status"`
}

func (s *Server) syncAssistantDraft(ctx context.Context, org, uid, id string) bool {
	var connector, actor string
	if s.DB.QueryRow(ctx, `SELECT connector_id,external_id FROM ai_action_drafts WHERE id=? AND org_id=? AND user_id=? AND status='confirmed'`, id, org, uid).Scan(&connector, &actor) != nil {
		return false
	}
	c, current, err := s.connectorFor(ctx, org, uid, connector)
	if err != nil || current != actor {
		return false
	}
	result, err := s.callBridge(ctx, c, bridgeInput{Operation: "draft-status", RequestID: id, Actor: actor})
	if err != nil || result.Status != "completed" {
		return false
	}
	var message *messageDTO
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		changed, err := tx.Exec(ctx, `UPDATE ai_action_drafts SET status='completed' WHERE id=? AND user_id=? AND status='confirmed'`, id, uid)
		if err != nil {
			return err
		}
		n, _ := changed.RowsAffected()
		if n != 1 {
			return nil
		}
		a, err := s.loadAssistant(ctx, tx, org)
		if err != nil || a == nil {
			return err
		}
		cid, err := s.assistantRoomFor(ctx, tx, a, uid)
		if err != nil {
			return err
		}
		message, err = s.insertMessage(ctx, tx, cid, &a.UserID, nil, "text", "ผลคำขอจาก "+c.Name+"\n"+clip(result.Summary, 2000)+"\nกรุณาตรวจผลอนุมัติและรายละเอียดล่าสุดที่ระบบต้นทาง", nil, nil)
		return err
	})
	if err != nil {
		return false
	}
	if message != nil {
		s.Pub.To(ctx, []string{uid}, "message.new", message)
		s.Pub.To(ctx, []string{uid}, "conversation.updated", map[string]string{"conversationId": message.ConversationID})
		s.pushMessage(ctx, message, []string{uid})
	}
	return true
}

type bridgeInput struct {
	Version   int               `json:"version"`
	Operation string            `json:"operation"`
	RequestID string            `json:"requestId"`
	Actor     string            `json:"actor"`
	From      string            `json:"from,omitempty"`
	To        string            `json:"to,omitempty"`
	Kind      string            `json:"kind,omitempty"`
	Arguments map[string]string `json:"arguments,omitempty"`
}

func (s *Server) assistantExternal(ctx context.Context, c assistantConnector, uid string) (string, error) {
	var external string
	err := s.DB.QueryRow(ctx, `SELECT external_id FROM ai_connector_accounts WHERE connector_id=? AND user_id=?`, c.ID, uid).Scan(&external)
	if err != sql.ErrNoRows {
		return external, err
	}
	if c.Kind != "ipd" || c.NotifyAppID == "" {
		return "", sql.ErrNoRows
	}
	rows, err := s.DB.Query(ctx, `SELECT DISTINCT sub.external_id FROM notify_subscriptions sub JOIN notify_apps a ON a.id=sub.app_id AND a.revoked_at IS NULL AND a.org_id=? WHERE sub.app_id=? AND sub.user_id=? AND sub.revoked_at IS NULL`, c.OrgID, c.NotifyAppID, uid)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return "", err
		}
		ids = append(ids, id)
	}
	if len(ids) != 1 {
		return "", sql.ErrNoRows
	}
	return ids[0], rows.Err()
}
func (s *Server) connectorFor(ctx context.Context, org, uid, id string) (assistantConnector, string, error) {
	c, err := scanConnector(s.DB.QueryRow(ctx, `SELECT `+connectorCols+` FROM ai_connectors WHERE id=? AND org_id=?`, id, org))
	if err != nil {
		return c, "", err
	}
	if !c.Enabled || !c.Configured {
		return c, "", errf(409, "connector_off", "ตัวเชื่อมยังไม่พร้อม กรุณาติดต่อผู้ดูแล")
	}
	external, err := s.assistantExternal(ctx, c, uid)
	if err == sql.ErrNoRows {
		return c, "", errf(409, "connector_unlinked", "ผู้ดูแลยังไม่ได้ยืนยันบัญชีต้นทางของคุณ")
	}
	return c, external, err
}
func (s *Server) callBridge(ctx context.Context, c assistantConnector, in bridgeInput) (bridgeReply, error) {
	var out bridgeReply
	if !bridgeURL(c.BaseURL) || !bridgeKeyEnv.MatchString(c.KeyEnv) {
		return out, badRequest("ตั้งค่าตัวเชื่อมไม่ถูกต้อง")
	}
	key := os.Getenv(c.KeyEnv)
	if len(key) < 32 {
		return out, errf(409, "bridge_key_missing", "ยังไม่ตั้งกุญแจตัวเชื่อมบนเซิร์ฟเวอร์")
	}
	in.Version = 1
	raw, _ := json.Marshal(in)
	stamp := fmt.Sprint(time.Now().Unix())
	nonce := newID()
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte(stamp + "\n" + nonce + "\n"))
	mac.Write(raw)
	req, err := http.NewRequestWithContext(ctx, "POST", c.BaseURL, bytes.NewReader(raw))
	if err != nil {
		return out, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-SCP-Timestamp", stamp)
	req.Header.Set("X-SCP-Nonce", nonce)
	req.Header.Set("X-SCP-Signature", hex.EncodeToString(mac.Sum(nil)))
	client := &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(req)
	if err != nil {
		return out, errf(502, "bridge_unavailable", "ติดต่อระบบต้นทางไม่ได้ กรุณาลองใหม่ภายหลัง")
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		if response.StatusCode == 400 || response.StatusCode == 409 {
			var detail struct {
				Error struct {
					Message string `json:"message"`
				} `json:"error"`
			}
			if json.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&detail) == nil && detail.Error.Message != "" {
				return out, errf(409, "bridge_validation", clip(detail.Error.Message, 300))
			}
		}
		return out, errf(502, "bridge_error", "ระบบต้นทางยังไม่พร้อมหรือปฏิเสธคำขอ กรุณาตรวจสิทธิ์/การตั้งค่า")
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 128<<10)).Decode(&out); err != nil {
		return out, errf(502, "bridge_response", "ข้อมูลจากต้นทางไม่ถูกต้อง")
	}
	if out.Actor != in.Actor || len(out.Items) > 124 {
		return out, errf(502, "bridge_identity", "ต้นทางตอบข้อมูลบัญชีไม่ตรงกับผู้ถาม")
	}
	return out, nil
}
func dayKey(value string) (time.Time, error) {
	t, err := time.Parse("2006-01-02", value)
	if err != nil || t.Format("2006-01-02") != value {
		return t, badRequest("วันที่ต้องเป็น YYYY-MM-DD")
	}
	return t, nil
}
func (s *Server) readAssistantRoster(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID       string `json:"orgId"`
		ConnectorID string `json:"connectorId"`
		From        string `json:"from"`
		To          string `json:"to"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.assistantToolAccess(r, in.OrgID); err != nil {
		return err
	}
	out, err := s.assistantRoster(r.Context(), in.OrgID, userID(r), in.ConnectorID, in.From, in.To)
	if err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}
func (s *Server) assistantRoster(ctx context.Context, org, uid, cid, from, to string) (bridgeReply, error) {
	var empty bridgeReply
	start, err := dayKey(from)
	if err != nil {
		return empty, err
	}
	end, err := dayKey(to)
	if err != nil {
		return empty, err
	}
	if end.Before(start) || end.Sub(start) > 31*24*time.Hour {
		return empty, badRequest("เลือกช่วงเวลาไม่เกิน 32 วัน")
	}
	c, actor, err := s.connectorFor(ctx, org, uid, cid)
	if err != nil {
		return empty, err
	}
	return s.callBridge(ctx, c, bridgeInput{Operation: "roster", RequestID: newID(), Actor: actor, From: from, To: to})
}

func (s *Server) prepareAssistantDraft(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID       string            `json:"orgId"`
		ConnectorID string            `json:"connectorId"`
		Kind        string            `json:"kind"`
		Arguments   map[string]string `json:"arguments"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.assistantToolAccess(r, in.OrgID); err != nil {
		return err
	}
	if in.Kind != "off" && in.Kind != "swap" {
		return badRequest("รองรับร่างขอวัน off และแลกเวร")
	}
	if len(in.Arguments) > 8 {
		return badRequest("ข้อมูลคำขอมากเกินไป")
	}
	allowed := map[string]bool{"date": true, "reason": true, "targetStaffId": true, "requesterShiftTypeId": true, "targetDate": true, "targetShiftTypeId": true}
	for k, v := range in.Arguments {
		if !allowed[k] || len(v) > 1500 {
			return badRequest("ข้อมูลคำขอไม่ถูกต้อง")
		}
	}
	if _, err := dayKey(in.Arguments["date"]); err != nil {
		return err
	}
	c, actor, err := s.connectorFor(r.Context(), in.OrgID, userID(r), in.ConnectorID)
	if err != nil {
		return err
	}
	if !c.AllowDrafts || c.Kind != "ipd" {
		return errf(409, "drafts_off", "ต้นทางนี้ยังไม่เปิดให้เตรียมคำขอ")
	}
	id := newID()
	result, err := s.callBridge(r.Context(), c, bridgeInput{Operation: "prepare", RequestID: id, Actor: actor, Kind: in.Kind, Arguments: in.Arguments})
	if err != nil {
		return err
	}
	target, err := url.Parse(result.HandoffURL)
	base, _ := url.Parse(c.BaseURL)
	if err != nil || target.User != nil || target.Opaque != "" || target.Scheme != base.Scheme || target.Host != base.Host || result.Summary == "" || len(result.Summary) > 8000 {
		return errf(502, "draft_link", "ต้นทางส่งหน้าตรวจคำขอไม่ถูกต้อง")
	}
	expiry := time.Now().Add(15 * time.Minute).UnixMilli()
	if result.ExpiresAt <= now() {
		return errf(502, "draft_expired", "ต้นทางส่งร่างที่หมดอายุ")
	}
	if result.ExpiresAt < expiry {
		expiry = result.ExpiresAt
	}
	arguments, _ := json.Marshal(in.Arguments)
	_, err = s.DB.Exec(r.Context(), `INSERT INTO ai_action_drafts(id,org_id,user_id,connector_id,external_id,kind,arguments,summary,handoff_url,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`, id, in.OrgID, userID(r), c.ID, actor, in.Kind, string(arguments), result.Summary, result.HandoffURL, expiry, now())
	if err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, in.OrgID, "assistant.draft.prepare", id, "")
	writeJSON(w, 201, map[string]any{"id": id, "summary": result.Summary, "status": "pending", "expiresAt": expiry})
	return nil
}
func (s *Server) confirmAssistantDraft(w http.ResponseWriter, r *http.Request) error {
	var org, uid, cid, actor, summary, link, status string
	var expiry int64
	err := s.DB.QueryRow(r.Context(), `SELECT org_id,user_id,connector_id,external_id,summary,handoff_url,status,expires_at FROM ai_action_drafts WHERE id=?`, r.PathValue("did")).Scan(&org, &uid, &cid, &actor, &summary, &link, &status, &expiry)
	if err != nil {
		return err
	}
	if uid != userID(r) {
		return errNotFound
	}
	if _, err := s.assistantToolAccess(r, org); err != nil {
		return err
	}
	c, current, err := s.connectorFor(r.Context(), org, uid, cid)
	if err != nil {
		return err
	}
	if !c.AllowDrafts || current != actor || expiry <= now() || status == "cancelled" {
		return errf(409, "draft_stale", "ร่างหมดอายุ ถูกยกเลิก หรือการเชื่อมเปลี่ยน กรุณาสร้างใหม่")
	}
	if r.Method == "DELETE" {
		res, updateErr := s.DB.Exec(r.Context(), `UPDATE ai_action_drafts SET status='cancelled' WHERE id=? AND user_id=? AND status='pending'`, r.PathValue("did"), uid)
		err = updateErr
		if err != nil {
			return err
		}
		n, _ := res.RowsAffected()
		if n != 1 {
			return errf(409, "draft_changed", "ร่างนี้ไม่ได้รอยืนยันแล้ว กรุณาตรวจสถานะ")
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
		return nil
	}
	res, updateErr := s.DB.Exec(r.Context(), `UPDATE ai_action_drafts SET status='confirmed',confirmed_at=? WHERE id=? AND user_id=? AND status='pending' AND expires_at>?`, now(), r.PathValue("did"), uid, now())
	err = updateErr
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n != 1 {
		var currentStatus string
		if s.DB.QueryRow(r.Context(), `SELECT status FROM ai_action_drafts WHERE id=? AND user_id=?`, r.PathValue("did"), uid).Scan(&currentStatus) != nil || currentStatus != "confirmed" {
			return errf(409, "draft_changed", "ร่างถูกยกเลิกหรือเปลี่ยนสถานะแล้ว")
		}
	}
	s.audit(r.Context(), s.DB, r, org, "assistant.draft.confirm", r.PathValue("did"), "")
	writeJSON(w, 200, map[string]string{"status": "confirmed", "handoffUrl": link, "message": "เปิดต้นทางเพื่อตรวจและยืนยันบันทึก ร่างนี้ยังไม่ใช่การอนุมัติลา/แลกเวร"})
	return nil
}

// Explicitly private roster questions bypass generative AI: live data stays in the user's room.
func rosterQuestion(q string) (string, string, bool) {
	lower := strings.ToLower(q)
	intent := strings.HasPrefix(lower, "/เวร") || strings.Contains(lower, "เวรของฉัน") || strings.Contains(lower, "ฉันขึ้นเวร") || strings.Contains(lower, "my roster") || (strings.Contains(lower, "พรุ่งนี้") && strings.Contains(lower, "ขึ้นเวร"))
	if !intent {
		return "", "", false
	}
	today := time.Now().In(time.FixedZone("Asia/Bangkok", 7*3600))
	if strings.Contains(lower, "พรุ่งนี้") {
		today = today.AddDate(0, 0, 1)
	}
	dates := regexp.MustCompile(`\d{4}-\d{2}-\d{2}`).FindAllString(q, 2)
	from, to := today.Format("2006-01-02"), today.Format("2006-01-02")
	if strings.Contains(lower, "เดือนนี้") {
		from = today.Format("2006-01") + "-01"
		to = time.Date(today.Year(), today.Month()+1, 0, 0, 0, 0, 0, today.Location()).Format("2006-01-02")
	}
	if len(dates) > 0 {
		from = dates[0]
		to = from
	}
	if len(dates) > 1 {
		to = dates[1]
	}
	return from, to, true
}
func (s *Server) answerAssistantRoster(ctx context.Context, job assistantJob, a *assistantRow, question string) bool {
	from, to, ok := rosterQuestion(question)
	if !ok {
		return false
	}
	if job.Place != "direct" {
		s.postAssistant(ctx, job, "ข้อมูลเวรส่วนตัวดูได้เฉพาะในห้องส่วนตัวกับน้องชมพูค่ะ", a)
		return true
	}
	rows, err := s.DB.Query(ctx, `SELECT c.id,c.name FROM ai_connectors c JOIN ai_connector_accounts m ON m.connector_id=c.id AND m.user_id=? WHERE c.org_id=? AND c.enabled=TRUE ORDER BY c.name`, job.AskerID, job.OrgID)
	if err != nil {
		return false
	}
	type source struct{ id, name string }
	list := []source{}
	for rows.Next() {
		var c source
		if rows.Scan(&c.id, &c.name) == nil {
			list = append(list, c)
		}
	}
	rows.Close()
	if len(list) == 0 {
		// Also check live Refer schedule by the asker's name before saying no account is linked.
		var myName string
		_ = s.DB.QueryRow(ctx, `SELECT display_name FROM users WHERE id=?`, job.AskerID).Scan(&myName)
		if bareMe := bareThaiName(myName); bareMe != "" {
			bkk := time.FixedZone("Asia/Bangkok", 7*3600)
			nowBkk := time.Now().In(bkk)
			if sched, err := fetchReferSchedule(ctx, nowBkk.Year(), int(nowBkk.Month())); err == nil && sched != nil && sched.Success {
				monthLabel := fmt.Sprintf("%s %d", thaiMonthNames[int(nowBkk.Month())], nowBkk.Year()+543)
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
				if len(lines) > 0 {
					msg := fmt.Sprintf("📋 พบตารางเวร Refer ของคุณ (%s) ประจำเดือน%s:\n%s\n\n(สำหรับตารางเวร IPD กรุณาผูกบัญชีที่ https://ipd.pingmori.com/profile หรือให้ผู้ดูแลยืนยันบัญชีที่หน้า น้องชมพู › ระบบงาน ค่ะ)",
						myName, monthLabel, strings.Join(lines, "\n"))
					s.postAssistant(ctx, job, msg, a)
					return true
				}
			}
		}
		s.postAssistant(ctx, job, "ยังไม่มีบัญชี IPD/Refer ที่ผู้ดูแลยืนยันให้คุณค่ะ กรุณาให้ผู้ดูแลตั้งตัวเชื่อมและผูกบัญชีที่หน้า น้องชมพู › ระบบงาน", a)
		return true
	}
	var text strings.Builder
	text.WriteString("ข้อมูลเวรของคุณ " + from + " ถึง " + to + "\n")
	for _, c := range list {
		result, err := s.assistantRoster(ctx, job.OrgID, job.AskerID, c.id, from, to)
		text.WriteString("\n" + c.name + "\n")
		if err != nil {
			text.WriteString("ติดต่อระบบต้นทางไม่ได้หรือสิทธิ์เปลี่ยน กรุณาลองใหม่/แจ้งผู้ดูแล\n")
			continue
		}
		if len(result.Items) == 0 {
			text.WriteString("ไม่พบรายการในช่วงวันที่เลือก (ไม่ได้หมายถึงวันหยุดที่อนุมัติ)\n")
		}
		for _, item := range result.Items {
			text.WriteString(clip(item.Date, 10) + " · " + clip(item.Label, 100) + " " + clip(item.Start, 20) + "–" + clip(item.End, 20) + " · " + clip(item.Status, 80) + "\n")
		}
	}
	text.WriteString("\nอ้างอิง: ข้อมูลจากระบบต้นทาง ณ เวลาที่ถาม ไม่ใช้ AI คาดเดาตารางเวร")
	s.postAssistant(ctx, job, text.String(), a)
	return true
}
