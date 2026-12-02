package api

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"scptalk/server/internal/auth"
	"scptalk/server/internal/db"
)

type notifyApp struct {
	ID          string `json:"id"`
	OrgID       string `json:"orgId"`
	Name        string `json:"name"`
	Origin      string `json:"origin"`
	CreatedAt   int64  `json:"createdAt"`
	Revoked     bool   `json:"revoked"`
	Subscribers int    `json:"subscribers"`
	Deliveries  int    `json:"deliveries"`
	LastSentAt  *int64 `json:"lastSentAt"`
}

func (s *Server) listNotifyApps(w http.ResponseWriter, r *http.Request) error {
	org := r.URL.Query().Get("orgId")
	if _, err := s.requireOrg(r, org, "admin"); err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT a.id,a.org_id,a.name,a.origin,a.created_at,a.revoked_at,
		(SELECT COUNT(*) FROM notify_subscriptions sub JOIN org_members m ON m.org_id=a.org_id AND m.user_id=sub.user_id AND m.status='active' WHERE sub.app_id=a.id AND sub.revoked_at IS NULL),
		(SELECT COUNT(*) FROM notify_deliveries d WHERE d.app_id=a.id),
		(SELECT MAX(d.created_at) FROM notify_deliveries d WHERE d.app_id=a.id)
		FROM notify_apps a WHERE a.org_id=? ORDER BY a.created_at DESC`, org)
	if err != nil {
		return err
	}
	defer rows.Close()
	apps := []notifyApp{}
	for rows.Next() {
		var a notifyApp
		var revoked sql.NullInt64
		var last sql.NullInt64
		if err := rows.Scan(&a.ID, &a.OrgID, &a.Name, &a.Origin, &a.CreatedAt, &revoked, &a.Subscribers, &a.Deliveries, &last); err != nil {
			return err
		}
		a.Revoked = revoked.Valid
		if last.Valid {
			a.LastSentAt = &last.Int64
		}
		apps = append(apps, a)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, 200, apps)
	return nil
}

func (s *Server) createNotifyApp(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID  string `json:"orgId"`
		Name   string `json:"name"`
		Origin string `json:"origin"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, in.OrgID, "admin"); err != nil {
		return err
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || utf8.RuneCountInString(in.Name) > 80 {
		return badRequest("ชื่อเว็บไซต์ต้องมี 1–80 ตัวอักษร")
	}
	u, err := url.Parse(strings.TrimSpace(in.Origin))
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || u.Opaque != "" {
		return badRequest("ใส่โดเมนเว็บไซต์แบบ https://example.com โดยไม่มีพาธ")
	}
	token, _, err := auth.NewRefreshToken()
	if err != nil {
		return err
	}
	token = "scpn_" + token
	a := notifyApp{ID: newID(), OrgID: in.OrgID, Name: in.Name, Origin: "https://" + strings.ToLower(u.Host), CreatedAt: now()}
	_, err = s.DB.Exec(r.Context(), `INSERT INTO notify_apps (id,org_id,name,origin,token_hash,created_by,created_at) VALUES (?,?,?,?,?,?,?)`, a.ID, a.OrgID, a.Name, a.Origin, auth.HashToken(token), userID(r), a.CreatedAt)
	if err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, a.OrgID, "notify.app.create", a.ID, a.Name)
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 201, map[string]any{"app": a, "token": token})
	return nil
}

