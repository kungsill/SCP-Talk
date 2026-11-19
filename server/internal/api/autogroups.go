package api

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"scptalk/server/internal/db"
)

// Auto groups: HRD makes group chats whose members follow the organization
// (everyone) or a department (its people and those of its sub-departments).
// The sync adds people who join or move in and takes out those who leave or
// move away; people a member invited by hand are never taken out by it. Like
// every group, only members see it, so other departments cannot see a
// department's group unless someone invites them.

type autoGroupOut struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Scope       string `json:"scope"` // org | dept
	Department  string `json:"departmentId,omitempty"`
	Members     int    `json:"members"`
	IAmIn       bool   `json:"iAmIn"`
	CreatedAt   int64  `json:"createdAt"`
	ScopeLabel  string `json:"scopeLabel"`
	DeptMissing bool   `json:"deptMissing,omitempty"`
}

// scopeMembers lists the active members an auto group should have.
func (s *Server) scopeMembers(ctx context.Context, q db.Querier, orgID, scope string) ([]string, error) {
	if scope == "org" {
		return queryStrings(ctx, q, `SELECT user_id FROM org_members WHERE org_id = ? AND status = 'active'`, orgID)
	}
	root := strings.TrimPrefix(scope, "dept:")
	// The department and everything under it.
	rows, err := q.Query(ctx, `SELECT id, parent_id FROM departments WHERE org_id = ?`, orgID)
	if err != nil {
		return nil, err
	}
	children := map[string][]string{}
	for rows.Next() {
		var id string
		var parent sql.NullString
		if rows.Scan(&id, &parent) == nil && parent.Valid {
			children[parent.String] = append(children[parent.String], id)
		}
	}
	rows.Close()
	in := map[string]bool{}
	stack := []string{root}
	for len(stack) > 0 {
		d := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if in[d] {
			continue
		}
		in[d] = true
		stack = append(stack, children[d]...)
	}
	all, err := q.Query(ctx, `SELECT user_id, department_id FROM org_members WHERE org_id = ? AND status = 'active' AND department_id IS NOT NULL`, orgID)
	if err != nil {
		return nil, err
	}
	defer all.Close()
	var out []string
	for all.Next() {
		var uid, dep string
		if all.Scan(&uid, &dep) == nil && in[dep] {
			out = append(out, uid)
		}
	}
	return out, all.Err()
}

// autoGroupsMu runs one sync at a time: two at once could both add the same person.
var autoGroupsMu sync.Mutex

// syncAutoGroups brings every auto group of an organization up to date.
func (s *Server) syncAutoGroups(ctx context.Context, orgID string) error {
	autoGroupsMu.Lock()
	defer autoGroupsMu.Unlock()
	type group struct{ id, scope string }
	var groups []group
	rows, err := s.DB.Query(ctx, `SELECT id, auto_scope FROM conversations WHERE org_id = ? AND auto_scope <> ''`, orgID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var g group
		if rows.Scan(&g.id, &g.scope) == nil {
			groups = append(groups, g)
		}
	}
	rows.Close()
	for _, g := range groups {
		want, err := s.scopeMembers(ctx, s.DB, orgID, g.scope)
		if err != nil {
			return err
		}
		wantSet := map[string]bool{}
		for _, u := range want {
			wantSet[u] = true
		}
		var changed []string
		err = s.DB.InTx(ctx, func(tx *db.Tx) error {
			type row struct {
				uid  string
				left bool
				auto bool
			}
			current := map[string]row{}
			rs, err := tx.Query(ctx, `SELECT user_id, left_at IS NOT NULL, auto FROM conversation_members WHERE conversation_id = ?`, g.id)
			if err != nil {
				return err
			}
			for rs.Next() {
				var r row
				if rs.Scan(&r.uid, &r.left, &r.auto) == nil {
					current[r.uid] = r
				}
			}
			rs.Close()
			var lastSeq int64
			if err := tx.QueryRow(ctx, `SELECT last_seq FROM conversations WHERE id = ?`, g.id).Scan(&lastSeq); err != nil {
				return err
			}
			t := now()
			for _, u := range want {
				cur, ok := current[u]
				switch {
				case !ok:
					if _, err := tx.Exec(ctx, `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at, last_read_seq, auto) VALUES (?, ?, 'member', ?, ?, TRUE)`, g.id, u, t, lastSeq); err != nil {
						return err
					}
					changed = append(changed, u)
				case cur.left && cur.auto:
					// Came back (moved back, rejoined): in again. Someone who left by
					// themselves (auto false after leaving) is not pulled back in.
					if _, err := tx.Exec(ctx, `UPDATE conversation_members SET left_at = NULL, joined_at = ?, last_read_seq = ? WHERE conversation_id = ? AND user_id = ?`, t, lastSeq, g.id, u); err != nil {
						return err
					}
					changed = append(changed, u)
				}
			}
			for uid, cur := range current {
				if cur.auto && !cur.left && !wantSet[uid] {
					if _, err := tx.Exec(ctx, `UPDATE conversation_members SET left_at = ? WHERE conversation_id = ? AND user_id = ?`, t, g.id, uid); err != nil {
						return err
					}
					changed = append(changed, uid)
				}
			}
			return nil
		})
		if err != nil {
			return err
		}
		if len(changed) > 0 {
			s.Pub.To(ctx, changed, "conversation.updated", map[string]string{"conversationId": g.id})
		}
	}
	return nil
}

