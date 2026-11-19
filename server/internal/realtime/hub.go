// Package realtime delivers events to connected WebSocket clients.
//
// Events are published to a Broker. With the local broker everything happens
// in-process (single server). With the PostgreSQL broker events are stored in
// rt_events and announced with NOTIFY, so separate API and realtime processes
// (or several realtime nodes) all receive them.
package realtime

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync"
)

// Event is what clients receive: {"type": "...", "data": {...}}.
type Event struct {
	Type string          `json:"type"`
	Data json.RawMessage `json:"data"`
}

// Envelope is an event plus its routing.
type Envelope struct {
	UserIDs []string `json:"u,omitempty"`
	// SessionID, when set, limits delivery/kick to one session (used for revocation).
	SessionID string `json:"s,omitempty"`
	// Kick closes matching connections instead of delivering.
	Kick  bool  `json:"k,omitempty"`
	Event Event `json:"e"`
}

func NewEvent(typ string, data any) Event {
	b, _ := json.Marshal(data)
	return Event{Type: typ, Data: b}
}

type Broker interface {
	Publish(ctx context.Context, env Envelope) error
	// Run delivers incoming envelopes to fn until ctx is done.
	Run(ctx context.Context, fn func(Envelope)) error
}

// Client is one connected socket.
type Client struct {
	UserID    string
	SessionID string
	Send      chan []byte
	close     func()
}

type Hub struct {
	mu      sync.RWMutex
	clients map[string]map[*Client]struct{}
	log     *slog.Logger
	online  func(userID string, online bool)
}

func NewHub(log *slog.Logger) *Hub {
	return &Hub{clients: map[string]map[*Client]struct{}{}, log: log}
}

// OnPresence registers a callback fired when a user's first socket connects or last disconnects.
func (h *Hub) OnPresence(fn func(userID string, online bool)) { h.online = fn }

func (h *Hub) Register(c *Client) {
	h.mu.Lock()
	set, ok := h.clients[c.UserID]
	if !ok {
		set = map[*Client]struct{}{}
		h.clients[c.UserID] = set
	}
	set[c] = struct{}{}
	first := len(set) == 1
	h.mu.Unlock()
	if first && h.online != nil {
		h.online(c.UserID, true)
	}
}

func (h *Hub) Unregister(c *Client) {
	h.mu.Lock()
	set := h.clients[c.UserID]
	last := false
	if set != nil {
		if _, ok := set[c]; ok {
			delete(set, c)
			if len(set) == 0 {
				delete(h.clients, c.UserID)
				last = true
			}
		}
	}
	h.mu.Unlock()
	if last && h.online != nil {
		h.online(c.UserID, false)
	}
}

func (h *Hub) IsOnline(userID string) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.clients[userID]) > 0
}

// OnlineCount is how many people have the app open on this server.
func (h *Hub) OnlineCount() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	n := 0
	for _, cs := range h.clients {
		if len(cs) > 0 {
			n++
		}
	}
	return n
}

// Deliver routes an envelope to local connections.
func (h *Hub) Deliver(env Envelope) {
	payload, err := json.Marshal(env.Event)
	if err != nil {
		return
	}
	h.mu.RLock()
	var targets []*Client
	for _, uid := range env.UserIDs {
		for c := range h.clients[uid] {
			if env.SessionID != "" && c.SessionID != env.SessionID {
				continue
			}
			targets = append(targets, c)
		}
	}
	h.mu.RUnlock()
	for _, c := range targets {
		if env.Kick {
			c.close()
			continue
		}
		select {
		case c.Send <- payload:
		default:
			// Slow consumer: drop the connection; the client resyncs on reconnect.
			h.log.Warn("realtime: send buffer full, closing client", "user", c.UserID)
			c.close()
		}
	}
}

// Publisher is used by API handlers to emit events.
type Publisher struct {
	Broker Broker
	Log    *slog.Logger
}

func (p *Publisher) To(ctx context.Context, userIDs []string, typ string, data any) {
	if len(userIDs) == 0 {
		return
	}
	if err := p.Broker.Publish(ctx, Envelope{UserIDs: dedupe(userIDs), Event: NewEvent(typ, data)}); err != nil {
		p.Log.Error("realtime publish failed", "type", typ, "err", err)
	}
}

// KickSession closes the sockets of one session (after logout / revocation).
func (p *Publisher) KickSession(ctx context.Context, userID, sessionID string) {
	_ = p.Broker.Publish(ctx, Envelope{UserIDs: []string{userID}, SessionID: sessionID, Kick: true, Event: NewEvent("session.revoked", map[string]string{"sessionId": sessionID})})
}

func dedupe(in []string) []string {
	seen := make(map[string]bool, len(in))
	out := in[:0:0]
	for _, s := range in {
		if s != "" && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}