func (s *Server) revokeNotifyApp(w http.ResponseWriter, r *http.Request) error {
	var org string
	if err := s.DB.QueryRow(r.Context(), `SELECT org_id FROM notify_apps WHERE id=?`, r.PathValue("id")).Scan(&org); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, org, "admin"); err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE notify_apps SET revoked_at=? WHERE id=? AND revoked_at IS NULL`, now(), r.PathValue("id")); err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, org, "notify.app.revoke", r.PathValue("id"), "")
	w.WriteHeader(204)
	return nil
}

func (s *Server) rotateNotifyAppToken(w http.ResponseWriter, r *http.Request) error {
	var org string
	if err := s.DB.QueryRow(r.Context(), `SELECT org_id FROM notify_apps WHERE id=? AND revoked_at IS NULL`, r.PathValue("id")).Scan(&org); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, org, "admin"); err != nil {
		return err
	}
	token, _, err := auth.NewRefreshToken()
	if err != nil {
		return err
	}
	token = "scpn_" + token
	result, err := s.DB.Exec(r.Context(), `UPDATE notify_apps SET token_hash=? WHERE id=? AND revoked_at IS NULL`, auth.HashToken(token), r.PathValue("id"))
	if err != nil {
		return err
	}
	if n, _ := result.RowsAffected(); n != 1 {
		return errNotFound
	}
	s.audit(r.Context(), s.DB, r, org, "notify.app.rotate", r.PathValue("id"), "")
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, map[string]string{"token": token})
	return nil
}

// An explicit administrator test goes only to that administrator's own inbox.
// It does not create consent records or send anything to staff subscribers.
func (s *Server) testNotifyApp(w http.ResponseWriter, r *http.Request) error {
	var org, name string
	if err := s.DB.QueryRow(r.Context(), `SELECT org_id,name FROM notify_apps WHERE id=? AND revoked_at IS NULL`, r.PathValue("id")).Scan(&org, &name); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, org, "admin"); err != nil {
		return err
	}
	if !s.msgLimiter.allow("notify-test:"+userID(r), 10) {
		return errf(429, "rate_limited", "ทดสอบถี่เกินไป กรุณาลองใหม่ภายหลัง")
	}
	fields := map[string]string{"notifyAppId": r.PathValue("id"), "link": "/notify"}
	raw, _ := json.Marshal(fields)
	n := notificationDTO{ID: newID(), Type: "notify.external", Title: name + " · ทดสอบแจ้งเตือน", Body: "SCP Notify พร้อมรับข้อความจากเว็บไซต์นี้แล้ว ขั้นต่อไปให้นำชุดตั้งค่าไปเชื่อมเว็บไซต์ต้นทาง", Data: raw, CreatedAt: now()}
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO notifications (id,user_id,type,title,body,data,created_at) VALUES (?,?,?,?,?,?,?)`, n.ID, userID(r), n.Type, n.Title, n.Body, string(raw), n.CreatedAt); err != nil {
		return err
	}
	s.Pub.To(r.Context(), []string{userID(r)}, "notification.new", n)
	s.queuePush(r.Context(), []string{userID(r)}, "SCP Talk", "คุณมีการแจ้งเตือนใหม่", fields)
	writeJSON(w, 201, map[string]string{"notificationId": n.ID})
	return nil
}

// App credentials authenticate only Notify endpoints; never a staff session.
func (s *Server) notifyAppAuth(r *http.Request) (*notifyApp, error) {
	if !s.limiter.allow("notify-ip:"+s.clientIP(r), 600) {
		return nil, errf(429, "rate_limited", "ส่งคำขอถี่เกินไป กรุณาลองใหม่ภายหลัง")
	}
	header := r.Header.Get("Authorization")
	if !strings.HasPrefix(header, "Bearer scpn_") || len(header) > 256 {
		return nil, errUnauthorized
	}
	var a notifyApp
	err := s.DB.QueryRow(r.Context(), `SELECT id,org_id,name,origin FROM notify_apps WHERE token_hash=? AND revoked_at IS NULL`, auth.HashToken(strings.TrimPrefix(header, "Bearer "))).Scan(&a.ID, &a.OrgID, &a.Name, &a.Origin)
	if err == sql.ErrNoRows {
		return nil, errUnauthorized
	}
	if err != nil {
		return nil, err
	}
	if !s.msgLimiter.allow("notify:"+a.ID, 120) {
		return nil, errf(429, "rate_limited", "ส่งคำขอถี่เกินไป กรุณาลองใหม่ภายหลัง")
	}
	return &a, nil
}

