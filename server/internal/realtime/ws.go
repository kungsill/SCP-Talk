package realtime

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// Authenticator validates an access token and returns (userID, sessionID).
type Authenticator func(ctx context.Context, token string) (string, string, error)

// InboundHandler handles client→server frames (typing, ping...).
type InboundHandler func(ctx context.Context, c *Client, typ string, data json.RawMessage)

type WSServer struct {
	Hub     *Hub
	Auth    Authenticator
	Inbound InboundHandler
	Log     *slog.Logger
}

const (
	writeTimeout = 10 * time.Second
	pingInterval = 25 * time.Second
	readLimit    = 64 << 10
)

// ServeHTTP upgrades the connection. Token: "Authorization: Bearer" header, or ?token= for clients that can't set headers.
func (s *WSServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	tok := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if tok == "" {
		tok = r.URL.Query().Get("token")
	}
	userID, sessionID, err := s.Auth(r.Context(), tok)
	if err != nil {
		http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{CompressionMode: websocket.CompressionContextTakeover})
	if err != nil {
		return
	}
	conn.SetReadLimit(readLimit)
	ctx, cancel := context.WithCancel(context.Background())
	var once sync.Once
	closeFn := func() {
		once.Do(func() {
			cancel()
			_ = conn.Close(websocket.StatusPolicyViolation, "closed by server")
		})
	}
	c := &Client{UserID: userID, SessionID: sessionID, Send: make(chan []byte, 256), close: closeFn}
	s.Hub.Register(c)
	defer s.Hub.Unregister(c)
	defer closeFn()

	hello, _ := json.Marshal(NewEvent("hello", map[string]any{"userId": userID, "serverTime": time.Now().UnixMilli()}))
	c.Send <- hello

	go s.writeLoop(ctx, conn, c)
	s.readLoop(ctx, conn, c)
}

func (s *WSServer) writeLoop(ctx context.Context, conn *websocket.Conn, c *Client) {
	t := time.NewTicker(pingInterval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case msg := <-c.Send:
			wctx, cancel := context.WithTimeout(ctx, writeTimeout)
			err := conn.Write(wctx, websocket.MessageText, msg)
			cancel()
			if err != nil {
				c.close()
				return
			}
		case <-t.C:
			pctx, cancel := context.WithTimeout(ctx, writeTimeout)
			err := conn.Ping(pctx)
			cancel()
			if err != nil {
				c.close()
				return
			}
		}
	}
}

func (s *WSServer) readLoop(ctx context.Context, conn *websocket.Conn, c *Client) {
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		var in struct {
			Type string          `json:"type"`
			Data json.RawMessage `json:"data"`
		}
		if json.Unmarshal(data, &in) != nil {
			continue
		}
		if in.Type == "ping" {
			pong, _ := json.Marshal(NewEvent("pong", map[string]int64{"serverTime": time.Now().UnixMilli()}))
			select {
			case c.Send <- pong:
			default:
			}
			continue
		}
		if s.Inbound != nil {
			s.Inbound(ctx, c, in.Type, in.Data)
		}
	}
}
