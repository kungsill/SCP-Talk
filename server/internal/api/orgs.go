package api

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"scptalk/server/internal/auth"
	"scptalk/server/internal/db"
)

var roleRank = map[string]int{"member": 1, "admin": 2, "owner": 3}

// orgRole returns the caller's active role in org, or "" when not a member.
func orgRole(ctx context.Context, q db.Querier, orgID, uid string) (string, error) {
	var role string
	err := q.QueryRow(ctx, `SELECT role FROM org_members WHERE org_id = ? AND user_id = ? AND status = 'active'`, orgID, uid).Scan(&role)
	if err == sql.ErrNoRows {
		return "", nil
	}
	return role, err
}

func (s *Server) requireOrg(r *http.Request, orgID, minRole string) (string, error) {
	role, err := orgRole(r.Context(), s.DB, orgID, userID(r))
	if err != nil {
		return "", err
	}
	if role == "" {
		return "", errNotFound
	}
	if roleRank[role] < roleRank[minRole] {
		return "", errForbidden
	}
	return role, nil
}

type orgDTO struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	InviteCode  string `json:"inviteCode,omitempty"`
	MyRole      string `json:"myRole"`
	MemberCount int    `json:"memberCount"`
	CreatedAt   int64  `json:"createdAt"`
}

func (s *Server) loadOrg(ctx context.Context, q db.Querier, orgID, uid string) (*orgDTO, error) {
	o := &orgDTO{}
	var code string
	err := q.QueryRow(ctx, `SELECT o.id, o.name, o.invite_code, o.created_at, m.role,
		(SELECT COUNT(*) FROM org_members x WHERE x.org_id = o.id AND x.status = 'active')
		FROM organizations o JOIN org_members m ON m.org_id = o.id AND m.user_id = ? AND m.status = 'active'
		WHERE o.id = ?`, uid, orgID).Scan(&o.ID, &o.Name, &code, &o.CreatedAt, &o.MyRole, &o.MemberCount)
	if err != nil {
		return nil, err
	}
	if roleRank[o.MyRole] >= roleRank["admin"] {
		o.InviteCode = code
	}
	return o, nil
}

func (s *Server) listOrgs(w http.ResponseWriter, r *http.Request) error {
	rows, err := s.DB.Query(r.Context(), `SELECT org_id FROM org_members WHERE user_id = ? AND status = 'active' ORDER BY joined_at`, userID(r))
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	rows.Close()
	out := []*orgDTO{}
	for _, id := range ids {
		o, err := s.loadOrg(r.Context(), s.DB, id, userID(r))
		if err != nil {
			return err
		}
		out = append(out, o)
	}
	writeJSON(w, 200, out)
	return nil
}

func (s *Server) createOrg(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Name string `json:"name"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	in.Name = clip(in.Name, 120)
	if in.Name == "" {
		return badRequest("กรุณาระบุชื่อองค์กร")
	}
	ctx := r.Context()
	id := newID()
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		code, err := auth.NewInviteCode()
		if err != nil {
			return err
		}
		t := now()
		if _, err := tx.Exec(ctx, `INSERT INTO organizations (id, name, invite_code, created_by, created_at) VALUES (?, ?, ?, ?, ?)`, id, in.Name, code, userID(r), t); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`, id, userID(r), t); err != nil {
			return err
		}
		s.audit(ctx, tx, r, id, "org.create", id, in.Name)
		return nil
	})
	if err != nil {
		return err
	}
	o, err := s.loadOrg(ctx, s.DB, id, userID(r))
	if err != nil {
		return err
	}
	writeJSON(w, 201, o)
	return nil
}

func (s *Server) getOrg(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.requireOrg(r, r.PathValue("id"), "member"); err != nil {
		return err
	}
	o, err := s.loadOrg(r.Context(), s.DB, r.PathValue("id"), userID(r))
	if err != nil {
		return err
	}
	writeJSON(w, 200, o)
	return nil
}

