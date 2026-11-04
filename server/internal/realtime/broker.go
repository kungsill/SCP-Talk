package realtime

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"scptalk/server/internal/db"
)

// LocalBroker delivers in-process. Suitable for a single server instance.
type LocalBroker struct {
	ch chan Envelope
}

func NewLocalBroker() *LocalBroker { return &LocalBroker{ch: make(chan Envelope, 4096)} }

func (b *LocalBroker) Publish(ctx context.Context, env Envelope) error {
	select {
	case b.ch <- env:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(2 * time.Second):
		return fmt.Errorf("local broker queue full")
	}
}

func (b *LocalBroker) Run(ctx context.Context, fn func(Envelope)) error {
	for {
		select {
		case <-ctx.Done():
			return nil
		case env := <-b.ch:
			fn(env)
		}
	}
}

const pgChannel = "scptalk_rt"

// PGBroker stores the payload in rt_events and NOTIFYs the id. Every realtime
// node LISTENs and loads the payload, so payload size is not limited by NOTIFY.
type PGBroker struct {
	DB  *db.DB
	Log *slog.Logger
}

func (b *PGBroker) Publish(ctx context.Context, env Envelope) error {
	payload, err := json.Marshal(env)
	if err != nil {
		return err
	}
	id := uuid.NewString()
	return b.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO rt_events (id, payload, created_at) VALUES (?, ?, ?)`, id, string(payload), time.Now().UnixMilli()); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `SELECT pg_notify(?, ?)`, pgChannel, id)
		return err
	})
}

func (b *PGBroker) Run(ctx context.Context, fn func(Envelope)) error {
	backoff := time.Second
	for ctx.Err() == nil {
		err := b.listen(ctx, fn)
		if ctx.Err() != nil {
			return nil
		}
		b.Log.Error("realtime: postgres listener stopped, retrying", "err", err, "in", backoff)
		select {
		case <-time.After(backoff):
		case <-ctx.Done():
			return nil
		}
		if backoff < 30*time.Second {
			backoff *= 2
		}
	}
	return nil
}

func (b *PGBroker) listen(ctx context.Context, fn func(Envelope)) error {
	conn, err := pgx.Connect(ctx, b.DB.URL)
	if err != nil {
		return err
	}
	defer conn.Close(context.Background())
	if _, err := conn.Exec(ctx, "LISTEN "+pgChannel); err != nil {
		return err
	}
	b.Log.Info("realtime: listening on postgres channel", "channel", pgChannel)
	for {
		n, err := conn.WaitForNotification(ctx)
		if err != nil {
			return err
		}
		var payload string
		if err := b.DB.QueryRow(ctx, `SELECT payload FROM rt_events WHERE id = ?`, n.Payload).Scan(&payload); err != nil {
			b.Log.Warn("realtime: event payload missing", "id", n.Payload, "err", err)
			continue
		}
		var env Envelope
		if err := json.Unmarshal([]byte(payload), &env); err != nil {
			continue
		}
		fn(env)
	}
}

// Cleanup removes delivered events older than maxAge.
func (b *PGBroker) Cleanup(ctx context.Context, maxAge time.Duration) {
	_, _ = b.DB.Exec(ctx, `DELETE FROM rt_events WHERE created_at < ?`, time.Now().Add(-maxAge).UnixMilli())
}
