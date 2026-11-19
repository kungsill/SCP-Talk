package staff

import (
	"context"

	"scptalk/server/internal/auth"
	"scptalk/server/internal/db"
)

// LinkReport holds counts only.
type LinkReport struct {
	Linked   int `json:"linked"`   // accounts that now hold their sealed national ID
	NotFound int `json:"notFound"` // valid IDs with no account (not imported)
	Invalid  int `json:"invalid"`  // rows without a valid national ID
}

// LinkNationalIDs stores the sealed national ID on each account whose ID login
// matches a row. Nothing else about the account changes.
func LinkNationalIDs(ctx context.Context, d *db.DB, key []byte, rows []Row, dryRun bool) (LinkReport, error) {
	var rep LinkReport
	err := d.InTx(ctx, func(tx *db.Tx) error {
		for _, r := range rows {
			id, ok := auth.NormalizeNationalID(r.NationalID)
			if !ok || !auth.ValidNationalID(id) {
				rep.Invalid++
				continue
			}
			sealed, err := auth.SealNationalID(key, id)
			if err != nil {
				return err
			}
			res, err := tx.Exec(ctx, `UPDATE users SET national_id_enc = ? WHERE login_key = ?`, sealed, auth.LoginKey(key, id))
			if err != nil {
				return err
			}
			if n, _ := res.RowsAffected(); n > 0 {
				rep.Linked++
			} else {
				rep.NotFound++
			}
		}
		if dryRun {
			return errDryRun
		}
		return nil
	})
	if err == errDryRun {
		err = nil
	}
	return rep, err
}