func (s *Server) updateOrg(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	var in struct {
		Name string `json:"name"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	in.Name = clip(in.Name, 120)
	if in.Name == "" {
		return badRequest("กรุณาระบุชื่อองค์กร")
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE organizations SET name = ? WHERE id = ?`, in.Name, orgID); err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, orgID, "org.update", orgID, in.Name)
	return s.getOrg(w, r)
}

func (s *Server) joinOrg(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		InviteCode string `json:"inviteCode"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if !s.limiter.allow("join:"+userID(r), limitPerAccount) {
		return errf(429, "rate_limited", "ส่งคำขอบ่อยเกินไป")
	}
	code := strings.ToUpper(strings.TrimSpace(in.InviteCode))
	ctx := r.Context()
	var orgID string
	if err := s.DB.QueryRow(ctx, `SELECT id FROM organizations WHERE invite_code = ?`, code).Scan(&orgID); err != nil {
		if err == sql.ErrNoRows {
			return badRequest("รหัสเชิญไม่ถูกต้อง")
		}
		return err
	}
	var admins []string
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		var status string
		err := tx.QueryRow(ctx, `SELECT status FROM org_members WHERE org_id = ? AND user_id = ?`, orgID, userID(r)).Scan(&status)
		switch {
		case err == sql.ErrNoRows:
			if _, err := tx.Exec(ctx, `INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`, orgID, userID(r), now()); err != nil {
				return err
			}
		case err != nil:
			return err
		case status == "active":
			return errf(409, "already_member", "คุณเป็นสมาชิกขององค์กรนี้อยู่แล้ว")
		default:
			if _, err := tx.Exec(ctx, `UPDATE org_members SET status = 'active', role = 'member', joined_at = ? WHERE org_id = ? AND user_id = ?`, now(), orgID, userID(r)); err != nil {
				return err
			}
		}
		s.audit(ctx, tx, r, orgID, "org.join", userID(r), "")
		var err2 error
		admins, err2 = queryStrings(ctx, tx, `SELECT user_id FROM org_members WHERE org_id = ? AND status = 'active' AND role IN ('owner','admin')`, orgID)
		return err2
	})
	if err != nil {
		return err
	}
	me, _ := s.loadUser(ctx, s.DB, userID(r))
	if me != nil {
		s.notify(ctx, admins, "org.member_joined", "สมาชิกใหม่เข้าร่วมองค์กร", me.DisplayName+" เข้าร่วมองค์กรแล้ว", map[string]string{"orgId": orgID, "userId": userID(r)})
	}
	o, err := s.loadOrg(ctx, s.DB, orgID, userID(r))
	if err != nil {
		return err
	}
	writeJSON(w, 200, o)
	return nil
}

func (s *Server) rotateInvite(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	code, err := auth.NewInviteCode()
	if err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE organizations SET invite_code = ? WHERE id = ?`, code, orgID); err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, orgID, "org.invite_rotated", orgID, "")
	return s.getOrg(w, r)
}

type memberDTO struct {
	UserID         string  `json:"userId"`
	DisplayName    string  `json:"displayName"`
	Email          string  `json:"email"`
	Phone          string  `json:"phone"`
	Title          string  `json:"title"`
	Role           string  `json:"role"`
	DepartmentID   *string `json:"departmentId"`
	DepartmentName *string `json:"departmentName"`
	JoinedAt       int64   `json:"joinedAt"`
	Online         bool    `json:"online"`
	Managed        bool    `json:"managed,omitempty"` // created by this org's staff import; HRD may reset its password
	AvatarID       *string `json:"avatarFileId,omitempty"`
	BackofficeID   string  `json:"backofficeId"` // user id in BACKoffice / the fingerprint scanner
}

func likePattern(q string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return "%" + strings.ToLower(r.Replace(q)) + "%"
}

