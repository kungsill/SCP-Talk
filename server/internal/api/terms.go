package api

import "net/http"

// TermsVersion is the current terms of use and privacy notice (the text lives
// in the web client, web/src/lib/terms.ts). Bump both together when the text
// changes: everyone is asked to accept the new version on their next visit.
const TermsVersion = "2026-11-19"

// termsVersion is what people are asked to accept ("" when switched off).
func (s *Server) termsVersion() string {
	if s.Cfg.TermsOff {
		return ""
	}
	return TermsVersion
}

// POST /api/v1/me/terms {"version": "..."}: I accept the terms and privacy
// notice. Kept with the time and IP in the audit log as the consent record.
func (s *Server) acceptTerms(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Version string `json:"version"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.Version != TermsVersion {
		return errf(409, "terms_outdated", "ข้อกำหนดมีฉบับใหม่ กรุณาโหลดหน้าใหม่แล้วอ่านอีกครั้ง")
	}
	ctx := r.Context()
	if _, err := s.DB.Exec(ctx, `UPDATE users SET terms_version = ?, terms_accepted_at = ? WHERE id = ?`, in.Version, now(), userID(r)); err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, "", "auth.terms_accepted", userID(r), in.Version)
	return s.getMe(w, r)
}
