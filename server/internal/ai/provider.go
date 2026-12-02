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
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

// Provider kinds.
const (
	KindOllama  = "ollama"  // Typhoon and other models on this server (OpenAI-compatible /v1)
	KindOpenAI  = "openai"  // OpenAI-compatible services, e.g. KKU IntelSphere
	KindCopilot = "copilot" // Microsoft / GitHub Copilot SDK (GitHub Models, Copilot API, or local copilot-sdk CLI runtime)
	// KindRouter is the น้องชมพู router service (FastAPI, POST /ask-chompoo):
	// it picks between KKU Cloud models with fallback, Typhoon in its own
	// Ollama, and SearXNG web search, and remembers each session. Model holds
	// the router mode a row stands for: "local" (data stays on this server) or
	// "external" (KKU Cloud and web search).
	KindRouter = "router"
)

// Router modes a router row may stand for, and the per-request route.
const (
	RouteLocal    = "local"
	RouteExternal = "external"
	RouteSearch   = "search" // web search (SearXNG) summarised by KKU Cloud: public questions only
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
	// Router is set by the orchestrator for each call to a router row.
	Router RouterCall
}

// RouterCall is what a router row needs beyond the messages.
type RouterCall struct {
	Route    string // local | external | search
	Session  string // the router remembers the conversation per session; "" = no memory
	Question string // the bare question: remembered and used as the web search query
}

