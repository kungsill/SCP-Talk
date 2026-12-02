package api

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

// /mcp on the meeting site: a Model Context Protocol server (Streamable HTTP,
// answered as plain JSON, no sessions) through which a person's own AI app
// reads the meetings that person can see and, for hosts, saves the summary.
// Tokens come from oauth.go and reach nothing else in SCP Talk.

var mcpVersions = []string{"2025-06-18", "2025-03-26", "2024-11-05"}

const mcpInstructions = `SCP Meeting: the meetings of a Thai hospital's SCP Talk, as the signed-in person sees them.
Times are Asia/Bangkok. Find a meeting with list_meetings, read what was said with get_transcript
(each line is "[HH:MM] speaker: text", turned from speech into text by the speakers' browsers, so expect
mistakes in names and medical terms), and the agenda and people with get_meeting. Write summaries in Thai
unless asked otherwise. Call save_summary only when the person asks to save it; only hosts can.`

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

// GET /mcp: this server sends nothing on its own, so there is no stream to open.
func (s *Server) mcpGet(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireMeetingSite(); err != nil {
		return err
	}
	oauthCORS(w)
	w.Header().Set("Allow", "POST, OPTIONS")
	w.WriteHeader(405)
	return nil
}

// POST /mcp
func (s *Server) mcpPost(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireMeetingSite(); err != nil {
		return err
	}
	caller, ok := s.mcpAuth(w, r)
	if !ok {
		return nil
	}
	oauthCORS(w)
	if !s.limiter.allow("mcp:"+caller.UserID, 120) {
		writeJSON(w, 429, rpcResponse{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcError{-32000, "too many requests; wait a minute"}})
		return nil
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 256<<10))
	if err != nil {
		writeJSON(w, 413, rpcResponse{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcError{-32600, "request too large"}})
		return nil
	}
	body = []byte(strings.TrimSpace(string(body)))
	batch := len(body) > 0 && body[0] == '['
	var reqs []rpcRequest
	if batch {
		err = json.Unmarshal(body, &reqs)
	} else {
		var one rpcRequest
		err = json.Unmarshal(body, &one)
		reqs = []rpcRequest{one}
	}
	if err != nil || len(reqs) == 0 {
		writeJSON(w, 400, rpcResponse{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcError{-32700, "parse error"}})
		return nil
	}
	var out []rpcResponse
	for _, q := range reqs {
		if len(q.ID) == 0 || string(q.ID) == "null" {
			continue // a notification (initialized, cancelled …): nothing to answer
		}
		res, rerr := s.mcpCall(r, caller, q)
		resp := rpcResponse{JSONRPC: "2.0", ID: q.ID}
		if rerr != nil {
			resp.Error = rerr
		} else {
			resp.Result = res
		}
		out = append(out, resp)
	}
	if len(out) == 0 {
		w.WriteHeader(202)
		return nil
	}
	if batch {
		writeJSON(w, 200, out)
	} else {
		writeJSON(w, 200, out[0])
	}
	return nil
}

func (s *Server) mcpCall(r *http.Request, caller *mcpCaller, q rpcRequest) (any, *rpcError) {
	switch q.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(q.Params, &p)
		v := mcpVersions[0]
		for _, known := range mcpVersions {
			if p.ProtocolVersion == known {
				v = known
			}
		}
		return map[string]any{
			"protocolVersion": v,
			"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo":      map[string]any{"name": "scp-meeting", "title": "SCP Meeting", "version": Version},
			"instructions":    mcpInstructions,
		}, nil
	case "ping":
		return map[string]any{}, nil
	case "tools/list":
		return map[string]any{"tools": mcpTools()}, nil
	case "tools/call":
		var p struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(q.Params, &p); err != nil {
			return nil, &rpcError{-32602, "invalid params"}
		}
		if len(p.Arguments) == 0 {
			p.Arguments = json.RawMessage("{}")
		}
		text, err := s.mcpTool(r, caller, p.Name, p.Arguments)
		if errors.Is(err, errUnknownTool) {
			return nil, &rpcError{-32602, "unknown tool: " + p.Name}
		}
		if err != nil {
			return map[string]any{"content": []map[string]string{{"type": "text", "text": toolErrorText(err)}}, "isError": true}, nil
		}
		return map[string]any{"content": []map[string]string{{"type": "text", "text": text}}}, nil
	case "resources/list":
		return map[string]any{"resources": []any{}}, nil
	case "prompts/list":
		return map[string]any{"prompts": []any{}}, nil
	}
	return nil, &rpcError{-32601, "method not found: " + q.Method}
}

