package api

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"scptalk/server/internal/db"
)

type fileDTO struct {
	ID    string  `json:"id"`
	Name  string  `json:"name"`
	Mime  string  `json:"mime"`
	Size  int64   `json:"size"`
	Thumb *string `json:"thumbId,omitempty"`
}

type messageDTO struct {
	ID             string        `json:"id"`
	ConversationID string        `json:"conversationId"`
	Seq            int64         `json:"seq"`
	SenderID       *string       `json:"senderId"`
	SenderName     string        `json:"senderName"`
	ClientMsgID    *string       `json:"clientMsgId"`
	Type           string        `json:"type"`
	Body           string        `json:"body"`
	File           *fileDTO      `json:"file"`
	ReplyTo        *string       `json:"replyTo"`
	CreatedAt      int64         `json:"createdAt"`
	Recalled       bool          `json:"recalled"`
	Ding           bool          `json:"ding"`
	ForwardedFrom  string        `json:"forwardedFrom"`
	ExpiresAt      *int64        `json:"expiresAt"`
	EditedAt       *int64        `json:"editedAt"`
	Mentions       []string      `json:"mentions"` // user ids, or "all"
	Reactions      []reactionDTO `json:"reactions,omitempty"`
	PollID         *string       `json:"pollId,omitempty"` // a poll shown by this message
	BotActions     []botAction   `json:"botActions,omitempty"`
}

type convDTO struct {
	ID               string       `json:"id"`
	Type             string       `json:"type"`
	OrgID            *string      `json:"orgId"`
	Name             string       `json:"name"`
	PeerID           *string      `json:"peerId,omitempty"`
	PeerAvatarID     *string      `json:"peerAvatarFileId,omitempty"`
	LastSeq          int64        `json:"lastSeq"`
	LastReadSeq      int64        `json:"lastReadSeq"`
	Unread           int64        `json:"unread"`
	Muted            bool         `json:"muted"`
	MyRole           string       `json:"myRole"`
	MemberCount      int          `json:"memberCount"`
	UpdatedAt        int64        `json:"updatedAt"`
	LastMessage      *messageDTO  `json:"lastMessage"`
	Members          []convMember `json:"members,omitempty"`
	Secret           bool         `json:"secret"`
	RetentionSeconds int          `json:"retentionSeconds"`
	Bot              *botDTO      `json:"bot,omitempty"`
	Assistant        bool         `json:"assistant,omitempty"` // a private room with น้องชมพู
}

type convMember struct {
	UserID      string  `json:"userId"`
	DisplayName string  `json:"displayName"`
	Role        string  `json:"role"`
	LastReadSeq int64   `json:"lastReadSeq"`
	Online      bool    `json:"online"`
	AvatarID    *string `json:"avatarFileId,omitempty"`
}

const messageCols = `m.id, m.conversation_id, m.seq, m.sender_id, COALESCE(u.display_name, ''), m.client_msg_id, m.type, m.body, m.reply_to, m.created_at, m.recalled_at, f.id, f.name, f.mime, f.size, m.ding, m.forwarded_from, m.expires_at, m.edited_at, m.mentions, m.sticker, m.poll_id, f.thumb_file_id, m.bot_actions`
const messageFrom = ` FROM messages m LEFT JOIN users u ON u.id = m.sender_id LEFT JOIN files f ON f.id = m.file_id `

type scanner interface{ Scan(dest ...any) error }

func scanMessage(sc scanner) (*messageDTO, error) {
	m := &messageDTO{}
	var sender, client, reply, fid, fname, fmime sql.NullString
	var recalled, fsize sql.NullInt64
	var expires, edited sql.NullInt64
	var mentions, sticker string
	var poll, thumb sql.NullString
	var botActions string
	if err := sc.Scan(&m.ID, &m.ConversationID, &m.Seq, &sender, &m.SenderName, &client, &m.Type, &m.Body, &reply, &m.CreatedAt, &recalled, &fid, &fname, &fmime, &fsize, &m.Ding, &m.ForwardedFrom, &expires, &edited, &mentions, &sticker, &poll, &thumb, &botActions); err != nil {
		return nil, err
	}
	if sticker != "" {
		m.Type = "sticker"
		if !recalled.Valid {
			m.Body = sticker
		}
	}
	if edited.Valid {
		m.EditedAt = &edited.Int64
	}
	if poll.Valid {
		m.PollID = &poll.String
	}
	m.Mentions = []string{}
	if mentions != "" {
		m.Mentions = strings.Split(mentions, ",")
	}
	if sender.Valid {
		m.SenderID = &sender.String
	}
	if client.Valid {
		m.ClientMsgID = &client.String
	}
	if reply.Valid {
		m.ReplyTo = &reply.String
	}
	m.Recalled = recalled.Valid
	if !m.Recalled && botActions != "" {
		if err := json.Unmarshal([]byte(botActions), &m.BotActions); err != nil {
			return nil, err
		}
	}
	if expires.Valid {
		m.ExpiresAt = &expires.Int64
		if expires.Int64 <= now() {
			m.Recalled = true
			m.Body = ""
		}
	}
	if fid.Valid && !m.Recalled {
		m.File = &fileDTO{ID: fid.String, Name: fname.String, Mime: fmime.String, Size: fsize.Int64}
		if thumb.Valid {
			m.File.Thumb = &thumb.String
		}
	}
	return m, nil
}

