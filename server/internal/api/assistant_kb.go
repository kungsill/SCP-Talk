package api

import (
	"archive/zip"
	"bytes"
	"context"
	"database/sql"
	"encoding/xml"
	"io"
	"net/http"
	"os"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"scptalk/server/internal/ai"
	"scptalk/server/internal/db"
)

// Knowledge base for น้องชมพู: documents an admin uploads (PDF, Word, Excel,
// text) with a category, owning department, data level, audience, version
// and validity dates. Text is split into passages for retrieval.

const maxKBText = 2 << 20 // characters of text kept per document

type kbDocDTO struct {
	ID             string   `json:"id"`
	Title          string   `json:"title"`
	Category       string   `json:"category"`
	DepartmentID   *string  `json:"departmentId"`
	DepartmentName string   `json:"departmentName"`
	Classification string   `json:"classification"`
	Audience       string   `json:"audience"`
	DepartmentIDs  []string `json:"departmentIds"`
	UserIDs        []string `json:"userIds"`
	Version        string   `json:"version"`
	EffectiveAt    *int64   `json:"effectiveAt"`
	ExpiresAt      *int64   `json:"expiresAt"`
	FileID         *string  `json:"fileId"`
	FileName       string   `json:"fileName"`
	Status         string   `json:"status"`
	ReplacesID     *string  `json:"replacesId"`
	Chunks         int      `json:"chunks"`
	EvalOnly       bool     `json:"evalOnly"` // permission-test document of the evaluation room
	CreatedBy      string   `json:"createdBy"`
	UpdatedAt      int64    `json:"updatedAt"`
}

const kbCols = `d.id,d.title,d.category,d.department_id,COALESCE(dp.name,''),d.classification,d.audience,d.version,d.effective_at,d.expires_at,d.file_id,COALESCE(f.name,''),d.status,d.replaces_id,d.chunk_count,d.eval_only,COALESCE(u.display_name,''),d.updated_at`
const kbFrom = ` FROM kb_documents d LEFT JOIN departments dp ON dp.id=d.department_id LEFT JOIN files f ON f.id=d.file_id LEFT JOIN users u ON u.id=d.created_by `

func scanKB(row scanner) (*kbDocDTO, error) {
	var d kbDocDTO
	var dep, file, replaces sql.NullString
	var eff, exp sql.NullInt64
	if err := row.Scan(&d.ID, &d.Title, &d.Category, &dep, &d.DepartmentName, &d.Classification, &d.Audience, &d.Version, &eff, &exp, &file, &d.FileName, &d.Status, &replaces, &d.Chunks, &d.EvalOnly, &d.CreatedBy, &d.UpdatedAt); err != nil {
		return nil, err
	}
	d.DepartmentID, d.FileID, d.ReplacesID = ptr(dep), ptr(file), ptr(replaces)
	if eff.Valid {
		d.EffectiveAt = &eff.Int64
	}
	if exp.Valid {
		d.ExpiresAt = &exp.Int64
	}
	d.DepartmentIDs, d.UserIDs = []string{}, []string{}
	return &d, nil
}

func (s *Server) kbAudience(ctx context.Context, d *kbDocDTO) error {
	for _, q := range []struct {
		sql string
		dst *[]string
	}{{`SELECT department_id FROM kb_document_departments WHERE document_id=?`, &d.DepartmentIDs}, {`SELECT user_id FROM kb_document_users WHERE document_id=?`, &d.UserIDs}} {
		rows, err := s.DB.Query(ctx, q.sql, d.ID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil {
				*q.dst = append(*q.dst, id)
			}
		}
		rows.Close()
	}
	return nil
}

