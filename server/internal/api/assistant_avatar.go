package api

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"os"
	"path/filepath"
	"time"

	"scptalk/server/internal/db"
)

// Built-in profile pictures: น้องชมพู's, and the default for chat bots (SCP
// Bot). Given to accounts that have none, at startup and when the assistant
// is turned on or a bot is created. A picture an admin set is never replaced.

var (
	//go:embed assets/nong-chompoo.webp
	assistantPicture []byte
	//go:embed assets/scp-bot.webp
	botPicture []byte
)

// RunAssistantAvatars gives the built-in pictures to the assistants and chat
// bots that have none yet.
func (s *Server) RunAssistantAvatars(ctx context.Context) {
	for _, set := range []struct {
		query   string
		picture []byte
	}{
		{`SELECT a.user_id FROM ai_assistants a JOIN users u ON u.id = a.user_id WHERE u.avatar_file_id IS NULL`, assistantPicture},
		{`SELECT b.user_id FROM chat_bots b JOIN users u ON u.id = b.user_id WHERE u.avatar_file_id IS NULL`, botPicture},
	} {
		rows, err := s.DB.Query(ctx, set.query)
		if err != nil {
			s.Log.Error("default avatar", "err", err)
			continue
		}
		var ids []string
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil {
				ids = append(ids, id)
			}
		}
		rows.Close()
		for _, id := range ids {
			if err := s.ensureDefaultAvatar(ctx, id, set.picture); err != nil {
				s.Log.Error("default avatar", "err", err)
			}
		}
	}
}

// ensureAssistantAvatar sets น้องชมพู's picture if the account has none.
func (s *Server) ensureAssistantAvatar(ctx context.Context, userID string) error {
	return s.ensureDefaultAvatar(ctx, userID, assistantPicture)
}

// ensureDefaultAvatar sets a built-in WebP picture if the account has none.
func (s *Server) ensureDefaultAvatar(ctx context.Context, userID string, picture []byte) error {
	var has int
	if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE id = ? AND avatar_file_id IS NOT NULL`, userID).Scan(&has); err != nil || has > 0 {
		return err
	}
	id := newID()
	key := time.Now().UTC().Format("2006/01") + "/" + id
	dst := s.storagePath(key)
	if err := os.MkdirAll(filepath.Dir(dst), 0o750); err != nil {
		return err
	}
	if err := os.WriteFile(dst, picture, 0o640); err != nil {
		return err
	}
	sum := sha256.Sum256(picture)
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO files (id, uploader_id, name, mime, size, sha256, storage_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			id, userID, "avatar.webp", "image/webp", len(picture), hex.EncodeToString(sum[:]), key, now()); err != nil {
			return err
		}
		// Only if still empty: never over a picture set meanwhile.
		_, err := tx.Exec(ctx, `UPDATE users SET avatar_file_id = ?, updated_at = ? WHERE id = ? AND avatar_file_id IS NULL`, id, now(), userID)
		return err
	})
	if err != nil {
		os.Remove(dst)
	}
	return err
}