var errUnknownTool = errors.New("unknown tool")

// toolErrorText turns a server error into words the AI can pass on.
func toolErrorText(err error) string {
	var ae *apiError
	if errors.As(err, &ae) {
		if ae.Status == 404 {
			return "ไม่พบการประชุมนี้ หรือคุณไม่ได้อยู่ในรายชื่อผู้เข้าร่วม (meeting not found or not shared with you)"
		}
		return ae.Message
	}
	if errors.Is(err, errNotFound) || errors.Is(err, sql.ErrNoRows) {
		return "ไม่พบการประชุมนี้ หรือคุณไม่ได้อยู่ในรายชื่อผู้เข้าร่วม (meeting not found or not shared with you)"
	}
	return "เกิดข้อผิดพลาดในระบบ ลองใหม่อีกครั้ง"
}

func schema(props map[string]any, required ...string) map[string]any {
	s := map[string]any{"type": "object", "properties": props, "additionalProperties": false}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

func mcpTools() []map[string]any {
	str := func(desc string) map[string]any { return map[string]any{"type": "string", "description": desc} }
	ro := map[string]any{"readOnlyHint": true, "openWorldHint": false}
	return []map[string]any{
		{
			"name": "list_meetings", "title": "รายการประชุม",
			"description": "List the meetings the signed-in person organizes or is invited to, between two dates (default: 30 days back to 30 days ahead). " +
				"Returns id, title, start/end (Asia/Bangkok), organizer, status, how many transcript lines exist and whether a summary is saved.",
			"inputSchema": schema(map[string]any{
				"from":  str("First day, YYYY-MM-DD (Asia/Bangkok)"),
				"to":    str("Last day, YYYY-MM-DD (Asia/Bangkok)"),
				"query": str("Words that must appear in the title (optional)"),
			}),
			"annotations": ro,
		},
		{
			"name": "get_meeting", "title": "รายละเอียดการประชุม",
			"description": "One meeting: title, agenda/description, place, time, organizer, invited people and their answers, who joined the online room and when (organizer only), and the saved summary if any.",
			"inputSchema": schema(map[string]any{"meeting_id": str("Meeting id from list_meetings")}, "meeting_id"),
			"annotations": ro,
		},
		{
			"name": "get_transcript", "title": "ข้อความจากการประชุม",
			"description": "What was said in the meeting, one line per sentence: \"[HH:MM] speaker: text\". Made by each speaker's browser from their microphone, so it can contain recognition mistakes. Long meetings come in pages (offset, limit).",
			"inputSchema": schema(map[string]any{
				"meeting_id": str("Meeting id from list_meetings"),
				"offset":     map[string]any{"type": "integer", "minimum": 0, "description": "Skip this many lines (default 0)"},
				"limit":      map[string]any{"type": "integer", "minimum": 1, "maximum": 3000, "description": "At most this many lines (default 1500)"},
			}, "meeting_id"),
			"annotations": ro,
		},
		{
			"name": "save_summary", "title": "บันทึกสรุปการประชุม",
			"description": "Save the meeting's summary (minutes) to SCP Talk, replacing any earlier one; everyone in the meeting can read it on the meeting page. Only the organizer or a co-host may save. Call only when the person asks.",
			"inputSchema": schema(map[string]any{
				"meeting_id": str("Meeting id from list_meetings"),
				"summary":    str("The summary text (plain text or simple Markdown, up to 20,000 characters)"),
			}, "meeting_id", "summary"),
			"annotations": map[string]any{"readOnlyHint": false, "destructiveHint": true, "idempotentHint": true, "openWorldHint": false},
		},
	}
}

func bkk(ms int64) string { return time.UnixMilli(ms).In(bangkok).Format("2006-01-02 15:04") }

var meetingStatusText = map[string]string{"scheduled": "นัดไว้", "cancelled": "ยกเลิก"}

func (s *Server) mcpTool(r *http.Request, c *mcpCaller, name string, raw json.RawMessage) (string, error) {
	ctx := r.Context()
	var a struct {
		From      string `json:"from"`
		To        string `json:"to"`
		Query     string `json:"query"`
		MeetingID string `json:"meeting_id"`
		Offset    int    `json:"offset"`
		Limit     int    `json:"limit"`
		Summary   string `json:"summary"`
	}
	if err := json.Unmarshal(raw, &a); err != nil {
		return "", badRequest("arguments ไม่ถูกต้อง")
	}
	s.Log.Info("mcp tool", "user", c.UserID, "app", c.ClientName, "tool", name, "meeting", a.MeetingID)
	switch name {
	case "list_meetings":
		day := func(v string, def time.Time) (time.Time, error) {
			if v == "" {
				return def, nil
			}
			return time.ParseInLocation("2006-01-02", v, bangkok)
		}
		today := time.Now().In(bangkok).Truncate(24 * time.Hour)
		from, err := day(a.From, today.AddDate(0, 0, -30))
		if err != nil {
			return "", badRequest("from ต้องเป็น YYYY-MM-DD")
		}
		to, err := day(a.To, today.AddDate(0, 0, 30))
		if err != nil {
			return "", badRequest("to ต้องเป็น YYYY-MM-DD")
		}
		to = to.AddDate(0, 0, 1)
		if !to.After(from) || to.Sub(from) > 400*24*time.Hour {
			return "", badRequest("ช่วงวันที่ต้องไม่เกิน 400 วัน และ from ต้องมาก่อน to")
		}
		ids, err := queryStrings(ctx, s.DB, `SELECT m.id FROM meetings m JOIN meeting_participants p ON p.meeting_id = m.id AND p.user_id = ?
			WHERE m.end_at >= ? AND m.start_at < ? ORDER BY m.start_at LIMIT 500`, c.UserID, from.UnixMilli(), to.UnixMilli())
		if err != nil {
			return "", err
		}
		type item struct {
			ID              string `json:"meeting_id"`
			Title           string `json:"title"`
			Start           string `json:"start"`
			End             string `json:"end"`
			Organizer       string `json:"organizer"`
			Status          string `json:"status"`
			Location        string `json:"location,omitempty"`
			TranscriptLines int    `json:"transcript_lines"`
			HasSummary      bool   `json:"has_summary"`
		}
		out := []item{}
		q := strings.ToLower(strings.TrimSpace(a.Query))
		for _, id := range ids {
			m, err := s.loadMeeting(ctx, s.DB, id, c.UserID)
			if err != nil {
				return "", err
			}
			if q != "" && !strings.Contains(strings.ToLower(m.Title+" "+m.Description), q) {
				continue
			}
			it := item{ID: m.ID, Title: m.Title, Start: bkk(m.StartAt), End: bkk(m.EndAt), Organizer: m.OrganizerName, Status: m.Status, Location: m.Location}
			if t, ok := meetingStatusText[m.Status]; ok {
				it.Status = t
			}
			_ = s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM meeting_transcripts WHERE meeting_id = ?`, m.ID).Scan(&it.TranscriptLines)
			var n int
			_ = s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM meeting_summaries WHERE meeting_id = ?`, m.ID).Scan(&n)
			it.HasSummary = n > 0
			out = append(out, it)
			if len(out) == 100 {
				break
			}
		}
		b, _ := json.MarshalIndent(map[string]any{"from": from.Format("2006-01-02"), "to": to.AddDate(0, 0, -1).Format("2006-01-02"), "meetings": out}, "", " ")
		return string(b), nil

	case "get_meeting":
		m, err := s.loadMeeting(ctx, s.DB, a.MeetingID, c.UserID)
		if err != nil {
			return "", err
		}
		type person struct {
			Name     string `json:"name"`
			Response string `json:"response"`
			Role     string `json:"role,omitempty"`
		}
		people := []person{}
		for _, p := range m.Participants {
			role := p.Role
			if p.UserID == m.OrganizerID {
				role = "organizer"
			}
			people = append(people, person{p.DisplayName, p.Response, role})
		}
		out := map[string]any{
			"meeting_id": m.ID, "title": m.Title, "description": m.Description, "location": m.Location,
			"start": bkk(m.StartAt), "end": bkk(m.EndAt), "organizer": m.OrganizerName, "status": m.Status,
			"room_ended": m.RoomClosed, "transcription_on": m.Transcribe, "invited": people,
		}
		var lines int
		_ = s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM meeting_transcripts WHERE meeting_id = ?`, m.ID).Scan(&lines)
		out["transcript_lines"] = lines
		if m.OrganizerID == c.UserID {
			rows, err := s.DB.Query(ctx, `SELECT u.display_name, a.joined_at, a.left_at FROM meeting_attendance a JOIN users u ON u.id = a.user_id WHERE a.meeting_id = ? ORDER BY a.joined_at`, m.ID)
			if err == nil {
				joined := []map[string]string{}
				for rows.Next() {
					var n string
					var in int64
					var left *int64
					if rows.Scan(&n, &in, &left) == nil {
						e := map[string]string{"name": n, "joined": bkk(in)}
						if left != nil {
							e["left"] = bkk(*left)
						}
						joined = append(joined, e)
					}
				}
				rows.Close()
				out["joined_online"] = joined
			}
		}
		if sm, err := s.summaryOf(ctx, m.ID); err == nil && sm != nil {
			out["summary"] = map[string]any{"text": sm.Text, "by": sm.AuthorName, "saved": bkk(sm.UpdatedAt)}
		}
		b, _ := json.MarshalIndent(out, "", " ")
		return string(b), nil

	case "get_transcript":
		m, err := s.loadMeeting(ctx, s.DB, a.MeetingID, c.UserID)
		if err != nil {
			return "", err
		}
		lines, err := s.transcriptLines(ctx, m.ID)
		if err != nil {
			return "", err
		}
		s.audit(ctx, s.DB, r, m.OrgID, "mcp.transcript_read", m.ID, c.ClientName)
		if len(lines) == 0 {
			if !m.Transcribe {
				return "ไม่มีข้อความจากการประชุมนี้: ผู้จัดปิดการถอดเสียงไว้ (no transcript: transcription is off for this meeting)", nil
			}
			return "ยังไม่มีข้อความจากการประชุมนี้ (no transcript yet: nobody spoke with transcription on)", nil
		}
		limit := a.Limit
		if limit <= 0 || limit > 3000 {
			limit = 1500
		}
		off := a.Offset
		if off < 0 || off > len(lines) {
			off = 0
		}
		end := min(off+limit, len(lines))
		var b strings.Builder
		fmt.Fprintf(&b, "%s · %s ถึง %s\n\n", m.Title, bkk(m.StartAt), bkk(m.EndAt))
		for _, l := range lines[off:end] {
			fmt.Fprintf(&b, "[%s] %s: %s\n", time.UnixMilli(l.At).In(bangkok).Format("15:04"), l.Speaker, l.Text)
		}
		fmt.Fprintf(&b, "\n(lines %d-%d of %d", off+1, end, len(lines))
		if end < len(lines) {
			fmt.Fprintf(&b, "; call again with offset %d for the rest", end)
		}
		b.WriteString(")")
		return b.String(), nil

	case "save_summary":
		m, err := s.loadMeeting(ctx, s.DB, a.MeetingID, c.UserID)
		if err != nil {
			return "", err
		}
		if strings.TrimSpace(a.Summary) == "" {
			return "", badRequest("summary ว่างเปล่า")
		}
		if utf8.RuneCountInString(a.Summary) > maxSummaryRunes {
			return "", badRequest("สรุปยาวเกิน 20,000 ตัวอักษร")
		}
		if err := s.saveSummary(ctx, r, m, c.UserID, "mcp:"+c.ClientName, a.Summary); err != nil {
			return "", err
		}
		link := ""
		if s.meetingBase() != "" {
			link = " " + s.meetingBase() + "/meetings/" + m.ID
		}
		return "บันทึกสรุปการประชุม \"" + m.Title + "\" แล้ว ผู้เข้าร่วมดูได้ที่หน้าการประชุม" + link, nil
	}
	return "", errUnknownTool
}
