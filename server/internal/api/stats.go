package api

import (
	"net/http"
	"time"
)

// GET /api/v1/orgs/{id}/stats: how the organization uses SCP Talk, for its
// admins (people active, messages per day, busiest groups, clock-ins).

type dayCount struct {
	Day      string `json:"day"` // yyyy-mm-dd, local time
	Messages int    `json:"messages"`
	Senders  int    `json:"senders"`
	ClockIns int    `json:"clockIns"`
}

type groupCount struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Messages int    `json:"messages"`
	Members  int    `json:"members"`
}

type orgStatsDTO struct {
	Members       int          `json:"members"`
	OnlineNow     int          `json:"onlineNow"`
	ActiveToday   int          `json:"activeToday"`
	Active7d      int          `json:"active7d"`
	NeverSignedIn int          `json:"neverSignedIn"`
	TermsAccepted int          `json:"termsAccepted"` // members who accepted the current terms
	OnDutyNow     int          `json:"onDutyNow"`
	ClockedToday  int          `json:"clockedInToday"`
	MessagesToday int          `json:"messagesToday"`
	Days          []dayCount   `json:"days"`
	TopGroups     []groupCount `json:"topGroups"`
}

const statDays = 14

func (s *Server) orgStats(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	out := orgStatsDTO{Days: []dayCount{}, TopGroups: []groupCount{}}
	members, err := queryStrings(ctx, s.DB, `SELECT user_id FROM org_members WHERE org_id = ? AND status = 'active'`, orgID)
	if err != nil {
		return err
	}
	out.Members = len(members)
	if s.Hub != nil {
		for _, u := range members {
			if s.Hub.IsOnline(u) {
				out.OnlineNow++
			}
		}
	}

	loc := time.Now().Location()
	today := time.Now().In(loc)
	midnight := time.Date(today.Year(), today.Month(), today.Day(), 0, 0, 0, 0, loc)
	from := midnight.AddDate(0, 0, -(statDays - 1))
	_, offSec := today.Zone()
	off := int64(offSec) * 1000

	// People who used the app (signed-in sessions are refreshed while it is open).
	if err := s.DB.QueryRow(ctx, `SELECT
		COUNT(DISTINCT CASE WHEN se.last_used_at >= ? THEN se.user_id END),
		COUNT(DISTINCT CASE WHEN se.last_used_at >= ? THEN se.user_id END)
		FROM sessions se JOIN org_members om ON om.user_id = se.user_id AND om.org_id = ? AND om.status = 'active'`,
		midnight.UnixMilli(), midnight.AddDate(0, 0, -6).UnixMilli(), orgID).Scan(&out.ActiveToday, &out.Active7d); err != nil {
		return err
	}
	if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM org_members om WHERE om.org_id = ? AND om.status = 'active'
		AND NOT EXISTS (SELECT 1 FROM sessions se WHERE se.user_id = om.user_id)`, orgID).Scan(&out.NeverSignedIn); err != nil {
		return err
	}

	if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM org_members om JOIN users u ON u.id = om.user_id
		WHERE om.org_id = ? AND om.status = 'active' AND u.terms_version = ?`, orgID, TermsVersion).Scan(&out.TermsAccepted); err != nil {
		return err
	}

	// Messages and senders per local day.
	days := map[int64]*dayCount{}
	for i := 0; i < statDays; i++ {
		d := from.AddDate(0, 0, i)
		days[(d.UnixMilli()+off)/86400000] = &dayCount{Day: d.Format("2006-01-02")}
	}
	// Group chats of this organization, and direct chats (which carry no
	// organization) sent by its people.
	rows, err := s.DB.Query(ctx, `SELECT (m.created_at + ?) / 86400000 AS d, COUNT(*), COUNT(DISTINCT m.sender_id)
		FROM messages m JOIN conversations c ON c.id = m.conversation_id
		WHERE m.created_at >= ? AND m.sender_id IS NOT NULL AND m.type <> 'system'
		AND (c.org_id = ? OR (c.type = 'direct' AND c.org_id IS NULL
			AND EXISTS (SELECT 1 FROM org_members om WHERE om.user_id = m.sender_id AND om.org_id = ? AND om.status = 'active')))
		GROUP BY d`, off, from.UnixMilli(), orgID, orgID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var d int64
		var n, senders int
		if err := rows.Scan(&d, &n, &senders); err != nil {
			rows.Close()
			return err
		}
		if dc := days[d]; dc != nil {
			dc.Messages, dc.Senders = n, senders
		}
	}
	rows.Close()
	// Clock-ins per work day.
	rows, err = s.DB.Query(ctx, `SELECT work_date, COUNT(DISTINCT user_id) FROM attendance_records
		WHERE org_id = ? AND kind = 'in' AND work_date >= ? AND face_status <> 'rejected' GROUP BY work_date`, orgID, from.Format("2006-01-02"))
	if err != nil {
		return err
	}
	clock := map[string]int{}
	for rows.Next() {
		var d string
		var n int
		if err := rows.Scan(&d, &n); err != nil {
			rows.Close()
			return err
		}
		clock[d] = n
	}
	rows.Close()
	for i := 0; i < statDays; i++ {
		d := from.AddDate(0, 0, i)
		dc := days[(d.UnixMilli()+off)/86400000]
		dc.ClockIns = clock[dc.Day]
		out.Days = append(out.Days, *dc)
	}
	last := out.Days[len(out.Days)-1]
	out.MessagesToday, out.ClockedToday = last.Messages, last.ClockIns

	on, _ := s.dutyOf(ctx, members)
	for _, d := range on {
		if d {
			out.OnDutyNow++
		}
	}

	// Busiest groups this week.
	rows, err = s.DB.Query(ctx, `SELECT c.id, c.name, COUNT(*) AS n,
		(SELECT COUNT(*) FROM conversation_members x WHERE x.conversation_id = c.id AND x.left_at IS NULL)
		FROM messages m JOIN conversations c ON c.id = m.conversation_id
		WHERE c.org_id = ? AND c.type = 'group' AND c.secret = FALSE AND m.created_at >= ? AND m.type <> 'system'
		GROUP BY c.id, c.name ORDER BY n DESC LIMIT 5`, orgID, midnight.AddDate(0, 0, -6).UnixMilli())
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var g groupCount
		if err := rows.Scan(&g.ID, &g.Name, &g.Messages, &g.Members); err != nil {
			return err
		}
		out.TopGroups = append(out.TopGroups, g)
	}
	writeJSON(w, 200, out)
	return nil
}