func (s *Server) createNotifyConnection(w http.ResponseWriter, r *http.Request) error {
	a, err := s.notifyAppAuth(r)
	if err != nil {
		return err
	}
	var in struct {
		ExternalID string `json:"externalId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	in.ExternalID = strings.TrimSpace(in.ExternalID)
	if in.ExternalID == "" || len(in.ExternalID) > 200 {
		return badRequest("externalId ต้องมี 1–200 ไบต์")
	}
	code, hash, err := auth.NewRefreshToken()
	if err != nil {
		return err
	}
	id, expires := newID(), time.Now().Add(10*time.Minute).UnixMilli()
	_, err = s.DB.Exec(r.Context(), `INSERT INTO notify_connections (id,app_id,external_id,code_hash,expires_at) VALUES (?,?,?,?,?)`, id, a.ID, in.ExternalID, hash, expires)
	if err != nil {
		return err
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 201, map[string]any{"id": id, "connectUrl": strings.TrimRight(s.Cfg.PublicURL, "/") + "/notify/connect/" + code, "expiresAt": expires})
	return nil
}

func (s *Server) notifyConnectionStatus(w http.ResponseWriter, r *http.Request) error {
	a, err := s.notifyAppAuth(r)
	if err != nil {
		return err
	}
	var external string
	var expires int64
	var used sql.NullInt64
	var sub sql.NullString
	err = s.DB.QueryRow(r.Context(), `SELECT external_id,expires_at,used_at,subscription_id FROM notify_connections WHERE id=? AND app_id=?`, r.PathValue("id"), a.ID).Scan(&external, &expires, &used, &sub)
	if err != nil {
		return err
	}
	state := "pending"
	recipient := ""
	if used.Valid {
		state = "revoked"
		var count int
		if err := s.DB.QueryRow(r.Context(), `SELECT COUNT(*) FROM notify_subscriptions WHERE id=? AND app_id=? AND revoked_at IS NULL`, sub.String, a.ID).Scan(&count); err != nil {
			return err
		}
		if count > 0 {
			state = "connected"
			recipient = sub.String
		}
	} else if expires <= now() {
		state = "expired"
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, map[string]any{"status": state, "externalId": external, "recipientId": recipient})
	return nil
}

func (s *Server) inspectNotifyConnection(w http.ResponseWriter, r *http.Request) error {
	var org, name, origin, external string
	err := s.DB.QueryRow(r.Context(), `SELECT a.org_id,a.name,a.origin,c.external_id FROM notify_connections c JOIN notify_apps a ON a.id=c.app_id WHERE c.code_hash=? AND c.used_at IS NULL AND c.expires_at>? AND a.revoked_at IS NULL`, auth.HashToken(r.PathValue("code")), now()).Scan(&org, &name, &origin, &external)
	if err != nil {
		return err
	}
	if _, err := s.requireOrg(r, org, "member"); err != nil {
		return err
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, map[string]string{"name": name, "origin": origin, "externalId": external})
	return nil
}

func (s *Server) approveNotifyConnection(w http.ResponseWriter, r *http.Request) error {
	var app, org, external, cid string
	err := s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		claimed, err := tx.Exec(r.Context(), `UPDATE notify_connections SET used_at=? WHERE code_hash=? AND used_at IS NULL AND expires_at>?`, now(), auth.HashToken(r.PathValue("code")), now())
		if err != nil {
			return err
		}
		if n, _ := claimed.RowsAffected(); n != 1 {
			return errNotFound
		}
		err = tx.QueryRow(r.Context(), `SELECT c.id,c.app_id,c.external_id,a.org_id FROM notify_connections c JOIN notify_apps a ON a.id=c.app_id WHERE c.code_hash=? AND a.revoked_at IS NULL`, auth.HashToken(r.PathValue("code"))).Scan(&cid, &app, &external, &org)
		if err != nil {
			return err
		}
		role, err := orgRole(r.Context(), tx, org, userID(r))
		if err != nil {
			return err
		}
		if role == "" {
			return errNotFound
		}
		// A fresh recipient ID prevents an old connection-status link becoming
		// a handle to a later re-link to another person.
		sub := newID()
		if _, err := tx.Exec(r.Context(), `UPDATE notify_subscriptions SET revoked_at=? WHERE app_id=? AND external_id=? AND revoked_at IS NULL`, now(), app, external); err != nil {
			return err
		}
		if _, err := tx.Exec(r.Context(), `INSERT INTO notify_subscriptions (id,app_id,external_id,user_id,created_at) VALUES (?,?,?,?,?)`, sub, app, external, userID(r), now()); err != nil {
			return err
		}
		if _, err := tx.Exec(r.Context(), `UPDATE notify_connections SET subscription_id=? WHERE id=?`, sub, cid); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, org, "notify.subscribe", app, "")
	w.WriteHeader(204)
	return nil
}

func (s *Server) listNotifySubscriptions(w http.ResponseWriter, r *http.Request) error {
	rows, err := s.DB.Query(r.Context(), `SELECT s.id,a.name,a.origin,s.created_at FROM notify_subscriptions s JOIN notify_apps a ON a.id=s.app_id JOIN org_members m ON m.org_id=a.org_id AND m.user_id=s.user_id AND m.status='active' WHERE s.user_id=? AND s.revoked_at IS NULL AND a.revoked_at IS NULL ORDER BY s.created_at DESC`, userID(r))
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, name, origin string
		var at int64
		if err := rows.Scan(&id, &name, &origin, &at); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "name": name, "origin": origin, "createdAt": at})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

func (s *Server) revokeNotifySubscription(w http.ResponseWriter, r *http.Request) error {
	res, err := s.DB.Exec(r.Context(), `UPDATE notify_subscriptions SET revoked_at=? WHERE id=? AND user_id=? AND revoked_at IS NULL`, now(), r.PathValue("id"), userID(r))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return errNotFound
	}
	w.WriteHeader(204)
	return nil
}

func (s *Server) sendExternalNotification(w http.ResponseWriter, r *http.Request) error {
	a, err := s.notifyAppAuth(r)
	if err != nil {
		return err
	}
	var in struct {
		RecipientID string `json:"recipientId"`
		EventID     string `json:"eventId"`
		Title       string `json:"title"`
		Body        string `json:"body"`
		URL         string `json:"url"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	in.Title = strings.TrimSpace(in.Title)
	in.EventID = strings.TrimSpace(in.EventID)
	if in.EventID == "" || len(in.EventID) > 200 || in.Title == "" || utf8.RuneCountInString(in.Title) > 120 || utf8.RuneCountInString(in.Body) > 4000 {
		return badRequest("ต้องมี eventId และหัวข้อไม่เกิน 120 ตัวอักษร เนื้อหาไม่เกิน 4000 ตัวอักษร")
	}
	if in.URL != "" {
		u, err := url.Parse(in.URL)
		if err != nil || len(in.URL) > 2048 || u.Scheme != "https" || u.User != nil || u.Opaque != "" || "https://"+strings.ToLower(u.Host) != a.Origin {
			return badRequest("ลิงก์ต้องอยู่ในโดเมนเว็บไซต์ที่ลงทะเบียนไว้")
		}
	}
	encoded, _ := json.Marshal(in)
	fingerprint := auth.HashToken(string(encoded))
	data := map[string]string{"notifyAppId": a.ID, "externalUrl": in.URL, "link": "/notify"}
	raw, _ := json.Marshal(data)
	n := notificationDTO{ID: newID(), Type: "notify.external", Title: a.Name + " · " + in.Title, Body: in.Body, Data: raw, CreatedAt: now()}
	uid := ""
	duplicate := false
	var botMessage *messageDTO
	err = s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		locked, err := tx.Exec(r.Context(), `UPDATE notify_subscriptions SET created_at=created_at WHERE id=? AND app_id=? AND revoked_at IS NULL`, in.RecipientID, a.ID)
		if err != nil {
			return err
		}
		if n, _ := locked.RowsAffected(); n != 1 {
			return errNotFound
		}
		if err := tx.QueryRow(r.Context(), `SELECT sub.user_id FROM notify_subscriptions sub JOIN org_members m ON m.org_id=? AND m.user_id=sub.user_id AND m.status='active' JOIN users u ON u.id=sub.user_id AND u.disabled=FALSE JOIN notify_apps a ON a.id=sub.app_id AND a.revoked_at IS NULL WHERE sub.id=? AND sub.app_id=? AND sub.revoked_at IS NULL`, a.OrgID, in.RecipientID, a.ID).Scan(&uid); err != nil {
			return err
		}
		var oldID, oldHash string
		err = tx.QueryRow(r.Context(), `SELECT notification_id,payload_hash FROM notify_deliveries WHERE app_id=? AND subscription_id=? AND event_id=?`, a.ID, in.RecipientID, in.EventID).Scan(&oldID, &oldHash)
		if err == nil {
			if oldHash != fingerprint {
				return errf(409, "event_conflict", "eventId เดิมมีข้อความต่างกัน")
			}
			n.ID = oldID
			duplicate = true
			return nil
		}
		if err != sql.ErrNoRows {
			return err
		}
		// Prefer the dedicated chat bot room for this notify app (e.g. Refer / IPD / Billing) first;
		// only fall back to mirroring into น้องชมพู (AI) if no enabled chat bot exists for this app.
		botMessage, err = s.mirrorNotifyToBot(r.Context(), tx, a.ID, uid, in.Title+"\n\n"+in.Body, in.URL)
		if err == nil && botMessage == nil {
			assistantText := a.Name + " · " + in.Title + "\n\n" + in.Body
			if in.URL != "" {
				assistantText += "\n\nดูรายละเอียด: " + in.URL
			}
			botMessage, err = s.mirrorNotifyToAssistant(r.Context(), tx, a.ID, uid, assistantText)
		}
		if err != nil {
			return err
		}
		if botMessage != nil {
			data["conversationId"] = botMessage.ConversationID
			data["link"] = "/chats/" + botMessage.ConversationID
			raw, _ = json.Marshal(data)
			n.Data = raw
		}
		if _, err := tx.Exec(r.Context(), `INSERT INTO notifications (id,user_id,type,title,body,data,created_at) VALUES (?,?,?,?,?,?,?)`, n.ID, uid, n.Type, n.Title, n.Body, string(raw), n.CreatedAt); err != nil {
			return err
		}
		var botID any
		if botMessage != nil {
			botID = botMessage.ID
		}
		_, err = tx.Exec(r.Context(), `INSERT INTO notify_deliveries (id,app_id,subscription_id,event_id,payload_hash,notification_id,created_at,bot_message_id) VALUES (?,?,?,?,?,?,?,?)`, newID(), a.ID, in.RecipientID, in.EventID, fingerprint, n.ID, n.CreatedAt, botID)
		return err
	})
	if err != nil {
		return err
	}
	if !duplicate {
		if botMessage != nil {
			s.Pub.To(r.Context(), []string{uid}, "message.new", botMessage)
			s.Pub.To(r.Context(), []string{uid}, "conversation.updated", map[string]string{"conversationId": botMessage.ConversationID})
		}
		s.Pub.To(r.Context(), []string{uid}, "notification.new", n)
		pushFields := map[string]string{"link": data["link"]}
		if botMessage != nil {
			pushFields["conversationId"] = botMessage.ConversationID
		}
		s.queuePush(r.Context(), []string{uid}, "SCP Talk", "คุณมีการแจ้งเตือนใหม่", pushFields)
	}
	// Accepted means persisted in the SCP Talk inbox, not delivered to a phone.
	writeJSON(w, 202, map[string]any{"notificationId": n.ID, "duplicate": duplicate, "status": "accepted"})
	return nil
}