// syncAutoGroupsLater runs the sync after a membership change, off the request.
func (s *Server) syncAutoGroupsLater(orgID string) {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		defer cancel()
		if err := s.syncAutoGroups(ctx, orgID); err != nil {
			s.Log.Warn("auto groups sync", "org", orgID, "err", err)
		}
	}()
}

var autoGroupsSyncedAt atomic.Int64

// syncAllAutoGroups runs every 10 minutes, so imports done from the command
// line and other changes are picked up.
func (s *Server) syncAllAutoGroups(ctx context.Context) {
	t := now()
	last := autoGroupsSyncedAt.Load()
	if t-last < (10*time.Minute).Milliseconds() || !autoGroupsSyncedAt.CompareAndSwap(last, t) {
		return
	}
	orgs, err := queryStrings(ctx, s.DB, `SELECT DISTINCT org_id FROM conversations WHERE auto_scope <> '' AND org_id IS NOT NULL`)
	if err != nil {
		return
	}
	for _, o := range orgs {
		if err := s.syncAutoGroups(ctx, o); err != nil {
			s.Log.Warn("auto groups sync", "org", o, "err", err)
		}
	}
}

func (s *Server) listAutoGroups(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT c.id, c.name, c.auto_scope, c.created_at, COALESCE(d.name, ''), d.id IS NULL,
			(SELECT COUNT(*) FROM conversation_members m WHERE m.conversation_id = c.id AND m.left_at IS NULL),
			EXISTS (SELECT 1 FROM conversation_members m WHERE m.conversation_id = c.id AND m.user_id = ? AND m.left_at IS NULL)
		FROM conversations c LEFT JOIN departments d ON c.auto_scope = 'dept:' || d.id
		WHERE c.org_id = ? AND c.auto_scope <> '' ORDER BY c.auto_scope <> 'org', c.name`, userID(r), orgID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []autoGroupOut{}
	for rows.Next() {
		var g autoGroupOut
		var scope, dept string
		var deptMissing bool
		if err := rows.Scan(&g.ID, &g.Name, &scope, &g.CreatedAt, &dept, &deptMissing, &g.Members, &g.IAmIn); err != nil {
			return err
		}
		if scope == "org" {
			g.Scope, g.ScopeLabel = "org", "ทุกคนในองค์กร"
		} else {
			g.Scope, g.Department = "dept", strings.TrimPrefix(scope, "dept:")
			g.ScopeLabel, g.DeptMissing = "หน่วยงาน "+dept, deptMissing
		}
		out = append(out, g)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

// createAutoGroups makes an org-wide group (name), one department's group, or
// groups for every department that has people of its own and no group yet.
func (s *Server) createAutoGroups(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	var in struct {
		Scope          string `json:"scope"` // org | dept | all_departments
		Name           string `json:"name"`
		DepartmentID   string `json:"departmentId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, me := r.Context(), userID(r)
	type plan struct{ scope, name string }
	var plans []plan
	switch in.Scope {
	case "org":
		name := clip(strings.TrimSpace(in.Name), 80)
		if name == "" {
			return badRequest("กรุณาตั้งชื่อกลุ่ม")
		}
		plans = append(plans, plan{"org", name})
	case "dept":
		var name string
		err := s.DB.QueryRow(ctx, `SELECT name FROM departments WHERE id = ? AND org_id = ?`, in.DepartmentID, orgID).Scan(&name)
		if errors.Is(err, sql.ErrNoRows) {
			return badRequest("ไม่พบหน่วยงาน")
		}
		if err != nil {
			return err
		}
		if n := clip(strings.TrimSpace(in.Name), 80); n != "" {
			name = n
		}
		plans = append(plans, plan{"dept:" + in.DepartmentID, name})
	case "all_departments":
		rows, err := s.DB.Query(ctx, `SELECT d.id, d.name FROM departments d WHERE d.org_id = ?
			AND EXISTS (SELECT 1 FROM org_members m WHERE m.org_id = d.org_id AND m.department_id = d.id AND m.status = 'active')
			AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.org_id = d.org_id AND c.auto_scope = 'dept:' || d.id) ORDER BY d.name`, orgID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var id, name string
			if rows.Scan(&id, &name) == nil {
				plans = append(plans, plan{"dept:" + id, clip(name, 80)})
			}
		}
		rows.Close()
	default:
		return badRequest("scope ต้องเป็น org, dept หรือ all_departments")
	}
	created := 0
	for _, p := range plans {
		if p.scope != "org" {
			var n int
			if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM conversations WHERE org_id = ? AND auto_scope = ?`, orgID, p.scope).Scan(&n); err != nil {
				return err
			}
			if n > 0 {
				continue // one group per department
			}
		}
		convID := newID()
		t := now()
		if _, err := s.DB.Exec(ctx, `INSERT INTO conversations (id, type, org_id, name, created_by, created_at, updated_at, auto_scope) VALUES (?, 'group', ?, ?, ?, ?, ?, ?)`,
			convID, orgID, p.name, me, t, t, p.scope); err != nil {
			return err
		}
		s.audit(ctx, s.DB, r, orgID, "group.auto_create", convID, p.name)
		created++
	}
	if err := s.syncAutoGroups(ctx, orgID); err != nil {
		return err
	}
	w.Header().Set("X-Created", strconv.Itoa(created))
	return s.listAutoGroups(w, r)
}

// joinAutoGroup lets HRD join an auto group by hand (e.g. to look after it);
// the sync never takes them out.
func (s *Server) joinAutoGroup(w http.ResponseWriter, r *http.Request) error {
	orgID, convID := r.PathValue("id"), r.PathValue("cid")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	ctx, me := r.Context(), userID(r)
	var lastSeq int64
	err := s.DB.QueryRow(ctx, `SELECT last_seq FROM conversations WHERE id = ? AND org_id = ? AND auto_scope <> ''`, convID, orgID).Scan(&lastSeq)
	if errors.Is(err, sql.ErrNoRows) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	if _, err := s.DB.Exec(ctx, `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at, last_read_seq, auto) VALUES (?, ?, 'admin', ?, ?, FALSE)
		ON CONFLICT (conversation_id, user_id) DO UPDATE SET left_at = NULL, role = 'admin', auto = FALSE`, convID, me, now(), lastSeq); err != nil {
		return err
	}
	s.Pub.To(ctx, []string{me}, "conversation.updated", map[string]string{"conversationId": convID})
	return s.listAutoGroups(w, r)
}
