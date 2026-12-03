package api

import (
	"context"
	"database/sql"
	"strings"
	"time"

	"scptalk/server/internal/ai"
)

// Knowledge sources: where น้องชมพู looks before answering. Every source
// returns only what the asker may read; in a group chat (everyone there reads
// the answer) only what the whole organization may read. Restricted
// knowledge is never handed to the AI.
//
// To connect another internal system (a duty roster, the Refer system, a
// drug formulary...), add a source here: it gets the same query and must
// apply that system's own permission check for the asker.

type knowledgeQuery struct {
	OrgID, Question string
	Asker           asker
	GroupSafe       bool
	// IncludeEvalOnly: the evaluation room may use its permission-test
	// documents; real questions never do.
	IncludeEvalOnly bool
}

type knowledgeSource struct {
	Name   string
	Gather func(s *Server, ctx context.Context, q knowledgeQuery) ([]ai.Passage, error)
}

var knowledgeSources = []knowledgeSource{
	{"kb", (*Server).gatherKB},
	{"wiki", (*Server).gatherWiki},
	{"announcement", (*Server).gatherAnnouncements},
}

// knowledgeFor gathers from every source and returns the best passages.
func (s *Server) knowledgeFor(ctx context.Context, orgID string, a asker, question string, groupSafe, includeEvalOnly bool) ([]ai.Passage, error) {
	if a.Role == "" { // not a member (any more): nothing
		return nil, nil
	}
	q := knowledgeQuery{OrgID: orgID, Asker: a, Question: question, GroupSafe: groupSafe, IncludeEvalOnly: includeEvalOnly}
	var all []ai.Passage
	for _, src := range knowledgeSources {
		ps, err := src.Gather(s, ctx, q)
		if err != nil {
			return nil, err
		}
		for _, p := range ps {
			if p.Level < ai.Restricted { // policy: restricted knowledge is not used in this version
				all = append(all, p)
			}
		}
	}
	return ai.Rank(question, all, 3), nil
}

func (s *Server) gatherKB(ctx context.Context, q knowledgeQuery) ([]ai.Passage, error) {
	t := now()
	where := `org_id=? AND status='active' AND classification<>'restricted' AND (effective_at IS NULL OR effective_at<=?) AND (expires_at IS NULL OR expires_at>?)`
	if q.GroupSafe {
		where += ` AND audience='org'`
	}
	if !q.IncludeEvalOnly {
		where += ` AND eval_only = FALSE`
	}
	rows, err := s.DB.Query(ctx, `SELECT id,title,category,classification,version,updated_at FROM kb_documents WHERE `+where, q.OrgID, t, t)
	if err != nil {
		return nil, err
	}
	type doc struct {
		id, title, category, class, version string
		updated                             int64
	}
	var docs []doc
	for rows.Next() {
		var d doc
		if err := rows.Scan(&d.id, &d.title, &d.category, &d.class, &d.version, &d.updated); err != nil {
			rows.Close()
			return nil, err
		}
		docs = append(docs, d)
	}
	rows.Close()
	var out []ai.Passage
	for _, d := range docs {
		if ok, err := s.kbReadable(ctx, d.id, q.OrgID, q.Asker); err != nil {
			return nil, err
		} else if !ok {
			continue
		}
		crow, err := s.DB.Query(ctx, `SELECT text FROM kb_chunks WHERE document_id=? ORDER BY seq`, d.id)
		if err != nil {
			return nil, err
		}
		for crow.Next() {
			var text string
			if crow.Scan(&text) == nil {
				out = append(out, ai.Passage{SourceKind: "kb", SourceID: d.id, Title: d.title, Version: d.version, Updated: d.updated, Category: d.category, Level: ai.ParseLevel(d.class), Text: text})
			}
		}
		crow.Close()
	}
	return out, nil
}