// convMembership returns the caller's role in an active membership, or errNotFound.
func convMembership(ctx context.Context, q db.Querier, convID, uid string) (string, string, error) {
	var role, typ string
	err := q.QueryRow(ctx, `SELECT cm.role, c.type FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id
		WHERE cm.conversation_id = ? AND cm.user_id = ? AND cm.left_at IS NULL
		AND NOT EXISTS (SELECT 1 FROM bot_rooms br JOIN chat_bots b ON b.id=br.bot_id WHERE br.conversation_id=c.id AND NOT EXISTS (SELECT 1 FROM org_members om WHERE om.org_id=b.org_id AND om.user_id=cm.user_id AND om.status='active'))`, convID, uid).Scan(&role, &typ)
	if err == sql.ErrNoRows {
		return "", "", errNotFound
	}
	return role, typ, err
}

func activeMembers(ctx context.Context, q db.Querier, convID string) ([]string, error) {
	return queryStrings(ctx, q, `SELECT user_id FROM conversation_members WHERE conversation_id = ? AND left_at IS NULL`, convID)
}

func (s *Server) loadConversation(ctx context.Context, q db.Querier, convID, uid string, withMembers bool) (*convDTO, error) {
	if _, _, err := convMembership(ctx, q, convID, uid); err != nil {
		return nil, err
	}
	c := &convDTO{}
	var org sql.NullString
	err := q.QueryRow(ctx, `SELECT c.id, c.type, c.org_id, c.name, c.last_seq, c.updated_at, m.last_read_seq, m.muted, m.role,
		(SELECT COUNT(*) FROM conversation_members x WHERE x.conversation_id = c.id AND x.left_at IS NULL)
		FROM conversations c JOIN conversation_members m ON m.conversation_id = c.id AND m.user_id = ? AND m.left_at IS NULL WHERE c.id = ?`, uid, convID).
		Scan(&c.ID, &c.Type, &org, &c.Name, &c.LastSeq, &c.UpdatedAt, &c.LastReadSeq, &c.Muted, &c.MyRole, &c.MemberCount)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil, errNotFound
		}
		return nil, err
	}
	if org.Valid {
		c.OrgID = &org.String
	}
	c.Unread = max(c.LastSeq-c.LastReadSeq, 0)
	if err := q.QueryRow(ctx, `SELECT secret,retention_seconds FROM conversations WHERE id = ?`, convID).Scan(&c.Secret, &c.RetentionSeconds); err != nil {
		return nil, err
	}
	if c.LastSeq > 0 {
		row := q.QueryRow(ctx, `SELECT `+messageCols+messageFrom+` WHERE m.conversation_id = ? AND m.seq = ?`, convID, c.LastSeq)
		if m, err := scanMessage(row); err == nil {
			c.LastMessage = m
		} else if err != sql.ErrNoRows {
			return nil, err
		}
	}
	if c.Type == "direct" || withMembers {
		rows, err := q.Query(ctx, `SELECT u.id, u.display_name, cm.role, cm.last_read_seq, u.avatar_file_id FROM conversation_members cm JOIN users u ON u.id = cm.user_id
			WHERE cm.conversation_id = ? AND cm.left_at IS NULL ORDER BY cm.joined_at`, convID)
		if err != nil {
			return nil, err
		}
		var members []convMember
		for rows.Next() {
			var m convMember
			var avatar sql.NullString
			if err := rows.Scan(&m.UserID, &m.DisplayName, &m.Role, &m.LastReadSeq, &avatar); err != nil {
				rows.Close()
				return nil, err
			}
			if avatar.Valid {
				m.AvatarID = &avatar.String
			}
			if s.Hub != nil {
				m.Online = s.Hub.IsOnline(m.UserID)
			}
			members = append(members, m)
		}
		rows.Close()
		if c.Type == "direct" {
			for _, m := range members {
				if m.UserID != uid {
					id := m.UserID
					c.PeerID = &id
					c.PeerAvatarID = m.AvatarID
					c.Name = m.DisplayName
				}
			}
		}
		if withMembers {
			c.Members = members
		}
	}
	c.Bot, err = s.conversationBot(ctx, q, convID)
	if err != nil {
		return nil, err
	}
	c.Assistant = s.isAssistantRoom(ctx, q, convID)
	return c, nil
}