// Local reports whether the service runs on this server (data stays in the hospital).
func (p ProviderConfig) Local() bool {
	if p.Kind == KindRouter {
		return p.Model == RouteLocal // the router itself is local, but "external" sends data out
	}
	if p.Kind == KindOllama {
		return true
	}
	if p.Kind == KindCopilot && (p.BaseURL == "copilot-sdk" || strings.HasPrefix(p.BaseURL, "cli://")) {
		return false // Copilot CLI runtime talks to GitHub Copilot cloud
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
	Source           string // router only: which engine answered, e.g. "SearXNG + KKU Cloud (gemma4-e4b)"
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
		return callCopilot(ctx, p, msgs, maxTokens)
	}
	if p.Kind == KindRouter {
		return callRouter(ctx, p, msgs)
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

// Answers the router gives when it could not really answer.
var routerFailures = []string{"ขออภัยค่ะ ชมพูประมวลผลในเครื่องไม่สำเร็จ", "ค้นหาข้อมูลไม่สำเร็จค่ะ"}

// callRouter sends one turn to the router. The rules go as "system", the
// knowledge passages + question as "full_prompt" (sent to the AI, not
// remembered), and the bare question as "prompt" (remembered and searched).
func callRouter(ctx context.Context, p ProviderConfig, msgs []Message) (Reply, error) {
	route := p.Router.Route
	if route == "" {
		route = p.Model
	}
	if route != RouteLocal && route != RouteExternal && route != RouteSearch {
		return Reply{}, fmt.Errorf("%s: unknown router mode %q", p.Name, route)
	}
	if p.Model == RouteLocal && route != RouteLocal {
		return Reply{}, fmt.Errorf("%s: a local row cannot send data out", p.Name) // never widen what a row may do
	}
	var system, turn strings.Builder
	for _, m := range msgs {
		if m.Role == "system" {
			system.WriteString(m.Content)
		} else {
			if turn.Len() > 0 {
				turn.WriteString("\n\n")
			}
			turn.WriteString(m.Content)
		}
	}
	question := p.Router.Question
	remember := p.Router.Session != "" && question != ""
	if question == "" {
		question = turn.String()
	}
	session := p.Router.Session
	if !remember {
		session = "scptalk-none"
	}
	body, _ := json.Marshal(map[string]any{"prompt": question, "mode": route, "session_id": session, "system": system.String(), "full_prompt": turn.String(), "remember": remember})
	// The router may try several cloud models (30 s each) before falling back to
	// Typhoon on CPU, or search the web first.
	ctx, cancel := context.WithTimeout(ctx, 240*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(p.BaseURL, "/")+"/ask-chompoo", bytes.NewReader(body))
	if err != nil {
		return Reply{}, err
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	start := time.Now()
	resp, err := routerClient.Do(req)
	if err != nil {
		return Reply{}, fmt.Errorf("%s: %w", p.Name, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode != http.StatusOK {
		return Reply{}, fmt.Errorf("%s: HTTP %d", p.Name, resp.StatusCode)
	}
	var out struct {
		Source string `json:"source"`
		Reply  string `json:"reply"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return Reply{}, fmt.Errorf("%s: unreadable answer", p.Name)
	}
	text := strings.TrimSpace(thinkRe.ReplaceAllString(out.Reply, ""))
	if text == "" || out.Source == "Search Error" {
		return Reply{}, fmt.Errorf("%s: no answer (%s)", p.Name, out.Source)
	}
	for _, f := range routerFailures {
		if strings.HasPrefix(text, f) {
			return Reply{}, fmt.Errorf("%s: %s", p.Name, out.Source)
		}
	}
	return Reply{Text: text, Source: out.Source, Latency: time.Since(start)}, nil
}

var routerClient = &http.Client{Timeout: 250 * time.Second}

// ClearRouter makes the router forget a session ("ล้างความจำ").
func ClearRouter(ctx context.Context, baseURL, session string) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(baseURL, "/")+"/clear-history?session_id="+url.QueryEscape(session), nil)
	if err != nil {
		return err
	}
	resp, err := routerClient.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return nil
}

// Check asks a provider for its model list (admin "test" button).
func Check(ctx context.Context, p ProviderConfig) error {
	if p.Kind == KindCopilot {
		return checkCopilot(ctx, p)
	}
	if p.Kind == KindRouter {
		return checkRouter(ctx, p)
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

// checkRouter: the router answers and offers /ask-chompoo (its OpenAPI page).
func checkRouter(ctx context.Context, p ProviderConfig) error {
	if p.Model != RouteLocal && p.Model != RouteExternal {
		return fmt.Errorf("โหมดของ router ต้องเป็น local หรือ external")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(p.BaseURL, "/")+"/openapi.json", nil)
	if err != nil {
		return err
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK || !bytes.Contains(raw, []byte("/ask-chompoo")) {
		return fmt.Errorf("HTTP %d: ไม่พบบริการ /ask-chompoo", resp.StatusCode)
	}
	return nil
}

// ---------- Microsoft / GitHub Copilot SDK adapter ----------

const DefaultCopilotBaseURL = "copilot-sdk"
const DefaultCopilotModel = "gpt-4o"

func findCopilotBin() string {
	for _, candidate := range []string{
		`C:\SCPTalk\.local\tools\node-v22.23.5-win-x64\copilot.cmd`,
		`C:\SCPTalk-Server\tools\node\copilot.cmd`,
		"copilot",
	} {
		if p, err := exec.LookPath(candidate); err == nil {
			return p
		}
	}
	return ""
}

func isCopilotCLI(baseURL string) bool {
	b := strings.ToLower(strings.TrimSpace(baseURL))
	return b == "copilot-sdk" || strings.HasPrefix(b, "cli://")
}

// resolveCopilotToken exchanges a GitHub OAuth token (ghu_/gho_) for a short-lived
// Copilot API bearer token when calling api.githubcopilot.com, or returns p.Key directly.
func resolveCopilotToken(ctx context.Context, baseURL, key string) (string, error) {
	if key == "" {
		return "", nil
	}
	if strings.Contains(baseURL, "api.githubcopilot.com") && (strings.HasPrefix(key, "ghu_") || strings.HasPrefix(key, "gho_")) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.github.com/copilot_internal/v2/token", nil)
		if err != nil {
			return key, nil
		}
		req.Header.Set("Authorization", "token "+key)
		req.Header.Set("Accept", "application/json")
		req.Header.Set("User-Agent", "SCPTalk-CopilotSDK/2.0")
		resp, err := httpClient.Do(req)
		if err != nil {
			return key, nil
		}
		defer resp.Body.Close()
		if resp.StatusCode == http.StatusOK {
			var tok struct {
				Token string `json:"token"`
			}
			if json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&tok) == nil && tok.Token != "" {
				return tok.Token, nil
			}
		}
	}
	return key, nil
}

func callCopilot(ctx context.Context, p ProviderConfig, msgs []Message, maxTokens int) (Reply, error) {
	// Unconfigured stub (no key and no base URL): return ErrNotLicensed.
	if strings.TrimSpace(p.Key) == "" && strings.TrimSpace(p.BaseURL) == "" {
		return Reply{}, ErrNotLicensed
	}
	if isCopilotCLI(p.BaseURL) {
		return callCopilotCLI(ctx, p, msgs)
	}
	base := strings.TrimRight(strings.TrimSpace(p.BaseURL), "/")
	if base == "" {
		base = DefaultCopilotBaseURL
	}
	model := strings.TrimSpace(p.Model)
	if model == "" {
		model = DefaultCopilotModel
	}
	if strings.TrimSpace(p.Key) == "" && !p.Local() {
		return Reply{}, ErrNotLicensed
	}
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()

	token, err := resolveCopilotToken(ctx, base, strings.TrimSpace(p.Key))
	if err != nil {
		return Reply{}, err
	}

	body, _ := json.Marshal(map[string]any{
		"model":       model,
		"messages":    msgs,
		"temperature": 0.2,
		"max_tokens":  maxTokens,
		"stream":      false,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return Reply{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "SCPTalk-CopilotSDK/2.0")
	req.Header.Set("Copilot-Integration-Id", "vscode-chat")
	req.Header.Set("Editor-Version", "SCPTalk/2.0")
	req.Header.Set("Openai-Intent", "conversation-panel")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}

	start := time.Now()
	resp, err := httpClient.Do(req)
	if err != nil {
		return Reply{}, fmt.Errorf("%s: %w", p.Name, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode != http.StatusOK {
		return Reply{}, fmt.Errorf("%s: HTTP %d", p.Name, resp.StatusCode)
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
	return Reply{
		Text:             text,
		Source:           "Copilot SDK (" + model + ")",
		PromptTokens:     out.Usage.Prompt,
		CompletionTokens: out.Usage.Completion,
		Latency:          time.Since(start),
	}, nil
}

// callCopilotCLI invokes the local `@github/copilot` SDK runtime binary (`copilot -p ... -s`).
func callCopilotCLI(ctx context.Context, p ProviderConfig, msgs []Message) (Reply, error) {
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	var prompt strings.Builder
	for _, m := range msgs {
		if m.Role == "system" {
			prompt.WriteString("[คำสั่งระบบ]\n" + m.Content + "\n\n")
		} else {
			prompt.WriteString(m.Content + "\n\n")
		}
	}
	start := time.Now()
	bin := findCopilotBin()
	if bin == "" {
		return Reply{}, fmt.Errorf("ไม่พบโปรแกรม @github/copilot ในเซิร์ฟเวอร์")
	}
	args := []string{"-p", strings.TrimSpace(prompt.String()), "-s"}
	cmd := exec.CommandContext(ctx, bin, args...)
	env := os.Environ()
	// Ensure node is on PATH for copilot.cmd
	env = append(env, `PATH=C:\SCPTalk\.local\tools\node-v22.23.5-win-x64;`+os.Getenv("PATH"))
	if key := strings.TrimSpace(p.Key); key != "" {
		env = append(env, "COPILOT_GITHUB_TOKEN="+key, "GH_TOKEN="+key, "GITHUB_TOKEN="+key)
	}
	cmd.Env = env
	out, err := cmd.CombinedOutput()
	rawOut := strings.TrimSpace(string(out))
	if err != nil {
		if strings.Contains(rawOut, "Authentication failed") || strings.Contains(rawOut, "Copilot Requests") {
			return Reply{}, fmt.Errorf("กุญแจ GitHub PAT ยังไม่ได้เปิดสิทธิ์ 'Copilot Requests' (Read-only) หรือบัญชีไม่มีสิทธิ์ GitHub Copilot")
		}
		if strings.Contains(rawOut, "No authentication information found") {
			return Reply{}, fmt.Errorf("ยังไม่ได้ตั้งค่า SCP_AI_KEY_COPILOT หรือยังไม่ได้ล็อกอิน copilot /login")
		}
		return Reply{}, fmt.Errorf("copilot-sdk: %w (%s)", err, rawOut)
	}
	text := strings.TrimSpace(thinkRe.ReplaceAllString(rawOut, ""))
	if text == "" {
		return Reply{}, fmt.Errorf("copilot-sdk: empty output")
	}
	return Reply{
		Text:    text,
		Source:  "Microsoft Copilot SDK",
		Latency: time.Since(start),
	}, nil
}

func checkCopilot(ctx context.Context, p ProviderConfig) error {
	if strings.TrimSpace(p.Key) == "" && strings.TrimSpace(p.BaseURL) == "" {
		return ErrNotLicensed
	}
	if isCopilotCLI(p.BaseURL) {
		if findCopilotBin() == "" {
			return fmt.Errorf("ไม่พบ Copilot SDK CLI ในเซิร์ฟเวอร์")
		}
		_, err := callCopilotCLI(ctx, p, []Message{{Role: "user", Content: "ตอบว่า OK คำเดียว"}})
		return err
	}
	if strings.TrimSpace(p.Key) == "" && !p.Local() {
		return fmt.Errorf("ยังไม่ได้ตั้งค่ากุญแจ SCP_AI_KEY_COPILOT ในไฟล์ scptalk.env")
	}
	_, err := callCopilot(ctx, p, []Message{{Role: "user", Content: "ping"}}, 5)
	return err
}
