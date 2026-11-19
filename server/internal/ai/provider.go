package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// Provider kinds.
const (
	KindOllama  = "ollama"  // Typhoon and other models on this server (OpenAI-compatible /v1)
	KindOpenAI  = "openai"  // OpenAI-compatible services, e.g. KKU IntelSphere
	KindCopilot = "copilot" // GitHub Copilot SDK: a stand-in until the hospital has a licence that allows it
)

// ProviderConfig is one AI service the orchestrator may call.
type ProviderConfig struct {
	ID       string
	Kind     string
	Name     string
	BaseURL  string // ".../v1"
	Model    string
	Key      string // read from the server's environment, never stored in the database
	MaxLevel Level  // the most sensitive data it may receive
	Roles    []string
	Priority int // lower first
	Enabled  bool
	// Remaining tokens today (-1: no limit).
	Remaining int64
}

// Local reports whether the service runs on this server (data stays in the hospital).
func (p ProviderConfig) Local() bool {
	if p.Kind == KindOllama {
		return true
	}
	u, err := url.Parse(p.BaseURL)
	if err != nil {
		return false
	}
	ip := net.ParseIP(u.Hostname())
	return u.Hostname() == "localhost" || (ip != nil && ip.IsLoopback())
}

// HasRole reports whether the provider is meant for role (or is general purpose).
func (p ProviderConfig) HasRole(role string) bool {
	for _, r := range p.Roles {
		if r == role {
			return true
		}
	}
	return false
}

type Message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type Reply struct {
	Text             string
	PromptTokens     int
	CompletionTokens int
	Latency          time.Duration
}

// ErrNotLicensed: the provider is a stand-in without a valid licence.
var ErrNotLicensed = errors.New("provider not licensed")

// Caller sends a chat to a provider. Tests replace it.
type Caller func(ctx context.Context, p ProviderConfig, msgs []Message, maxTokens int) (Reply, error)

var httpClient = &http.Client{Timeout: 180 * time.Second}

var thinkRe = regexp.MustCompile(`(?s)<think>.*?</think>`)

// Call is the real Caller: an OpenAI-compatible /chat/completions request.
func Call(ctx context.Context, p ProviderConfig, msgs []Message, maxTokens int) (Reply, error) {
	if p.Kind == KindCopilot {
		return Reply{}, ErrNotLicensed
	}
	timeout := 45 * time.Second
	if p.Local() {
		timeout = 150 * time.Second // a 4B model on CPU
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	body, _ := json.Marshal(map[string]any{"model": p.Model, "messages": msgs, "temperature": 0.2, "max_tokens": maxTokens, "stream": false})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(p.BaseURL, "/")+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return Reply{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	if p.Key != "" {
		req.Header.Set("Authorization", "Bearer "+p.Key)
	}
	start := time.Now()
	resp, err := httpClient.Do(req)
	if err != nil {
		return Reply{}, fmt.Errorf("%s: %w", p.Name, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode != http.StatusOK {
		return Reply{}, fmt.Errorf("%s: HTTP %d", p.Name, resp.StatusCode) // the body may echo the prompt: not logged
	}
	var out struct {
		Choices []struct {
			Message Message `json:"message"`
		} `json:"choices"`
		Usage struct {
			Prompt     int `json:"prompt_tokens"`
			Completion int `json:"completion_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(raw, &out); err != nil || len(out.Choices) == 0 {
		return Reply{}, fmt.Errorf("%s: unreadable answer", p.Name)
	}
	text := strings.TrimSpace(thinkRe.ReplaceAllString(out.Choices[0].Message.Content, ""))
	if text == "" {
		return Reply{}, fmt.Errorf("%s: empty answer", p.Name)
	}
	return Reply{Text: text, PromptTokens: out.Usage.Prompt, CompletionTokens: out.Usage.Completion, Latency: time.Since(start)}, nil
}

// Check asks a provider for its model list (admin "test" button).
func Check(ctx context.Context, p ProviderConfig) error {
	if p.Kind == KindCopilot {
		return ErrNotLicensed
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(p.BaseURL, "/")+"/models", nil)
	if err != nil {
		return err
	}
	if p.Key != "" {
		req.Header.Set("Authorization", "Bearer "+p.Key)
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	var list struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&list) != nil {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	for _, m := range list.Data {
		if m.ID == p.Model {
			return nil
		}
	}
	return fmt.Errorf("ไม่พบโมเดล %s ในบริการนี้", p.Model)
}