func (s *Server) listConversations(w http.ResponseWriter, r *http.Request) error {
	out, err := s.myConversations(r.Context(), userID(r))
	if err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

// myConversations is the chat list: the same as loadConversation for each of
// my chats, read in three queries instead of three or four per chat.
func (s *Server) myConversations(ctx context.Context, uid string) ([]*convDTO, error) {
	rows, err := s.DB.Query(ctx, `SELECT c.id, c.type, c.org_id, c.name, c.last_seq, c.updated_at, m.last_read_seq, m.muted, m.role, c.secret, c.retention_seconds,
		(SELECT COUNT(*) FROM conversation_members x WHERE x.conversation_id = c.id AND x.left_at IS NULL)
		FROM conversation_members m JOIN conversations c ON c.id = m.conversation_id
		WHERE m.user_id = ? AND m.left_at IS NULL
		AND NOT EXISTS (SELECT 1 FROM bot_rooms br JOIN chat_bots b ON b.id=br.bot_id WHERE br.conversation_id=c.id AND NOT EXISTS (SELECT 1 FROM org_members om WHERE om.org_id=b.org_id AND om.user_id=m.user_id AND om.status='active')) ORDER BY c.updated_at DESC LIMIT 500`, uid)
	if err != nil {
		return nil, err
	}
	out := []*convDTO{}
	byID := map[string]*convDTO{}
	for rows.Next() {
		c := &convDTO{}
		var org sql.NullString
		if err := rows.Scan(&c.ID, &c.Type, &org, &c.Name, &c.LastSeq, &c.UpdatedAt, &c.LastReadSeq, &c.Muted, &c.MyRole, &c.Secret, &c.RetentionSeconds, &c.MemberCount); err != nil {
			rows.Close()
			return nil, err
		}
		if org.Valid {
			c.OrgID = &org.String
		}
		c.Unread = max(c.LastSeq-c.LastReadSeq, 0)
		out = append(out, c)
		byID[c.ID] = c
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return out, nil
	}
	// The last message of each chat.
	rows, err = s.DB.Query(ctx, `SELECT `+messageCols+messageFrom+`
		JOIN conversations lc ON lc.id = m.conversation_id AND lc.last_seq = m.seq
		JOIN conversation_members me ON me.conversation_id = m.conversation_id AND me.user_id = ? AND me.left_at IS NULL`, uid)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		m, err := scanMessage(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		if c := byID[m.ConversationID]; c != nil {
			c.LastMessage = m
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// The other person in each direct chat.
	rows, err = s.DB.Query(ctx, `SELECT cm.conversation_id, u.id, u.display_name, u.avatar_file_id FROM conversation_members cm
		JOIN users u ON u.id = cm.user_id
		JOIN conversations c ON c.id = cm.conversation_id AND c.type = 'direct'
		JOIN conversation_members me ON me.conversation_id = cm.conversation_id AND me.user_id = ? AND me.left_at IS NULL
		WHERE cm.user_id <> ? AND cm.left_at IS NULL`, uid, uid)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var convID, peer, name string
		var avatar sql.NullString
		if err := rows.Scan(&convID, &peer, &name, &avatar); err != nil {
			rows.Close()
			return nil, err
		}
		if c := byID[convID]; c != nil {
			c.PeerID, c.Name = &peer, name
			if avatar.Valid {
				a := avatar.String
				c.PeerAvatarID = &a
			}
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	botRows, err := s.DB.Query(ctx, `SELECT `+botCols+botFrom+` JOIN bot_rooms br ON br.bot_id=b.id WHERE br.user_id=?`, uid)
	if err != nil {
		return nil, err
	}
	defer botRows.Close()
	for botRows.Next() {
		b, err := scanBot(botRows)
		if err != nil {
			return nil, err
		}
		for _, c := range out {
			if c.PeerID != nil && *c.PeerID == b.UserID {
				c.Bot = b
			}
		}
	}
	return out, botRows.Err()
}

func (s *Server) getConversation(w http.ResponseWriter, r *http.Request) error {
	c, err := s.loadConversation(r.Context(), s.DB, r.PathValue("id"), userID(r), true)
	if err != nil {
		return err
	}
	writeJSON(w, 200, c)
	return nil
}

func (s *Server) shareOrg(ctx context.Context, a, b string) (bool, error) {
	var n int
	err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM org_members x JOIN org_members y ON x.org_id = y.org_id
		WHERE x.user_id = ? AND y.user_id = ? AND x.status = 'active' AND y.status = 'active'`, a, b).Scan(&n)
	return n > 0, err
}

func (s *Server) openDirect(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		UserID string `json:"userId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	me := userID(r)
	if in.UserID == "" || in.UserID == me {
		return badRequest("ผู้รับไม่ถูกต้อง")
	}
	ctx := r.Context()
	ok, err := s.shareOrg(ctx, me, in.UserID)
	if err != nil {
		return err
	}
	if !ok {
		return errf(403, "forbidden", "ส่งข้อความได้เฉพาะผู้ที่อยู่ในองค์กรเดียวกัน")
	}
	pair := []string{me, in.UserID}
	sort.Strings(pair)
	key := strings.Join(pair, "|")
	var convID string
	err = s.DB.QueryRow(ctx, `SELECT id FROM conversations WHERE direct_key = ?`, key).Scan(&convID)
	status := 200
	if err == sql.ErrNoRows {
		convID = newID()
		err = s.DB.InTx(ctx, func(tx *db.Tx) error {
			t := now()
			if _, err := tx.Exec(ctx, `INSERT INTO conversations (id, type, direct_key, created_by, created_at, updated_at) VALUES (?, 'direct', ?, ?, ?, ?)`, convID, key, me, t, t); err != nil {
				return err
			}
			for _, u := range pair {
				if _, err := tx.Exec(ctx, `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`, convID, u, t); err != nil {
					return err
				}
			}
			return nil
		})
		if db.IsUniqueViolation(err) {
			err = s.DB.QueryRow(ctx, `SELECT id FROM conversations WHERE direct_key = ?`, key).Scan(&convID)
		} else if err == nil {
			status = 201
		}
	}
	if err != nil {
		return err
	}
	// A direct chat is never "left"; re-activate if a previous org removal detached it.
	if _, err := s.DB.Exec(ctx, `UPDATE conversation_members SET left_at = NULL WHERE conversation_id = ? AND left_at IS NOT NULL`, convID); err != nil {
		return err
	}
	c, err := s.loadConversation(ctx, s.DB, convID, me, true)
	if err != nil {
		return err
	}
	writeJSON(w, status, c)
	return nil
}

// validateOrgUsers ensures every id is an active member of org.
func (s *Server) validateOrgUsers(ctx context.Context, q db.Querier, orgID string, ids []string) error {
	for _, id := range ids {
		role, err := orgRole(ctx, q, orgID, id)
		if err != nil {
			return err
		}
		if role == "" {
			return badRequest("มีผู้ใช้ที่ไม่ได้อยู่ในองค์กรนี้")
		}
	}
	return nil
}

func uniq(ids []string, exclude string) []string {
	seen := map[string]bool{exclude: true}
	var out []string
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id != "" && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

func (s *Server) displayNames(ctx context.Context, ids []string) string {
	var names []string
	for _, id := range ids {
		var n string
		if s.DB.QueryRow(ctx, `SELECT display_name FROM users WHERE id = ?`, id).Scan(&n) == nil {
			names = append(names, n)
		}
	}
	return strings.Join(names, ", ")
}

func (s *Server) createGroup(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID            string   `json:"orgId"`
		Name             string   `json:"name"`
		MemberIDs        []string `json:"memberIds"`
		Secret           bool     `json:"secret"`
		RetentionSeconds int      `json:"retentionSeconds"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, in.OrgID, "member"); err != nil {
		return err
	}
	me := userID(r)
	members := uniq(in.MemberIDs, me)
	if len(members) == 0 {
		return badRequest("กรุณาเลือกสมาชิกอย่างน้อย 1 คน")
	}
	if len(members) > 1000 {
		return badRequest("สมาชิกเกิน 1,000 คน")
	}
	in.Name = clip(in.Name, 80)
	if in.Secret && in.RetentionSeconds == 0 {
		in.RetentionSeconds = 86400
	}
	if in.RetentionSeconds != 0 && (in.RetentionSeconds < 60 || in.RetentionSeconds > 604800) {
		return badRequest("เวลาลบอัตโนมัติต้องอยู่ระหว่าง 1 นาทีถึง 7 วัน")
	}
	ctx := r.Context()
	if err := s.validateOrgUsers(ctx, s.DB, in.OrgID, members); err != nil {
		return err
	}
	if in.Name == "" {
		in.Name = clip(s.displayNames(ctx, append([]string{me}, members...)), 80)
	}
	convID := newID()
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		t := now()
		if _, err := tx.Exec(ctx, `INSERT INTO conversations (id, type, org_id, name, created_by, created_at, updated_at,secret,retention_seconds) VALUES (?, 'group', ?, ?, ?, ?, ?, ?, ?)`, convID, in.OrgID, in.Name, me, t, t, in.Secret, in.RetentionSeconds); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`, convID, me, t); err != nil {
			return err
		}
		for _, u := range members {
			if _, err := tx.Exec(ctx, `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`, convID, u, t); err != nil {
				return err
			}
		}
		s.audit(ctx, tx, r, in.OrgID, "group.create", convID, in.Name)
		return nil
	})
	if err != nil {
		return err
	}
	meName := s.displayNames(ctx, []string{me})
	s.systemMessage(ctx, convID, meName+" สร้างกลุ่ม \""+in.Name+"\"")
	s.notify(ctx, members, "group.added", "คุณถูกเพิ่มเข้ากลุ่ม", meName+" เพิ่มคุณเข้ากลุ่ม \""+in.Name+"\"", map[string]string{"conversationId": convID})
	s.Pub.To(ctx, append(members, me), "conversation.updated", map[string]string{"conversationId": convID})
	c, err := s.loadConversation(ctx, s.DB, convID, me, true)
	if err != nil {
		return err
	}
	writeJSON(w, 201, c)
	return nil
}

func (s *Server) updateConversation(w http.ResponseWriter, r *http.Request) error {
	convID := r.PathValue("id")
	role, typ, err := convMembership(r.Context(), s.DB, convID, userID(r))
	if err != nil {
		return err
	}
	if typ != "group" {
		return badRequest("แก้ไขได้เฉพาะแชตกลุ่ม")
	}
	if roleRank[role] < roleRank["admin"] {
		return errf(403, "forbidden", "เฉพาะเจ้าของหรือผู้ดูแลกลุ่มเท่านั้น")
	}
	var in struct {
		Name string `json:"name"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	in.Name = clip(in.Name, 80)
	if in.Name == "" {
		return badRequest("กรุณาระบุชื่อกลุ่ม")
	}
	ctx := r.Context()
	if _, err := s.DB.Exec(ctx, `UPDATE conversations SET name = ?, updated_at = ? WHERE id = ?`, in.Name, now(), convID); err != nil {
		return err
	}
	s.systemMessage(ctx, convID, s.displayNames(ctx, []string{userID(r)})+" เปลี่ยนชื่อกลุ่มเป็น \""+in.Name+"\"")
	members, _ := activeMembers(ctx, s.DB, convID)
	s.Pub.To(ctx, members, "conversation.updated", map[string]string{"conversationId": convID})
	return s.getConversation(w, r)
}

func (s *Server) addConvMembers(w http.ResponseWriter, r *http.Request) error {
	convID := r.PathValue("id")
	ctx := r.Context()
	_, typ, err := convMembership(ctx, s.DB, convID, userID(r))
	if err != nil {
		return err
	}
	if typ != "group" {
		return badRequest("เพิ่มสมาชิกได้เฉพาะแชตกลุ่ม")
	}
	var in struct {
		UserIDs []string `json:"userIds"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ids := uniq(in.UserIDs, userID(r))
	if len(ids) == 0 {
		return badRequest("กรุณาเลือกสมาชิก")
	}
	var orgID, name string
	var lastSeq int64
	if err := s.DB.QueryRow(ctx, `SELECT org_id, name, last_seq FROM conversations WHERE id = ?`, convID).Scan(&orgID, &name, &lastSeq); err != nil {
		return err
	}
	if err := s.validateOrgUsers(ctx, s.DB, orgID, ids); err != nil {
		return err
	}
	var added []string
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		for _, u := range ids {
			var left sql.NullInt64
			err := tx.QueryRow(ctx, `SELECT left_at FROM conversation_members WHERE conversation_id = ? AND user_id = ?`, convID, u).Scan(&left)
			switch {
			case err == sql.ErrNoRows:
				if _, err := tx.Exec(ctx, `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at, last_read_seq) VALUES (?, ?, 'member', ?, ?)`, convID, u, now(), lastSeq); err != nil {
					return err
				}
				added = append(added, u)
			case err != nil:
				return err
			case left.Valid:
				if _, err := tx.Exec(ctx, `UPDATE conversation_members SET left_at = NULL, role = 'member', joined_at = ?, last_read_seq = ? WHERE conversation_id = ? AND user_id = ?`, now(), lastSeq, convID, u); err != nil {
					return err
				}
				added = append(added, u)
			}
		}
		s.audit(ctx, tx, r, orgID, "group.members_added", convID, strings.Join(added, ","))
		return nil
	})
	if err != nil {
		return err
	}
	if len(added) > 0 {
		meName := s.displayNames(ctx, []string{userID(r)})
		s.systemMessage(ctx, convID, meName+" เพิ่ม "+s.displayNames(ctx, added)+" เข้ากลุ่ม")
		s.notify(ctx, added, "group.added", "คุณถูกเพิ่มเข้ากลุ่ม", meName+" เพิ่มคุณเข้ากลุ่ม \""+name+"\"", map[string]string{"conversationId": convID})
		members, _ := activeMembers(ctx, s.DB, convID)
		s.Pub.To(ctx, members, "conversation.updated", map[string]string{"conversationId": convID})
	}
	return s.getConversation(w, r)
}

func (s *Server) removeConvMember(w http.ResponseWriter, r *http.Request) error {
	convID, target := r.PathValue("id"), r.PathValue("uid")
	ctx := r.Context()
	me := userID(r)
	myRole, typ, err := convMembership(ctx, s.DB, convID, me)
	if err != nil {
		return err
	}
	if typ != "group" {
		return badRequest("ใช้ได้เฉพาะแชตกลุ่ม")
	}
	targetRole, _, err := convMembership(ctx, s.DB, convID, target)
	if err != nil {
		return err
	}
	if target != me && roleRank[myRole] <= roleRank[targetRole] {
		return errf(403, "forbidden", "เฉพาะเจ้าของหรือผู้ดูแลกลุ่มเท่านั้นที่นำสมาชิกออกได้")
	}
	if target != me && roleRank[myRole] < roleRank["admin"] {
		return errForbidden
	}
	var orgID string
	_ = s.DB.QueryRow(ctx, `SELECT org_id FROM conversations WHERE id = ?`, convID).Scan(&orgID)
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		// auto = FALSE: an auto group's sync does not put back someone who left or was taken out.
		if _, err := tx.Exec(ctx, `UPDATE conversation_members SET left_at = ?, auto = FALSE WHERE conversation_id = ? AND user_id = ?`, now(), convID, target); err != nil {
			return err
		}
		if targetRole == "owner" {
			// Hand ownership to the longest-standing admin, else member.
			var next string
			err := tx.QueryRow(ctx, `SELECT user_id FROM conversation_members WHERE conversation_id = ? AND left_at IS NULL
				ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, joined_at LIMIT 1`, convID).Scan(&next)
			if err == nil {
				if _, err := tx.Exec(ctx, `UPDATE conversation_members SET role = 'owner' WHERE conversation_id = ? AND user_id = ?`, convID, next); err != nil {
					return err
				}
			} else if err != sql.ErrNoRows {
				return err
			}
		}
		action := "group.member_removed"
		if target == me {
			action = "group.leave"
		}
		s.audit(ctx, tx, r, orgID, action, convID, target)
		return nil
	})
	if err != nil {
		return err
	}
	if target == me {
		s.systemMessage(ctx, convID, s.displayNames(ctx, []string{me})+" ออกจากกลุ่ม")
	} else {
		s.systemMessage(ctx, convID, s.displayNames(ctx, []string{me})+" นำ "+s.displayNames(ctx, []string{target})+" ออกจากกลุ่ม")
	}
	s.Pub.To(ctx, []string{target}, "conversation.removed", map[string]string{"conversationId": convID})
	members, _ := activeMembers(ctx, s.DB, convID)
	s.Pub.To(ctx, members, "conversation.updated", map[string]string{"conversationId": convID})
	w.WriteHeader(204)
	return nil
}