// listKB: GET /api/v1/assistant/kb?orgId=&status=active|archived (admins).
func (s *Server) listKB(w http.ResponseWriter, r *http.Request) error {
	orgID := r.URL.Query().Get("orgId")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	status := r.URL.Query().Get("status")
	if status != "archived" {
		status = "active"
	}
	rows, err := s.DB.Query(r.Context(), `SELECT `+kbCols+kbFrom+` WHERE d.org_id=? AND d.status=? ORDER BY d.category, d.title`, orgID, status)
	if err != nil {
		return err
	}
	var out []*kbDocDTO
	for rows.Next() {
		d, err := scanKB(rows)
		if err != nil {
			rows.Close()
			return err
		}
		out = append(out, d)
	}
	rows.Close()
	for _, d := range out {
		if err := s.kbAudience(r.Context(), d); err != nil {
			return err
		}
	}
	if out == nil {
		out = []*kbDocDTO{}
	}
	writeJSON(w, 200, out)
	return nil
}

type kbInput struct {
	OrgID          string   `json:"orgId"`
	Title          string   `json:"title"`
	Category       string   `json:"category"`
	DepartmentID   string   `json:"departmentId"`
	Classification string   `json:"classification"`
	Audience       string   `json:"audience"`
	DepartmentIDs  []string `json:"departmentIds"`
	UserIDs        []string `json:"userIds"`
	Version        string   `json:"version"`
	EffectiveAt    *int64   `json:"effectiveAt"`
	ExpiresAt      *int64   `json:"expiresAt"`
	FileID         string   `json:"fileId"`
	Text           string   `json:"text"` // text the browser read from a PDF
	ReplacesID     string   `json:"replacesId"`
}

func (s *Server) checkKBInput(ctx context.Context, in *kbInput) error {
	in.Title = clip(strings.TrimSpace(in.Title), 200)
	if in.Title == "" {
		return badRequest("ตั้งชื่อเอกสาร")
	}
	if !ai.ValidCategory(in.Category) {
		return badRequest("เลือกหมวดเอกสาร")
	}
	if in.Classification != "public" && in.Classification != "internal" && in.Classification != "restricted" {
		return badRequest("เลือกระดับข้อมูล")
	}
	switch in.Audience {
	case "org", "admins":
		in.DepartmentIDs, in.UserIDs = nil, nil
	case "departments":
		if len(in.DepartmentIDs) == 0 {
			return badRequest("เลือกหน่วยงานที่ใช้เอกสารนี้ได้")
		}
		in.UserIDs = nil
		if err := checkDepartments(ctx, s.DB, in.OrgID, in.DepartmentIDs); err != nil {
			return err
		}
	case "users":
		if len(in.UserIDs) == 0 || len(in.UserIDs) > 500 {
			return badRequest("เลือกบุคคลที่ใช้เอกสารนี้ได้")
		}
		in.DepartmentIDs = nil
		if err := s.validateOrgUsers(ctx, s.DB, in.OrgID, in.UserIDs); err != nil {
			return err
		}
	default:
		return badRequest("เลือกผู้ที่ใช้เอกสารนี้ได้")
	}
	if in.DepartmentID != "" {
		if err := checkDepartments(ctx, s.DB, in.OrgID, []string{in.DepartmentID}); err != nil {
			return err
		}
	}
	in.Version = clip(strings.TrimSpace(in.Version), 30)
	if in.Version == "" {
		in.Version = "1"
	}
	if in.EffectiveAt != nil && in.ExpiresAt != nil && *in.ExpiresAt <= *in.EffectiveAt {
		return badRequest("วันหมดอายุต้องหลังวันเริ่มใช้")
	}
	return nil
}

