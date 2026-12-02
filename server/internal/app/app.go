// Package app wires the API, realtime hub, broker and scheduler together.
package app

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"time"

	"scptalk/server/internal/api"
	"scptalk/server/internal/config"
	"scptalk/server/internal/db"
	"scptalk/server/internal/realtime"
)

type App struct {
	Server  *api.Server
	Hub     *realtime.Hub
	Handler http.Handler
}

// Build assembles the application and starts background workers bound to ctx.
func Build(ctx context.Context, cfg *config.Config, d *db.DB, log *slog.Logger) *App {
	var broker realtime.Broker
	if cfg.Broker == "postgres" {
		broker = &realtime.PGBroker{DB: d, Log: log}
	} else {
		broker = realtime.NewLocalBroker()
	}
	pub := &realtime.Publisher{Broker: broker, Log: log}

	var hub *realtime.Hub
	if cfg.Role != "api" {
		hub = realtime.NewHub(log)
	}
	srv := api.New(d, cfg, pub, hub, log)

	var ws http.Handler
	if hub != nil {
		hub.OnPresence(func(uid string, online bool) {
			go func() {
				pctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				rows, err := d.Query(pctx, `SELECT DISTINCT b.user_id FROM org_members a JOIN org_members b ON a.org_id = b.org_id
					WHERE a.user_id = ? AND a.status = 'active' AND b.status = 'active' AND b.user_id <> ?`, uid, uid)
				if err != nil {
					return
				}
				var peers []string
				for rows.Next() {
					var p string
					if rows.Scan(&p) == nil {
						peers = append(peers, p)
					}
				}
				rows.Close()
				data, _ := json.Marshal(map[string]any{"userId": uid, "online": online})
				hub.Deliver(realtime.Envelope{UserIDs: peers, Event: realtime.Event{Type: "presence", Data: data}})
			}()
		})
		ws = &realtime.WSServer{
			Hub:  hub,
			Auth: srv.Authenticate,
			Log:  log,
			Inbound: func(ictx context.Context, c *realtime.Client, typ string, data json.RawMessage) {
				if typ != "typing" {
					return
				}
				var in struct {
					ConversationID string `json:"conversationId"`
				}
				if json.Unmarshal(data, &in) != nil || in.ConversationID == "" {
					return
				}
				members, err := srv.ConversationMembers(ictx, in.ConversationID, c.UserID)
				if err != nil {
					return
				}
				var others []string
				for _, m := range members {
					if m != c.UserID {
						others = append(others, m)
					}
				}
				pub.To(ictx, others, "typing", map[string]string{"conversationId": in.ConversationID, "userId": c.UserID})
			},
		}
		go func() {
			if err := broker.Run(ctx, hub.Deliver); err != nil {
				log.Error("broker stopped", "err", err)
			}
		}()
	}
	if cfg.Role != "realtime" {
		go srv.RunScheduler(ctx)
		go srv.RunExpiry(ctx)
		go srv.RunPush(ctx)
		go srv.RunCalls(ctx)
		go srv.RunHealth(ctx)
		go srv.RunAssistantAvatars(ctx)
		go srv.RunEval(ctx)
	}
	return &App{Server: srv, Hub: hub, Handler: srv.Routes(ws)}
}
