package api

import (
	"database/sql"
	"errors"
	"net/http"
	"sort"
	"sync"
	"time"
)

// Who has a Drive file open in SCP Office online. The editing page says so every
// half minute (POST) and when it closes (DELETE); an editor not heard from for
// editingTTL has gone. Kept in memory: it is advisory, and a restart only forgets
// who is editing for a moment. (A split API deployment would need a shared store.)

const editingTTL = 90 * time.Second

type fileEditor struct {
	name  string
	since time.Time
	seen  time.Time
}

type editingRegistry struct {
	mu    sync.Mutex
	files map[string]map[string]*fileEditor // file id -> user id -> editor
}

// touch records that user is editing file and returns the other editors, oldest first.
func (g *editingRegistry) touch(file, user, name string, now time.Time) []map[string]any {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.files == nil {
		g.files = map[string]map[string]*fileEditor{}
	}
	for id, eds := range g.files { // forget the ones that went quiet
		for u, ed := range eds {
			if now.Sub(ed.seen) > editingTTL {
				delete(eds, u)
			}
		}
		if len(eds) == 0 {
			delete(g.files, id)
		}
	}
	eds := g.files[file]
	if eds == nil {
		eds = map[string]*fileEditor{}
		g.files[file] = eds
	}
	if ed := eds[user]; ed != nil {
		ed.seen, ed.name = now, name
	} else {
		eds[user] = &fileEditor{name: name, since: now, seen: now}
	}
	others := make([]map[string]any, 0, len(eds)-1)
	for u, ed := range eds {
		if u != user {
			others = append(others, map[string]any{"userId": u, "name": ed.name, "since": ed.since.UnixMilli()})
		}
	}
	sort.Slice(others, func(i, j int) bool { return others[i]["since"].(int64) < others[j]["since"].(int64) })
	return others
}

func (g *editingRegistry) leave(file, user string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if eds := g.files[file]; eds != nil {
		delete(eds, user)
		if len(eds) == 0 {
			delete(g.files, file)
		}
	}
}

// fileEditing: POST /api/v1/files/{id}/editing — I have it open; who else does, and
// which version is current (to warn before saving over someone else's save).
func (s *Server) fileEditing(w http.ResponseWriter, r *http.Request) error {
	ctx, me := r.Context(), userID(r)
	f, _, _, _, err := s.orgFileAccess(r, r.PathValue("id"))
	if errors.Is(err, sql.ErrNoRows) || (err == nil && f.Deleted) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	var name string
	var version int
	if err := s.DB.QueryRow(ctx, `SELECT display_name FROM users WHERE id = ?`, me).Scan(&name); err != nil {
		return err
	}
	if err := s.DB.QueryRow(ctx, `SELECT version_no FROM files WHERE id = ?`, f.ID).Scan(&version); err != nil {
		return err
	}
	writeJSON(w, 200, map[string]any{"editors": s.editing.touch(f.ID, me, name, time.Now()), "versionNo": version})
	return nil
}

// leaveFileEditing: DELETE /api/v1/files/{id}/editing — I closed it.
func (s *Server) leaveFileEditing(w http.ResponseWriter, r *http.Request) error {
	s.editing.leave(r.PathValue("id"), userID(r))
	w.WriteHeader(http.StatusNoContent)
	return nil
}