// createKB: POST /api/v1/assistant/kb: a document from a file uploaded with
// ?assistantKb=<org>, optionally replacing an older version.
func (s *Server) createKB(w http.ResponseWriter, r *http.Request) error {
	var in kbInput
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, in.OrgID, "admin"); err != nil {
		return err
	}
	ctx, me := r.Context(), userID(r)
	if err := s.checkKBInput(ctx, &in); err != nil {
		return err
	}
	var name, key string
	if err := s.DB.QueryRow(ctx, `SELECT name, storage_key FROM files f WHERE f.id=? AND f.uploader_id=? AND f.deleted_at IS NULL AND f.conversation_id IS NULL AND f.org_id IS NULL
		AND NOT EXISTS (SELECT 1 FROM kb_documents k WHERE k.file_id=f.id)
		AND NOT EXISTS (SELECT 1 FROM announcement_files af WHERE af.file_id=f.id)
		AND NOT EXISTS (SELECT 1 FROM wiki_space_files sf WHERE sf.file_id=f.id)`, in.FileID, me).Scan(&name, &key); err != nil {
		if err == sql.ErrNoRows {
			return badRequest("ไฟล์ไม่ถูกต้อง อัปโหลดใหม่อีกครั้ง")
		}
		return err
	}
	text, err := s.extractText(name, s.storagePath(key), in.Text)
	if err != nil {
		return err
	}
	chunks := ai.Chunk(text, 700)
	if len(chunks) == 0 {
		return badRequest("ไม่พบข้อความในไฟล์ (ไฟล์สแกนเป็นภาพยังอ่านไม่ได้ ใช้ไฟล์ที่มีข้อความ)")
	}
	id := newID()
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if in.ReplacesID != "" {
			res, err := tx.Exec(ctx, `UPDATE kb_documents SET status='archived', updated_at=? WHERE id=? AND org_id=? AND status='active' AND eval_only = FALSE`, now(), in.ReplacesID, in.OrgID)
			if err != nil {
				return err
			}
			if n, _ := res.RowsAffected(); n == 0 {
				return badRequest("ไม่พบฉบับเดิมที่จะแทนที่")
			}
		}
		var dep, replaces any
		if in.DepartmentID != "" {
			dep = in.DepartmentID
		}
		if in.ReplacesID != "" {
			replaces = in.ReplacesID
		}
		if _, err := tx.Exec(ctx, `INSERT INTO kb_documents (id,org_id,title,category,department_id,classification,audience,version,effective_at,expires_at,file_id,status,replaces_id,chunk_count,created_by,created_at,updated_at)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,'active',?,?,?,?,?)`,
			id, in.OrgID, in.Title, in.Category, dep, in.Classification, in.Audience, in.Version, in.EffectiveAt, in.ExpiresAt, in.FileID, replaces, len(chunks), me, now(), now()); err != nil {
			return err
		}
		if err := setKBAudience(ctx, tx, id, in); err != nil {
			return err
		}
		for i, c := range chunks {
			if _, err := tx.Exec(ctx, `INSERT INTO kb_chunks (document_id,seq,text) VALUES (?,?,?)`, id, i, c); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, in.OrgID, "assistant.kb_create", id, in.Title+" · "+in.Classification)
	d, err := scanKB(s.DB.QueryRow(ctx, `SELECT `+kbCols+kbFrom+` WHERE d.id=?`, id))
	if err != nil {
		return err
	}
	_ = s.kbAudience(ctx, d)
	writeJSON(w, 201, d)
	return nil
}