// gatherWiki: pages of knowledge-base spaces the asker can open.
func (s *Server) gatherWiki(ctx context.Context, q knowledgeQuery) ([]ai.Passage, error) {
	rows, err := s.DB.Query(ctx, `SELECT d.id, d.title, d.search_text, d.updated_at, d.space_id, w.visibility FROM docs d JOIN wiki_spaces w ON w.id=d.space_id
		WHERE d.org_id=? AND d.deleted_at IS NULL AND w.deleted_at IS NULL AND d.search_text<>''`, q.OrgID)
	if err != nil {
		return nil, err
	}
	type page struct {
		id, title, text, space, vis string
		updated                     int64
	}
	var pages []page
	for rows.Next() {
		var p page
		if err := rows.Scan(&p.id, &p.title, &p.text, &p.updated, &p.space, &p.vis); err != nil {
			rows.Close()
			return nil, err
		}
		pages = append(pages, p)
	}
	rows.Close()
	allowed := map[string]bool{}
	var out []ai.Passage
	for _, p := range pages {
		if q.GroupSafe && p.vis != "org_view" && p.vis != "org_edit" {
			continue
		}
		ok, seen := allowed[p.space]
		if !seen {
			if q.Asker.Synthetic { // a made-up asker: what a real asker of the same kind reads
				var err error
				if ok, err = s.syntheticSpaceAccess(ctx, p.space, p.vis, q.Asker); err != nil {
					return nil, err
				}
			} else {
				role, err := s.spaceRole(ctx, s.DB, p.space, q.Asker.UserID)
				if err != nil {
					return nil, err
				}
				ok = role != ""
			}
			allowed[p.space] = ok
		}
		if !ok {
			continue
		}
		for _, c := range ai.Chunk(p.text, 700) {
			out = append(out, ai.Passage{SourceKind: "wiki", SourceID: p.id, Title: p.title + " (คลังความรู้)", Updated: p.updated, Level: ai.Internal, Text: c, Link: "/docs/" + p.id})
		}
	}
	return out, nil
}

// gatherAnnouncements: announcements of the last year sent to the asker.
func (s *Server) gatherAnnouncements(ctx context.Context, q knowledgeQuery) ([]ai.Passage, error) {
	where := `a.org_id=? AND a.deleted_at IS NULL AND a.created_at>=?`
	from := `announcements a JOIN announcement_receipts r ON r.announcement_id=a.id AND r.user_id=?`
	args := []any{q.Asker.UserID, q.OrgID, time.Now().AddDate(-1, 0, 0).UnixMilli()}
	switch {
	case q.GroupSafe:
		where += ` AND NOT EXISTS (SELECT 1 FROM announcement_departments ad WHERE ad.announcement_id=a.id)`
	case q.Asker.Synthetic: // a made-up asker: organization-wide ones and those sent to its departments
		from, args = `announcements a`, args[1:]
		cond := `NOT EXISTS (SELECT 1 FROM announcement_departments ad WHERE ad.announcement_id=a.id)`
		if len(q.Asker.Departments) > 0 {
			cond += ` OR EXISTS (SELECT 1 FROM announcement_departments ad WHERE ad.announcement_id=a.id AND ad.department_id IN (?` + strings.Repeat(`,?`, len(q.Asker.Departments)-1) + `))`
			for _, d := range q.Asker.Departments {
				args = append(args, d)
			}
		}
		where += ` AND (` + cond + `)`
	}
	rows, err := s.DB.Query(ctx, `SELECT a.id, a.title, a.body, a.created_at FROM `+from+` WHERE `+where+` ORDER BY a.created_at DESC LIMIT 300`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ai.Passage
	for rows.Next() {
		var id, title string
		var body sql.NullString
		var at int64
		if err := rows.Scan(&id, &title, &body, &at); err != nil {
			return nil, err
		}
		text := strings.TrimSpace(title + "\n" + body.String)
		for _, c := range ai.Chunk(text, 700) {
			out = append(out, ai.Passage{SourceKind: "announcement", SourceID: id, Title: "ประกาศ: " + title, Updated: at, Category: ai.CatAnnounce, Level: ai.Internal, Text: c, Link: "/announcements"})
		}
	}
	return out, rows.Err()
}

// syntheticSpaceAccess: may a made-up asker read a wiki space? Admins manage
// every space; others read organization-wide spaces and spaces given to one of
// their departments (or a department above it).
func (s *Server) syntheticSpaceAccess(ctx context.Context, spaceID, vis string, a asker) (bool, error) {
	if roleRank[a.Role] >= roleRank["admin"] || vis == "org_view" || vis == "org_edit" {
		return true, nil
	}
	if vis != "departments" || len(a.Departments) == 0 {
		return false, nil
	}
	args := []any{spaceID}
	for _, d := range a.Departments {
		args = append(args, d)
	}
	var n int
	err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM wiki_space_departments WHERE space_id = ? AND department_id IN (?`+strings.Repeat(`,?`, len(a.Departments)-1)+`)`, args...).Scan(&n)
	return n > 0, err
}