func (s *Server) updateConvMember(w http.ResponseWriter, r *http.Request) error {
	convID, target := r.PathValue("id"), r.PathValue("uid")
	ctx := r.Context()
	myRole, typ, err := convMembership(ctx, s.DB, convID, userID(r))
	if err != nil {
		return err
	}
	if typ != "group" || myRole != "owner" {
		return errf(403, "forbidden", "เฉพาะเจ้าของกลุ่มเท่านั้น")
	}
	var in struct {
		Role string `json:"role"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.Role != "admin" && in.Role != "member" && in.Role != "owner" {
		return badRequest("บทบาทไม่ถูกต้อง")
	}
	if target == userID(r) {
		return badRequest("ไม่สามารถเปลี่ยนบทบาทของตนเองได้")
	}
	if _, _, err := convMembership(ctx, s.DB, convID, target); err != nil {
		return err
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if in.Role == "owner" {
			if _, err := tx.Exec(ctx, `UPDATE conversation_members SET role = 'admin' WHERE conversation_id = ? AND user_id = ?`, convID, userID(r)); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `UPDATE conversation_members SET role = ? WHERE conversation_id = ? AND user_id = ?`, in.Role, convID, target)
		return err
	})
	if err != nil {
		return err
	}
	members, _ := activeMembers(ctx, s.DB, convID)
	s.Pub.To(ctx, members, "conversation.updated", map[string]string{"conversationId": convID})
	w.WriteHeader(204)
	return nil
}

func (s *Server) setMute(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Muted bool `json:"muted"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	res, err := s.DB.Exec(r.Context(), `UPDATE conversation_members SET muted = ? WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL`, in.Muted, r.PathValue("id"), userID(r))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errNotFound
	}
	w.WriteHeader(204)
	return nil
}