func setKBAudience(ctx context.Context, tx *db.Tx, id string, in kbInput) error {
	if _, err := tx.Exec(ctx, `DELETE FROM kb_document_departments WHERE document_id=?`, id); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM kb_document_users WHERE document_id=?`, id); err != nil {
		return err
	}
	for _, d := range in.DepartmentIDs {
		if _, err := tx.Exec(ctx, `INSERT INTO kb_document_departments (document_id,department_id) VALUES (?,?) ON CONFLICT DO NOTHING`, id, d); err != nil {
			return err
		}
	}
	for _, u := range in.UserIDs {
		if _, err := tx.Exec(ctx, `INSERT INTO kb_document_users (document_id,user_id) VALUES (?,?) ON CONFLICT DO NOTHING`, id, u); err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) kbOrg(r *http.Request) (string, error) {
	var org string
	if err := s.DB.QueryRow(r.Context(), `SELECT org_id FROM kb_documents WHERE id=?`, r.PathValue("did")).Scan(&org); err != nil {
		if err == sql.ErrNoRows {
			return "", errNotFound
		}
		return "", err
	}
	_, err := s.requireOrg(r, org, "admin")
	return org, err
}

// updateKB: PUT /api/v1/assistant/kb/{did}: details and audience (the text stays; upload a new version to change it).
func (s *Server) updateKB(w http.ResponseWriter, r *http.Request) error {
	org, err := s.kbOrg(r)
	if err != nil {
		return err
	}
	var in kbInput
	if err := decode(r, &in); err != nil {
		return err
	}
	in.OrgID = org
	ctx, id := r.Context(), r.PathValue("did")
	if err := s.checkKBInput(ctx, &in); err != nil {
		return err
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		var dep any
		if in.DepartmentID != "" {
			dep = in.DepartmentID
		}
		if _, err := tx.Exec(ctx, `UPDATE kb_documents SET title=?,category=?,department_id=?,classification=?,audience=?,version=?,effective_at=?,expires_at=?,updated_at=? WHERE id=?`,
			in.Title, in.Category, dep, in.Classification, in.Audience, in.Version, in.EffectiveAt, in.ExpiresAt, now(), id); err != nil {
			return err
		}
		return setKBAudience(ctx, tx, id, in)
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, org, "assistant.kb_update", id, in.Title+" · "+in.Classification+" · "+in.Audience)
	d, err := scanKB(s.DB.QueryRow(ctx, `SELECT `+kbCols+kbFrom+` WHERE d.id=?`, id))
	if err != nil {
		return err
	}
	_ = s.kbAudience(ctx, d)
	writeJSON(w, 200, d)
	return nil
}

// archiveKB: DELETE /api/v1/assistant/kb/{did}: stop using it (kept for the record).
func (s *Server) archiveKB(w http.ResponseWriter, r *http.Request) error {
	org, err := s.kbOrg(r)
	if err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE kb_documents SET status='archived', updated_at=? WHERE id=?`, now(), r.PathValue("did")); err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, org, "assistant.kb_archive", r.PathValue("did"), "")
	w.WriteHeader(204)
	return nil
}