func (s *Server) listMembers(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	sqlq := `SELECT u.id, u.display_name, u.email, u.phone, CASE WHEN m.title <> '' THEN m.title ELSE u.title END, m.role, m.department_id, d.name, m.joined_at,
		CASE WHEN u.managed_org_id = m.org_id THEN TRUE ELSE FALSE END, u.avatar_file_id, m.backoffice_id
		FROM org_members m JOIN users u ON u.id = m.user_id LEFT JOIN departments d ON d.id = m.department_id
		WHERE m.org_id = ? AND m.status = 'active' AND u.disabled = FALSE`
	args := []any{orgID}
	if q != "" {
		sqlq += ` AND (LOWER(u.display_name) LIKE ? ESCAPE '\' OR LOWER(u.email) LIKE ? ESCAPE '\' OR LOWER(d.name) LIKE ? ESCAPE '\' OR m.backoffice_id = ?)`
		p := likePattern(q)
		args = append(args, p, p, p, q)
	}
	if dep := r.URL.Query().Get("departmentId"); dep != "" {
		sqlq += ` AND m.department_id = ?`
		args = append(args, dep)
	}
	sqlq += ` ORDER BY u.display_name LIMIT 1000`
	rows, err := s.DB.Query(r.Context(), sqlq, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []memberDTO{}
	for rows.Next() {
		var m memberDTO
		var dep, depName, avatar sql.NullString
		if err := rows.Scan(&m.UserID, &m.DisplayName, &m.Email, &m.Phone, &m.Title, &m.Role, &dep, &depName, &m.JoinedAt, &m.Managed, &avatar, &m.BackofficeID); err != nil {
			return err
		}
		if avatar.Valid {
			m.AvatarID = &avatar.String
		}
		m.Email = publicEmail(m.Email)
		if dep.Valid {
			m.DepartmentID = &dep.String
		}
		if depName.Valid {
			m.DepartmentName = &depName.String
		}
		if s.Hub != nil {
			m.Online = s.Hub.IsOnline(m.UserID)
		}
		out = append(out, m)
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

func (s *Server) updateMember(w http.ResponseWriter, r *http.Request) error {
	orgID, target := r.PathValue("id"), r.PathValue("uid")
	myRole, err := s.requireOrg(r, orgID, "admin")
	if err != nil {
		return err
	}
	var in struct {
		Role         *string `json:"role"`
		Title        *string `json:"title"`
		DepartmentID *string `json:"departmentId"`
		// DisplayName: HRD corrects the name of staff the organization imported
		// (or their own). BackofficeID: the person's user id in BACKoffice.
		DisplayName  *string `json:"displayName"`
		BackofficeID *string `json:"backofficeId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		targetRole, err := orgRole(ctx, tx, orgID, target)
		if err != nil {
			return err
		}
		if targetRole == "" {
			return errNotFound
		}
		if target != userID(r) && roleRank[targetRole] >= roleRank[myRole] {
			return errForbidden
		}
		if in.Role != nil {
			newRole := *in.Role
			if _, ok := roleRank[newRole]; !ok {
				return badRequest("บทบาทไม่ถูกต้อง")
			}
			if myRole != "owner" {
				return errf(403, "forbidden", "เฉพาะเจ้าขององค์กรเท่านั้นที่เปลี่ยนบทบาทได้")
			}
			if target == userID(r) {
				return badRequest("ไม่สามารถเปลี่ยนบทบาทของตนเองได้ ให้โอนความเป็นเจ้าของแทน")
			}
			if newRole == "owner" {
				// Ownership transfer: current owner becomes admin.
				if _, err := tx.Exec(ctx, `UPDATE org_members SET role = 'admin' WHERE org_id = ? AND user_id = ?`, orgID, userID(r)); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE org_members SET role = ? WHERE org_id = ? AND user_id = ?`, newRole, orgID, target); err != nil {
				return err
			}
			s.audit(ctx, tx, r, orgID, "org.member_role", target, newRole)
		}
		if in.Title != nil {
			if _, err := tx.Exec(ctx, `UPDATE org_members SET title = ? WHERE org_id = ? AND user_id = ?`, clip(*in.Title, 80), orgID, target); err != nil {
				return err
			}
		}
		if in.DepartmentID != nil {
			var dep any
			if *in.DepartmentID != "" {
				var n int
				if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM departments WHERE id = ? AND org_id = ?`, *in.DepartmentID, orgID).Scan(&n); err != nil {
					return err
				}
				if n == 0 {
					return badRequest("ไม่พบแผนก")
				}
				dep = *in.DepartmentID
			}
			if _, err := tx.Exec(ctx, `UPDATE org_members SET department_id = ? WHERE org_id = ? AND user_id = ?`, dep, orgID, target); err != nil {
				return err
			}
			s.audit(ctx, tx, r, orgID, "org.member_department", target, *in.DepartmentID)
		}
		if in.DisplayName != nil {
			name := strings.TrimSpace(*in.DisplayName)
			if name == "" || utf8.RuneCountInString(name) > 80 {
				return badRequest("ชื่อต้องมี 1–80 ตัวอักษร")
			}
			var managedHere int
			if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE id = ? AND managed_org_id = ?`, target, orgID).Scan(&managedHere); err != nil {
				return err
			}
			if managedHere == 0 && target != userID(r) {
				return errf(403, "forbidden", "แก้ชื่อได้เฉพาะพนักงานที่นำเข้าจาก HR ขององค์กรนี้ (คนอื่นแก้ชื่อเองที่หน้า ฉัน)")
			}
			if _, err := tx.Exec(ctx, `UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?`, name, now(), target); err != nil {
				return err
			}
			s.audit(ctx, tx, r, orgID, "org.member_name", target, name)
		}
		if in.BackofficeID != nil {
			bo := strings.TrimSpace(*in.BackofficeID)
			if bo != "" {
				if _, err := strconv.ParseUint(bo, 10, 32); err != nil {
					return badRequest("BACKoffice ID ต้องเป็นตัวเลข")
				}
				var who string
				err := tx.QueryRow(ctx, `SELECT u.display_name FROM org_members m JOIN users u ON u.id = m.user_id
					WHERE m.org_id = ? AND m.backoffice_id = ? AND m.user_id <> ? AND m.status = 'active'`, orgID, bo, target).Scan(&who)
				if err == nil {
					return errf(409, "duplicate_backoffice_id", "BACKoffice ID "+bo+" เป็นของ "+who+" อยู่แล้ว")
				}
				if !errors.Is(err, sql.ErrNoRows) {
					return err
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE org_members SET backoffice_id = ? WHERE org_id = ? AND user_id = ?`, bo, orgID, target); err != nil {
				return err
			}
			// Clock-ins that waited for an id can go now.
			if bo != "" {
				if _, err := tx.Exec(ctx, `UPDATE attendance_records SET backoffice_status = 'pending', backoffice_next_at = 0 WHERE org_id = ? AND user_id = ? AND backoffice_status = 'no_id'`, orgID, target); err != nil {
					return err
				}
			}
			s.audit(ctx, tx, r, orgID, "org.member_backoffice", target, bo)
		}
		return nil
	})
	if err != nil {
		return err
	}
	if in.DepartmentID != nil {
		s.syncAutoGroupsLater(orgID) // moved: department groups follow
	}
	w.WriteHeader(204)
	return nil
}

// detachFromOrg marks the membership removed and removes the user from the org's group chats.
func (s *Server) detachFromOrg(ctx context.Context, tx *db.Tx, orgID, uid string) ([]string, error) {
	if _, err := tx.Exec(ctx, `UPDATE org_members SET status = 'removed' WHERE org_id = ? AND user_id = ?`, orgID, uid); err != nil {
		return nil, err
	}
	convs, err := queryStrings(ctx, tx, `SELECT cm.conversation_id FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id
		WHERE c.org_id = ? AND (c.type = 'group' OR EXISTS (SELECT 1 FROM bot_rooms br WHERE br.conversation_id=c.id)) AND cm.user_id = ? AND cm.left_at IS NULL`, orgID, uid)
	if err != nil {
		return nil, err
	}
	for _, cid := range convs {
		if _, err := tx.Exec(ctx, `UPDATE conversation_members SET left_at = ? WHERE conversation_id = ? AND user_id = ?`, now(), cid, uid); err != nil {
			return nil, err
		}
	}
	return convs, nil
}

func (s *Server) removeMember(w http.ResponseWriter, r *http.Request) error {
	orgID, target := r.PathValue("id"), r.PathValue("uid")
	myRole, err := s.requireOrg(r, orgID, "admin")
	if err != nil {
		return err
	}
	if target == userID(r) {
		return badRequest("ใช้เมนูออกจากองค์กรแทน")
	}
	ctx := r.Context()
	var convs []string
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		targetRole, err := orgRole(ctx, tx, orgID, target)
		if err != nil {
			return err
		}
		if targetRole == "" {
			return errNotFound
		}
		if roleRank[targetRole] >= roleRank[myRole] {
			return errForbidden
		}
		convs, err = s.detachFromOrg(ctx, tx, orgID, target)
		if err != nil {
			return err
		}
		s.audit(ctx, tx, r, orgID, "org.member_removed", target, "")
		return nil
	})
	if err != nil {
		return err
	}
	s.Pub.To(ctx, []string{target}, "org.removed", map[string]string{"orgId": orgID})
	s.evictFromOrgMeetings(ctx, orgID, target)
	for _, cid := range convs {
		s.systemMessage(ctx, cid, "สมาชิกถูกนำออกจากองค์กร")
		s.Pub.To(ctx, []string{target}, "conversation.removed", map[string]string{"conversationId": cid})
	}
	w.WriteHeader(204)
	return nil
}

func (s *Server) leaveOrg(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	role, err := s.requireOrg(r, orgID, "member")
	if err != nil {
		return err
	}
	if role == "owner" {
		return badRequest("เจ้าขององค์กรต้องโอนความเป็นเจ้าของก่อนออกจากองค์กร")
	}
	ctx := r.Context()
	var convs []string
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		var err error
		convs, err = s.detachFromOrg(ctx, tx, orgID, userID(r))
		if err == nil {
			s.audit(ctx, tx, r, orgID, "org.leave", userID(r), "")
		}
		return err
	})
	if err != nil {
		return err
	}
	for _, cid := range convs {
		s.systemMessage(ctx, cid, "สมาชิกออกจากองค์กร")
	}
	s.evictFromOrgMeetings(ctx, orgID, userID(r))
	w.WriteHeader(204)
	return nil
}

// ---------- departments ----------

type deptDTO struct {
	ID        string  `json:"id"`
	ParentID  *string `json:"parentId"`
	Name      string  `json:"name"`
	SortOrder int     `json:"sortOrder"`
	Members   int     `json:"memberCount"`
}

func (s *Server) listDepartments(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT d.id, d.parent_id, d.name, d.sort_order,
		(SELECT COUNT(*) FROM org_members m WHERE m.department_id = d.id AND m.status = 'active')
		FROM departments d WHERE d.org_id = ? ORDER BY d.sort_order, d.name`, orgID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []deptDTO{}
	for rows.Next() {
		var d deptDTO
		var p sql.NullString
		if err := rows.Scan(&d.ID, &p, &d.Name, &d.SortOrder, &d.Members); err != nil {
			return err
		}
		if p.Valid {
			d.ParentID = &p.String
		}
		out = append(out, d)
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

func (s *Server) createDepartment(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	var in struct {
		Name      string  `json:"name"`
		ParentID  *string `json:"parentId"`
		SortOrder int     `json:"sortOrder"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	in.Name = clip(in.Name, 120)
	if in.Name == "" {
		return badRequest("กรุณาระบุชื่อแผนก")
	}
	var parent any
	if in.ParentID != nil && *in.ParentID != "" {
		var n int
		if err := s.DB.QueryRow(r.Context(), `SELECT COUNT(*) FROM departments WHERE id = ? AND org_id = ?`, *in.ParentID, orgID).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			return badRequest("ไม่พบแผนกแม่")
		}
		parent = *in.ParentID
	}
	id := newID()
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO departments (id, org_id, parent_id, name, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
		id, orgID, parent, in.Name, in.SortOrder, now()); err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, orgID, "dept.create", id, in.Name)
	writeJSON(w, 201, deptDTO{ID: id, Name: in.Name, SortOrder: in.SortOrder, ParentID: in.ParentID})
	return nil
}

func (s *Server) updateDepartment(w http.ResponseWriter, r *http.Request) error {
	orgID, did := r.PathValue("id"), r.PathValue("did")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	var in struct {
		Name      *string `json:"name"`
		SortOrder *int    `json:"sortOrder"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.Name != nil {
		n := clip(*in.Name, 120)
		if n == "" {
			return badRequest("กรุณาระบุชื่อแผนก")
		}
		res, err := s.DB.Exec(r.Context(), `UPDATE departments SET name = ? WHERE id = ? AND org_id = ?`, n, did, orgID)
		if err != nil {
			return err
		}
		if c, _ := res.RowsAffected(); c == 0 {
			return errNotFound
		}
	}
	if in.SortOrder != nil {
		if _, err := s.DB.Exec(r.Context(), `UPDATE departments SET sort_order = ? WHERE id = ? AND org_id = ?`, *in.SortOrder, did, orgID); err != nil {
			return err
		}
	}
	s.audit(r.Context(), s.DB, r, orgID, "dept.update", did, "")
	w.WriteHeader(204)
	return nil
}

func (s *Server) deleteDepartment(w http.ResponseWriter, r *http.Request) error {
	orgID, did := r.PathValue("id"), r.PathValue("did")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	res, err := s.DB.Exec(r.Context(), `DELETE FROM departments WHERE id = ? AND org_id = ?`, did, orgID)
	if err != nil {
		return err
	}
	if c, _ := res.RowsAffected(); c == 0 {
		return errNotFound
	}
	s.audit(r.Context(), s.DB, r, orgID, "dept.delete", did, "")
	w.WriteHeader(204)
	return nil
}

// ---------- audit ----------

func (s *Server) listAudit(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	before, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	if before <= 0 {
		before = now() + 1
	}
	rows, err := s.DB.Query(r.Context(), `SELECT a.id, a.actor_id, COALESCE(u.display_name, ''), a.action, a.target, a.detail, a.ip, a.created_at
		FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id WHERE a.org_id = ? AND a.created_at < ? ORDER BY a.created_at DESC LIMIT ?`, orgID, before, limit)
	if err != nil {
		return err
	}
	defer rows.Close()
	type entry struct {
		ID        string  `json:"id"`
		ActorID   *string `json:"actorId"`
		ActorName string  `json:"actorName"`
		Action    string  `json:"action"`
		Target    string  `json:"target"`
		Detail    string  `json:"detail"`
		IP        string  `json:"ip"`
		CreatedAt int64   `json:"createdAt"`
	}
	out := []entry{}
	for rows.Next() {
		var e entry
		var actor sql.NullString
		if err := rows.Scan(&e.ID, &actor, &e.ActorName, &e.Action, &e.Target, &e.Detail, &e.IP, &e.CreatedAt); err != nil {
			return err
		}
		if actor.Valid {
			e.ActorID = &actor.String
		}
		out = append(out, e)
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

func queryStrings(ctx context.Context, q db.Querier, query string, args ...any) ([]string, error) {
	rows, err := q.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var v string
		if err := rows.Scan(&v); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