func (s *Server) markRead(w http.ResponseWriter, r *http.Request) error {
	convID := r.PathValue("id")
	var in struct {
		Seq int64 `json:"seq"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	if _, _, err := convMembership(ctx, s.DB, convID, userID(r)); err != nil {
		return err
	}
	var last int64
	if err := s.DB.QueryRow(ctx, `SELECT last_seq FROM conversations WHERE id = ?`, convID).Scan(&last); err != nil {
		return err
	}
	seq := min(in.Seq, last)
	res, err := s.DB.Exec(ctx, `UPDATE conversation_members SET last_read_seq = CASE WHEN `+readCap+` < ? THEN `+readCap+` ELSE ? END WHERE conversation_id = ? AND user_id = ? AND last_read_seq < ?`, seq, seq, seq, seq, convID, userID(r), seq)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		if err := s.DB.QueryRow(ctx, `SELECT last_read_seq FROM conversation_members WHERE conversation_id = ? AND user_id = ?`, convID, userID(r)).Scan(&seq); err != nil {
			return err
		}
		members, _ := activeMembers(ctx, s.DB, convID)
		s.Pub.To(ctx, members, "conversation.read", map[string]any{"conversationId": convID, "userId": userID(r), "seq": seq})
	}
	w.WriteHeader(204)
	return nil
}

func (s *Server) listMessages(w http.ResponseWriter, r *http.Request) error {
	convID := r.PathValue("id")
	ctx := r.Context()
	if _, _, err := convMembership(ctx, s.DB, convID, userID(r)); err != nil {
		return err
	}
	qp := r.URL.Query()
	limit, _ := strconv.Atoi(qp.Get("limit"))
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	var rows *sql.Rows
	var err error
	ascending := false
	if a := qp.Get("after"); a != "" {
		after, _ := strconv.ParseInt(a, 10, 64)
		rows, err = s.DB.Query(ctx, `SELECT `+messageCols+messageFrom+` WHERE m.conversation_id = ? AND m.seq > ? ORDER BY m.seq ASC LIMIT ?`, convID, after, limit)
		ascending = true
	} else {
		before, _ := strconv.ParseInt(qp.Get("before"), 10, 64)
		if before <= 0 {
			before = 1 << 62
		}
		rows, err = s.DB.Query(ctx, `SELECT `+messageCols+messageFrom+` WHERE m.conversation_id = ? AND m.seq < ? ORDER BY m.seq DESC LIMIT ?`, convID, before, limit)
	}
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []*messageDTO{}
	for rows.Next() {
		m, err := scanMessage(rows)
		if err != nil {
			return err
		}
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	if !ascending {
		for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
			out[i], out[j] = out[j], out[i]
		}
	}
	if err := attachReactions(ctx, s.DB, out...); err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

// insertMessage appends a message with the next sequence number.
func (s *Server) insertMessage(ctx context.Context, tx *db.Tx, convID string, sender *string, clientID *string, typ, body string, fileID, replyTo *string) (*messageDTO, error) {
	var seq int64
	t := now()
	if err := tx.QueryRow(ctx, `UPDATE conversations SET last_seq = last_seq + 1, updated_at = ? WHERE id = ? RETURNING last_seq`, t, convID).Scan(&seq); err != nil {
		return nil, err
	}
	id := newID()
	sticker := ""
	if typ == "sticker" {
		typ, sticker, body = "text", body, ""
	}
	if _, err := tx.Exec(ctx, `INSERT INTO messages (id, conversation_id, seq, sender_id, client_msg_id, type, body, file_id, reply_to, created_at, sticker) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, convID, seq, sender, clientID, typ, body, fileID, replyTo, t, sticker); err != nil {
		return nil, err
	}
	if sender != nil {
		if _, err := tx.Exec(ctx, `UPDATE messages SET expires_at = ? + (SELECT retention_seconds FROM conversations WHERE id = ?) * 1000 WHERE id = ? AND (SELECT retention_seconds FROM conversations WHERE id = ?) > 0`, t, convID, id, convID); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE conversation_members SET last_read_seq = CASE WHEN `+readCap+` < ? THEN `+readCap+` ELSE ? END WHERE conversation_id = ? AND user_id = ?`, seq, seq, seq, seq, convID, *sender); err != nil {
			return nil, err
		}
	}
	return scanMessage(tx.QueryRow(ctx, `SELECT `+messageCols+messageFrom+` WHERE m.id = ?`, id))
}

func (s *Server) systemMessage(ctx context.Context, convID, text string) {
	var msg *messageDTO
	var members []string
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		var err error
		msg, err = s.insertMessage(ctx, tx, convID, nil, nil, "system", text, nil, nil)
		if err != nil {
			return err
		}
		members, err = activeMembers(ctx, tx, convID)
		return err
	})
	if err != nil {
		s.Log.Error("system message failed", "conv", convID, "err", err)
		return
	}
	s.Pub.To(ctx, members, "message.new", msg)
}

func (s *Server) existingByClientID(ctx context.Context, sender, clientID string) (*messageDTO, error) {
	return scanMessage(s.DB.QueryRow(ctx, `SELECT `+messageCols+messageFrom+` WHERE m.sender_id = ? AND m.client_msg_id = ?`, sender, clientID))
}

func (s *Server) sendMessage(w http.ResponseWriter, r *http.Request) error {
	convID := r.PathValue("id")
	me := userID(r)
	ctx := r.Context()
	var in struct {
		ClientMsgID string   `json:"clientMsgId"`
		Type        string   `json:"type"`
		Body        string   `json:"body"`
		FileID      *string  `json:"fileId"`
		ReplyTo     *string  `json:"replyTo"`
		Ding        bool     `json:"ding"`
		Mentions    []string `json:"mentions"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	in.ClientMsgID = strings.TrimSpace(in.ClientMsgID)
	if in.ClientMsgID == "" || len(in.ClientMsgID) > 64 {
		return badRequest("ต้องระบุ clientMsgId (ไม่เกิน 64 ตัวอักษร)")
	}
	if _, _, err := convMembership(ctx, s.DB, convID, me); err != nil {
		return err
	}
	bot, botErr := s.conversationBot(ctx, s.DB, convID)
	if botErr != nil {
		return botErr
	}
	if bot != nil {
		if in.Ding || in.FileID != nil {
			return badRequest("บอตรับข้อความหรือเมนูเท่านั้น")
		}
		return s.botReply(w, r, convID, in.ClientMsgID, in.Type, in.Body, -1)
	}
	// Idempotent retry: the client resends with the same id after reconnecting.
	if m, err := s.existingByClientID(ctx, me, in.ClientMsgID); err == nil {
		if m.ConversationID != convID {
			return badRequest("clientMsgId ซ้ำกับข้อความในห้องอื่น")
		}
		writeJSON(w, 200, m)
		return nil
	}
	if !s.msgLimiter.allow(me, limitMessages) {
		return errf(429, "rate_limited", "ส่งข้อความเร็วเกินไป")
	}
	var secret bool
	var retention int
	if err := s.DB.QueryRow(ctx, `SELECT secret,retention_seconds FROM conversations WHERE id = ?`, convID).Scan(&secret, &retention); err != nil {
		return err
	}
	if secret && (in.Type != "" && in.Type != "text" || !strings.HasPrefix(in.Body, "enc:v1:") || in.Ding) {
		return badRequest("ห้องเข้ารหัสรองรับเฉพาะข้อความที่เข้ารหัสจากอุปกรณ์")
	}
	if secret {
		raw, err := base64.URLEncoding.DecodeString(strings.TrimPrefix(in.Body, "enc:v1:"))
		if err != nil || len(raw) < 28 {
			return badRequest("รูปแบบข้อความเข้ารหัสไม่ถูกต้อง")
		}
	}
	if retention > 0 && in.Ding {
		return badRequest("ไม่สามารถส่งข้อความด่วนในห้องที่ลบข้อความอัตโนมัติ")
	}
	switch in.Type {
	case "", "text":
		in.Type = "text"
		if strings.TrimSpace(in.Body) == "" {
			return badRequest("ข้อความว่าง")
		}
		if (!secret && utf8.RuneCountInString(in.Body) > 5000) || (secret && len(in.Body) > 40000) {
			return badRequest("ข้อความยาวเกิน 5,000 ตัวอักษร")
		}
		in.FileID = nil
	case "file", "image":
		if in.FileID == nil || *in.FileID == "" {
			return badRequest("ต้องระบุไฟล์")
		}
		var uploader string
		var fconv sql.NullString
		var deleted sql.NullInt64
		if err := s.DB.QueryRow(ctx, `SELECT uploader_id, conversation_id, deleted_at FROM files WHERE id = ?`, *in.FileID).Scan(&uploader, &fconv, &deleted); err != nil {
			if err == sql.ErrNoRows {
				return badRequest("ไม่พบไฟล์")
			}
			return err
		}
		if uploader != me || !fconv.Valid || fconv.String != convID || deleted.Valid {
			return errf(403, "forbidden", "ไม่สามารถแนบไฟล์นี้ได้")
		}
		in.Body = clip(in.Body, 1000)
	case "sticker":
		if err := s.checkStickerRef(ctx, in.Body, me); err != nil {
			return err
		}
		in.FileID = nil
	default:
		return badRequest("ประเภทข้อความไม่ถูกต้อง")
	}
	if in.Ding && in.Type != "text" {
		return badRequest("ข้อความด่วนต้องเป็นข้อความตัวอักษร")
	}
	if in.ReplyTo != nil {
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM messages WHERE id = ? AND conversation_id = ?`, *in.ReplyTo, convID).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			in.ReplyTo = nil
		}
	}
	var msg *messageDTO
	var members []string
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, _, err := convMembership(ctx, tx, convID, me); err != nil {
			return err
		}
		var err error
		msg, err = s.insertMessage(ctx, tx, convID, &me, &in.ClientMsgID, in.Type, in.Body, in.FileID, in.ReplyTo)
		if err != nil {
			return err
		}
		members, err = activeMembers(ctx, tx, convID)
		if err != nil {
			return err
		}
		if len(in.Mentions) > 0 {
			mentioned, err := s.validMentions(ctx, tx, convID, me, members, in.Mentions)
			if err != nil {
				return err
			}
			if len(mentioned) > 0 {
				if _, err := tx.Exec(ctx, `UPDATE messages SET mentions = ? WHERE id = ?`, strings.Join(mentioned, ","), msg.ID); err != nil {
					return err
				}
				msg.Mentions = mentioned
			}
		}
		if in.Ding {
			if _, err := tx.Exec(ctx, `UPDATE messages SET ding = TRUE WHERE id = ?`, msg.ID); err != nil {
				return err
			}
			msg.Ding = true
			for _, uid := range members {
				if uid == me {
					continue
				}
				if _, err := tx.Exec(ctx, `INSERT INTO ding_recipients (message_id, user_id) VALUES (?, ?)`, msg.ID, uid); err != nil {
					return err
				}
			}
		}
		return err
	})
	if db.IsUniqueViolation(err) {
		if m, err2 := s.existingByClientID(ctx, me, in.ClientMsgID); err2 == nil {
			writeJSON(w, 200, m)
			return nil
		}
	}
	if err != nil {
		return err
	}
	s.Pub.To(ctx, members, "message.new", msg)
	s.publishSenderRead(ctx, members, convID, me)
	s.pushMessage(ctx, msg, members)
	s.notifyMentions(ctx, msg, members, secret)
	if !secret {
		s.assistantAfterMessage(ctx, msg, convID, me) // น้องชมพู answers in the background
	}
	writeJSON(w, 201, msg)
	return nil
}

func (s *Server) recallMessage(w http.ResponseWriter, r *http.Request) error {
	msgID := r.PathValue("id")
	ctx := r.Context()
	var convID, typ string
	var sender sql.NullString
	var created int64
	var recalled sql.NullInt64
	var fileID sql.NullString
	if err := s.DB.QueryRow(ctx, `SELECT conversation_id, sender_id, type, created_at, recalled_at, file_id FROM messages WHERE id = ?`, msgID).
		Scan(&convID, &sender, &typ, &created, &recalled, &fileID); err != nil {
		return err
	}
	if _, _, err := convMembership(ctx, s.DB, convID, userID(r)); err != nil {
		return err
	}
	if !sender.Valid || sender.String != userID(r) {
		return errf(403, "forbidden", "ดึงกลับได้เฉพาะข้อความของตนเอง")
	}
	if recalled.Valid {
		w.WriteHeader(204)
		return nil
	}
	if time.Since(time.UnixMilli(created)) > s.Cfg.RecallWindow {
		return errf(400, "recall_expired", "เกินระยะเวลาที่ดึงข้อความกลับได้")
	}
	var seq int64
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		if err := tx.QueryRow(ctx, `UPDATE messages SET recalled_at = ?, body = '', sticker = '' WHERE id = ? RETURNING seq`, now(), msgID).Scan(&seq); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM message_reactions WHERE message_id = ?`, msgID); err != nil {
			return err
		}
		if fileID.Valid {
			if _, err := tx.Exec(ctx, `UPDATE files SET deleted_at = ? WHERE id = ?`, now(), fileID.String); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	if fileID.Valid {
		s.removeStoredFile(ctx, fileID.String)
	}
	members, _ := activeMembers(ctx, s.DB, convID)
	s.Pub.To(ctx, members, "message.recalled", map[string]any{"conversationId": convID, "messageId": msgID, "seq": seq})
	w.WriteHeader(204)
	return nil
}