// searchKBTest: POST /api/v1/assistant/kb/search {orgId,q}: what น้องชมพู
// would find for the admin asking (no AI call).
func (s *Server) searchKBTest(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID string `json:"orgId"`
		Q     string `json:"q"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, in.OrgID, "admin"); err != nil {
		return err
	}
	who, err := s.askerFor(r.Context(), in.OrgID, userID(r))
	if err != nil {
		return err
	}
	a := ai.Analyze(in.Q)
	passages, err := s.knowledgeFor(r.Context(), in.OrgID, who, in.Q, false, false)
	if err != nil {
		return err
	}
	type hit struct {
		Title, Kind, Level, Snippet, Link string
		Score                             float64
	}
	hits := []hit{}
	for _, p := range passages {
		hits = append(hits, hit{p.Title, p.SourceKind, p.Level.String(), clip(p.Text, 240), p.Link, p.Score})
	}
	writeJSON(w, 200, map[string]any{"category": a.Category, "task": a.Task, "level": ai.RequestLevel(a, passages).String(), "needsSources": a.NeedsSources, "refused": a.Refusal != "", "hits": hits})
	return nil
}

// canSeeKBFile: the original file of a document the user may read.
func (s *Server) canSeeKBFile(ctx context.Context, fileID, uid string) bool {
	var id, org string
	if s.DB.QueryRow(ctx, `SELECT id, org_id FROM kb_documents WHERE file_id=?`, fileID).Scan(&id, &org) != nil {
		return false
	}
	a, err := s.askerFor(ctx, org, uid)
	if err != nil {
		return false
	}
	ok, err := s.kbReadable(ctx, id, org, a)
	return err == nil && ok
}

// asker: whose rights a question is answered with. For a member, built by
// askerFor; the evaluation room also makes them up (no UserID, chosen
// departments). Departments already include the departments above them.
type asker struct {
	UserID, Role string
	Departments  []string
	// Synthetic: a made-up asker of the evaluation room (no member behind it).
	Synthetic bool
}

// askerFor: a member's rights; Role is "" when uid is not an active member.
func (s *Server) askerFor(ctx context.Context, orgID, uid string) (asker, error) {
	role, err := orgRole(ctx, s.DB, orgID, uid)
	if err != nil || role == "" {
		return asker{}, err
	}
	chain, err := s.departmentChain(ctx, orgID, uid)
	if err != nil {
		return asker{}, err
	}
	return asker{UserID: uid, Role: role, Departments: chain}, nil
}

// kbReadable: may this asker read the document?
func (s *Server) kbReadable(ctx context.Context, docID, orgID string, a asker) (bool, error) {
	if a.Role == "" {
		return false, nil
	}
	if roleRank[a.Role] >= roleRank["admin"] {
		return true, nil
	}
	var audience string
	if err := s.DB.QueryRow(ctx, `SELECT audience FROM kb_documents WHERE id=? AND org_id=?`, docID, orgID).Scan(&audience); err != nil {
		return false, nil
	}
	switch audience {
	case "org":
		return true, nil
	case "users":
		if a.UserID == "" {
			return false, nil
		}
		var n int
		err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM kb_document_users WHERE document_id=? AND user_id=?`, docID, a.UserID).Scan(&n)
		return n > 0, err
	case "departments":
		for _, d := range a.Departments {
			var n int
			if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM kb_document_departments WHERE document_id=? AND department_id=?`, docID, d).Scan(&n); err != nil {
				return false, err
			}
			if n > 0 {
				return true, nil
			}
		}
	}
	return false, nil
}

// departmentChain: the member's department and every department above it.
func (s *Server) departmentChain(ctx context.Context, orgID, uid string) ([]string, error) {
	var dep sql.NullString
	if err := s.DB.QueryRow(ctx, `SELECT department_id FROM org_members WHERE org_id=? AND user_id=? AND status='active'`, orgID, uid).Scan(&dep); err != nil {
		if err == sql.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	var out []string
	seen := map[string]bool{}
	for d := dep.String; d != "" && !seen[d] && len(out) < 20; {
		seen[d] = true
		out = append(out, d)
		var parent sql.NullString
		if err := s.DB.QueryRow(ctx, `SELECT parent_id FROM departments WHERE id=?`, d).Scan(&parent); err != nil && err != sql.ErrNoRows {
			return nil, err
		}
		d = parent.String
	}
	return out, nil
}

// ---------- text extraction ----------

func (s *Server) extractText(name, file, browserText string) (string, error) {
	ext := strings.ToLower(path.Ext(name))
	var text string
	switch ext {
	case ".txt", ".md", ".csv", ".tsv":
		raw, err := os.ReadFile(file)
		if err != nil {
			return "", err
		}
		if !utf8.Valid(raw) {
			return "", badRequest("ไฟล์ข้อความต้องเป็น UTF-8")
		}
		text = strings.TrimPrefix(string(raw), string(rune(0xFEFF))) // byte-order mark
	case ".docx":
		t, err := docxText(file)
		if err != nil {
			return "", badRequest("อ่านไฟล์ Word ไม่ได้ (รองรับ .docx)")
		}
		text = t
	case ".xlsx":
		t, err := xlsxText(file)
		if err != nil {
			return "", badRequest("อ่านไฟล์ Excel ไม่ได้ (รองรับ .xlsx)")
		}
		text = t
	case ".pdf":
		// The browser reads the PDF's text with the app's PDF reader.
		text = browserText
		if strings.TrimSpace(text) == "" {
			return "", badRequest("ไม่พบข้อความใน PDF (ไฟล์สแกนเป็นภาพยังอ่านไม่ได้)")
		}
	default:
		return "", badRequest("รองรับไฟล์ PDF, Word (.docx), Excel (.xlsx) และข้อความ (.txt, .md, .csv)")
	}
	if utf8.RuneCountInString(text) > maxKBText {
		text = string([]rune(text)[:maxKBText])
	}
	return text, nil
}

func zipEntry(zr *zip.ReadCloser, name string) ([]byte, error) {
	for _, f := range zr.File {
		if f.Name == name {
			rc, err := f.Open()
			if err != nil {
				return nil, err
			}
			defer rc.Close()
			return io.ReadAll(io.LimitReader(rc, 64<<20))
		}
	}
	return nil, os.ErrNotExist
}

// docxText reads the paragraphs of word/document.xml.
func docxText(file string) (string, error) {
	zr, err := zip.OpenReader(file)
	if err != nil {
		return "", err
	}
	defer zr.Close()
	raw, err := zipEntry(zr, "word/document.xml")
	if err != nil {
		return "", err
	}
	var b strings.Builder
	dec := xml.NewDecoder(bytes.NewReader(raw))
	inText := false
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", err
		}
		switch t := tok.(type) {
		case xml.StartElement:
			switch t.Name.Local {
			case "t":
				inText = true
			case "tab":
				b.WriteString("\t")
			case "br":
				b.WriteString("\n")
			}
		case xml.EndElement:
			switch t.Name.Local {
			case "t":
				inText = false
			case "p", "tr":
				b.WriteString("\n")
			case "tc":
				b.WriteString(" | ")
			}
		case xml.CharData:
			if inText {
				b.Write(t)
			}
		}
	}
	return b.String(), nil
}

var sheetRe = regexp.MustCompile(`^xl/worksheets/sheet(\d+)\.xml$`)

// xlsxText reads every sheet as rows of cells separated by " | ".
func xlsxText(file string) (string, error) {
	zr, err := zip.OpenReader(file)
	if err != nil {
		return "", err
	}
	defer zr.Close()
	var shared []string
	if raw, err := zipEntry(zr, "xl/sharedStrings.xml"); err == nil {
		var sst struct {
			SI []struct {
				T string `xml:"t"`
				R []struct {
					T string `xml:"t"`
				} `xml:"r"`
			} `xml:"si"`
		}
		if err := xml.Unmarshal(raw, &sst); err != nil {
			return "", err
		}
		for _, si := range sst.SI {
			t := si.T
			for _, r := range si.R {
				t += r.T
			}
			shared = append(shared, t)
		}
	}
	type sheetFile struct {
		n int
		f *zip.File
	}
	var sheets []sheetFile
	for _, f := range zr.File {
		if m := sheetRe.FindStringSubmatch(f.Name); m != nil {
			n, _ := strconv.Atoi(m[1])
			sheets = append(sheets, sheetFile{n, f})
		}
	}
	sort.Slice(sheets, func(i, j int) bool { return sheets[i].n < sheets[j].n })
	var b strings.Builder
	for _, sh := range sheets {
		raw, err := zipEntry(zr, sh.f.Name)
		if err != nil {
			return "", err
		}
		var ws struct {
			Rows []struct {
				C []struct {
					T  string `xml:"t,attr"`
					V  string `xml:"v"`
					IS struct {
						T string `xml:"t"`
					} `xml:"is"`
				} `xml:"c"`
			} `xml:"sheetData>row"`
		}
		if err := xml.Unmarshal(raw, &ws); err != nil {
			return "", err
		}
		for _, row := range ws.Rows {
			var cells []string
			for _, c := range row.C {
				v := c.V
				switch c.T {
				case "s":
					if i, err := strconv.Atoi(c.V); err == nil && i >= 0 && i < len(shared) {
						v = shared[i]
					}
				case "inlineStr":
					v = c.IS.T
				}
				if v = strings.TrimSpace(v); v != "" {
					cells = append(cells, v)
				}
			}
			if len(cells) > 0 {
				b.WriteString(strings.Join(cells, " | "))
				b.WriteString("\n")
			}
		}
		b.WriteString("\n")
	}
	return b.String(), nil
}
