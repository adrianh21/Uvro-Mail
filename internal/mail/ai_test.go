package mail

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	aopt "github.com/anthropics/anthropic-sdk-go/v2/option"
	"github.com/zalando/go-keyring"
)

// fakeClaude is a minimal stand-in for the Claude API: it checks keys,
// records requests and answers with whatever the test's reply func returns.
type fakeClaude struct {
	mu       sync.Mutex
	requests []map[string]any
	headers  []http.Header
	status   int // non-zero: fail every messages request with this status
	reply    func(system, prompt string) (text, stopReason string)
	noAccess string // a model id the key can't use
}

func (f *fakeClaude) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if r.Header.Get("Authorization") != "Bearer good-key" {
		w.WriteHeader(401)
		w.Write([]byte(`{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}`))
		return
	}
	switch {
	case r.Method == "GET" && strings.HasPrefix(r.URL.Path, "/v1/models/"):
		f.mu.Lock()
		denied := f.noAccess != "" && strings.HasSuffix(r.URL.Path, "/"+f.noAccess)
		f.mu.Unlock()
		if denied {
			w.Header().Set("X-Should-Retry", "false")
			w.WriteHeader(403)
			w.Write([]byte(`{"type":"error","error":{"type":"permission_error","message":"no access"}}`))
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"type": "model", "id": strings.TrimPrefix(r.URL.Path, "/v1/models/"), "display_name": "Claude", "created_at": "2026-01-01T00:00:00Z"})
	case r.Method == "POST" && r.URL.Path == "/v1/messages":
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		f.requests = append(f.requests, body)
		f.headers = append(f.headers, r.Header.Clone())
		status, reply := f.status, f.reply
		f.mu.Unlock()
		if status != 0 {
			w.Header().Set("X-Should-Retry", "false")
			w.WriteHeader(status)
			w.Write([]byte(`{"type":"error","error":{"type":"api_error","message":"nope"}}`))
			return
		}
		system, prompt := requestText(body)
		text, stop := reply(system, prompt)
		if stop == "" {
			stop = "end_turn"
		}
		json.NewEncoder(w).Encode(map[string]any{
			"id": "msg_1", "type": "message", "role": "assistant", "model": body["model"],
			"content":     []any{map[string]any{"type": "text", "text": text}},
			"stop_reason": stop, "stop_sequence": nil,
			"usage": map[string]any{"input_tokens": 1, "output_tokens": 1},
		})
	default:
		http.NotFound(w, r)
	}
}

func requestText(body map[string]any) (system, prompt string) {
	system = body["system"].([]any)[0].(map[string]any)["text"].(string)
	prompt = body["messages"].([]any)[0].(map[string]any)["content"].([]any)[0].(map[string]any)["text"].(string)
	return system, prompt
}

func (f *fakeClaude) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.requests)
}

func (f *fakeClaude) last() (map[string]any, http.Header) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.requests[len(f.requests)-1], f.headers[len(f.headers)-1]
}

// withClaude points the service at a fake Claude API with a saved key.
func withClaude(t *testing.T, m *account, reply func(system, prompt string) (string, string)) *fakeClaude {
	t.Helper()
	keyring.MockInit()
	fc := &fakeClaude{reply: reply}
	srv := httptest.NewServer(fc)
	t.Cleanup(srv.Close)
	m.aiOpts = []aopt.RequestOption{aopt.WithBaseURL(srv.URL), aopt.WithMaxRetries(0)}
	if err := m.SetAIKey(context.Background(), "anthropic", "good-key", ""); err != nil {
		t.Fatal(err)
	}
	return fc
}

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func TestChooseAIModel(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "Hi", "INBOX")
	m, _ := newTestService(t, f)
	m.store.PutBody(MessageDetail{ID: "m1", Subject: "Hi", Date: 1000, Text: "Hello"})
	fc := withClaude(t, m, func(system, prompt string) (string, string) {
		return mustJSON(Summary{Summary: "ok", KeyPoints: []string{}, ActionItems: []string{}}), ""
	})
	ctx := context.Background()

	if err := m.SetAIModel(ctx, "gpt-4"); err == nil {
		t.Fatal("an unknown model was accepted")
	}
	fc.mu.Lock()
	fc.noAccess = "claude-fable-5-2"
	fc.mu.Unlock()
	if err := m.SetAIModel(ctx, "claude-fable-5-2"); err == nil || !strings.Contains(err.Error(), "Fable") {
		t.Fatalf("model without access: err = %v", err)
	}
	if got := m.GetAIStatus().Model; got != defaultAIModel {
		t.Fatalf("model after refused switch = %s", got)
	}

	if err := m.SetAIModel(ctx, "claude-haiku-5-5"); err != nil {
		t.Fatal(err)
	}
	if got := m.GetAIStatus().Model; got != "claude-haiku-5-5" {
		t.Fatalf("model = %s", got)
	}
	if _, err := m.Summarize(ctx, "m1", false); err != nil {
		t.Fatal(err)
	}
	req, hdr := fc.last()
	if req["model"] != "claude-haiku-5-5" {
		t.Errorf("request model = %v", req["model"])
	}
	// Haiku has no server-side fallbacks, so none are asked for.
	if _, ok := req["fallbacks"]; ok || strings.Contains(hdr.Get("Anthropic-Beta"), "server-side-fallback") {
		t.Errorf("fallbacks = %v, beta = %q", req["fallbacks"], hdr.Get("Anthropic-Beta"))
	}

	if err := m.SetAIModel(ctx, "claude-sonnet-5-5"); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Summarize(ctx, "m1", true); err != nil {
		t.Fatal(err)
	}
	if req, _ := fc.last(); req["model"] != "claude-sonnet-5-5" || req["fallbacks"] != "default" {
		t.Errorf("sonnet request = %v / %v", req["model"], req["fallbacks"])
	}
}

func TestAIKeyLifecycle(t *testing.T) {
	keyring.MockInit()
	srv := httptest.NewServer(&fakeClaude{})
	defer srv.Close()
	m := &account{aiOpts: []aopt.RequestOption{aopt.WithBaseURL(srv.URL), aopt.WithMaxRetries(0)}}
	ctx := context.Background()

	if m.GetAIStatus().Configured {
		t.Fatal("configured before a key was saved")
	}
	if _, err := m.Summarize(ctx, "x", false); err == nil {
		t.Fatal("expected an error without a key")
	}
	if err := m.SetAIKey(ctx, "anthropic", "bad-key", ""); err == nil || !strings.Contains(err.Error(), "rejected") {
		t.Fatalf("bad key: err = %v", err)
	}
	if m.GetAIStatus().Configured {
		t.Fatal("a rejected key was saved")
	}
	if err := m.SetAIKey(ctx, "anthropic", "  good-key \n", ""); err != nil {
		t.Fatal(err)
	}
	if st := m.GetAIStatus(); !st.Configured || st.Model != defaultAIModel || len(st.Models) == 0 {
		t.Fatalf("status = %+v", st)
	}
	if err := m.ClearAIKey("anthropic"); err != nil {
		t.Fatal(err)
	}
	if m.GetAIStatus().Configured || m.ClearAIKey("anthropic") != nil {
		t.Fatal("key not cleared, or clearing twice failed")
	}
}

func TestSummarizeRequestAndCache(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "Invoice", "INBOX")
	m, _ := newTestService(t, f)
	m.store.PutBody(MessageDetail{ID: "m1", Subject: "Invoice", FromName: "Billing", FromEmail: "b@example.com",
		Date: 1000, Text: "Please pay $40 by Friday."})

	fc := withClaude(t, m, func(system, prompt string) (string, string) {
		return mustJSON(Summary{Summary: "Pay $40 by Friday.", KeyPoints: []string{}, ActionItems: []string{"Pay $40 by Friday"}}), ""
	})
	ctx := context.Background()
	s, err := m.Summarize(ctx, "m1", false)
	if err != nil {
		t.Fatal(err)
	}
	if s.Summary != "Pay $40 by Friday." || len(s.ActionItems) != 1 || s.Truncated {
		t.Fatalf("summary = %+v", s)
	}

	req, hdr := fc.last()
	if req["model"] != defaultAIModel || req["fallbacks"] != "default" {
		t.Errorf("model/fallbacks = %v / %v", req["model"], req["fallbacks"])
	}
	if !strings.Contains(hdr.Get("Anthropic-Beta"), "server-side-fallback-2026-07-01") {
		t.Errorf("beta header = %q", hdr.Get("Anthropic-Beta"))
	}
	oc := req["output_config"].(map[string]any)
	format := oc["format"].(map[string]any)
	if oc["effort"] != "low" || format["type"] != "json_schema" || format["schema"].(map[string]any)["additionalProperties"] != false {
		t.Errorf("output_config = %v", oc)
	}
	system, prompt := requestText(req)
	if !strings.Contains(system, untrustedNote) || !strings.Contains(prompt, "<email>") || !strings.Contains(prompt, "Please pay $40") {
		t.Errorf("system = %q\nprompt = %q", system, prompt)
	}

	// Cached: no second request unless refreshed.
	if again, err := m.Summarize(ctx, "m1", false); err != nil || again.Summary != s.Summary || fc.count() != 1 {
		t.Fatalf("cached summary: %+v, %v, requests = %d", again, err, fc.count())
	}
	if _, err := m.Summarize(ctx, "m1", true); err != nil || fc.count() != 2 {
		t.Fatalf("refresh: %v, requests = %d", err, fc.count())
	}
}

func TestSummarizeErrors(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "Hi", "INBOX")
	m, _ := newTestService(t, f)
	m.store.PutBody(MessageDetail{ID: "m1", Subject: "Hi", Date: 1000, Text: "hello"})
	fc := withClaude(t, m, func(string, string) (string, string) { return "", "refusal" })
	ctx := context.Background()

	if _, err := m.Summarize(ctx, "m1", false); err == nil || !strings.Contains(err.Error(), "declined") {
		t.Fatalf("refusal: err = %v", err)
	}
	fc.mu.Lock()
	fc.reply = func(string, string) (string, string) { return `{"summary":"cut`, "max_tokens" }
	fc.mu.Unlock()
	if _, err := m.Summarize(ctx, "m1", false); err == nil || !strings.Contains(err.Error(), "cut off") {
		t.Fatalf("max_tokens: err = %v", err)
	}
	fc.mu.Lock()
	fc.status = 429
	fc.mu.Unlock()
	if _, err := m.Summarize(ctx, "m1", false); err == nil || !strings.Contains(err.Error(), "rate limit") {
		t.Fatalf("429: err = %v", err)
	}
	// Nothing was cached from the failures.
	if got, _ := m.store.GetAIResults(summaryKind, []string{"m1"}); len(got) != 0 {
		t.Fatalf("cached after failure: %v", got)
	}
}

func TestEmailBodyFallsBackToHTMLAndTruncates(t *testing.T) {
	body, cut := emailBody(MessageDetail{HTML: "<style>p{}</style><p>Hello&nbsp;<b>there</b></p><script>x()</script>"})
	if cut || !strings.Contains(body, "Hello") || !strings.Contains(body, "there") || strings.Contains(body, "p{}") || strings.Contains(body, "x()") {
		t.Fatalf("body = %q", body)
	}
	long := strings.Repeat("é", maxAIBodyChars+10)
	body, cut = emailBody(MessageDetail{Text: long})
	if !cut || len([]rune(body)) != maxAIBodyChars {
		t.Fatalf("cut = %v, runes = %d", cut, len([]rune(body)))
	}
}

func TestAIReplyDraft(t *testing.T) {
	f := newFakeGmail()
	f.add("orig", 1000, "Plans", "INBOX")
	m, _ := newTestService(t, f)
	m.store.PutBody(MessageDetail{ID: "orig", Subject: "Plans", FromName: "Sender", FromEmail: "s@example.com",
		To: "me@example.com", Date: 1000, Text: "Dinner Friday?"})
	fc := withClaude(t, m, func(system, prompt string) (string, string) {
		return mustJSON(map[string]string{"body": "Friday works <great>.\n\nSee you then."}), ""
	})

	d, err := m.AIReplyDraft(context.Background(), "orig", false, "say yes")
	if err != nil {
		t.Fatal(err)
	}
	if d.To != "Sender <s@example.com>" || d.Subject != "Re: Plans" || d.ThreadID != "torig" {
		t.Errorf("headers = %+v", d)
	}
	if !strings.HasPrefix(d.HTML, "<p>Friday works &lt;great&gt;.</p><p>See you then.</p><p></p><p>On ") ||
		!strings.Contains(d.HTML, "<blockquote><p>Dinner Friday?</p></blockquote>") {
		t.Errorf("html = %s", d.HTML)
	}
	req, _ := fc.last()
	_, prompt := requestText(req)
	if !strings.Contains(prompt, "<instructions>say yes</instructions>") || !strings.Contains(prompt, "<my_address>me@example.com</my_address>") {
		t.Errorf("prompt = %q", prompt)
	}
	if req["output_config"].(map[string]any)["effort"] != "medium" {
		t.Errorf("effort = %v", req["output_config"])
	}
}

func TestTriageValidatesAndCaches(t *testing.T) {
	f := newFakeGmail()
	f.add("a", 3000, "Can you review?", "INBOX", "UNREAD")
	f.add("b", 2000, "50% off", "INBOX")
	f.add("c", 1000, "Receipt", "INBOX")
	m, s := newTestService(t, f)

	var mu sync.Mutex
	var sentIDs [][]string
	fc := withClaude(t, m, func(system, prompt string) (string, string) {
		var ids []string
		for _, id := range []string{"a", "b", "c", "d"} {
			if strings.Contains(prompt, `<email id="`+id+`"`) {
				ids = append(ids, id)
			}
		}
		mu.Lock()
		sentIDs = append(sentIDs, ids)
		mu.Unlock()
		return mustJSON(map[string]any{"items": []map[string]string{
			{"id": "a", "category": "needs_reply", "action": "archive", "reason": "asks for review"}, // archive gets vetoed
			{"id": "b", "category": "promotion", "action": "archive", "reason": "sale"},
			{"id": "c", "category": "notification", "action": "mark_read", "reason": "receipt"},
			{"id": "d", "category": "fyi", "action": "none", "reason": "new"},
			{"id": "ghost", "category": "fyi", "action": "archive", "reason": "not in inbox"},
			{"id": "c", "category": "bogus", "action": "archive", "reason": "bad value"},
		}}), ""
	})
	ctx := context.Background()

	items, err := m.Triage(ctx)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]TriageItem{}
	for _, it := range items {
		got[it.Message.ID] = it
	}
	if len(items) != 3 || got["a"].Action != "none" || got["a"].Category != "needs_reply" ||
		got["b"].Action != "archive" || got["c"].Category != "notification" || items[0].Message.ID != "a" {
		t.Fatalf("items = %+v", items)
	}

	// Everything is cached: no request the second time.
	if _, err := m.Triage(ctx); err != nil || fc.count() != 1 {
		t.Fatalf("second triage: %v, requests = %d", err, fc.count())
	}
	// Only new mail is sent.
	f.add("d", 4000, "Team news", "INBOX")
	if err := s.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	items, err = m.Triage(ctx)
	if err != nil || len(items) != 4 || fc.count() != 2 {
		t.Fatalf("after new mail: %d items, %v, requests = %d", len(items), err, fc.count())
	}
	mu.Lock()
	defer mu.Unlock()
	if last := sentIDs[len(sentIDs)-1]; len(last) != 1 || last[0] != "d" {
		t.Fatalf("second request sent %v, want only d", last)
	}
}

func TestAISearch(t *testing.T) {
	f := newFakeGmail()
	f.add("flight", 3000, "Your flight to Lisbon", "INBOX")
	f.add("hotel", 2000, "Hotel booking confirmed", "INBOX")
	f.add("news", 1000, "Weekly newsletter", "INBOX")
	m, _ := newTestService(t, f)
	fc := withClaude(t, m, func(system, prompt string) (string, string) {
		if strings.Contains(system, "keyword searches") {
			return mustJSON(map[string]any{"queries": []string{"flight", "hotel booking", "Lisbon"}}), ""
		}
		if strings.Contains(prompt, `id="news"`) {
			t.Errorf("unrelated message reached ranking: %s", prompt)
		}
		return mustJSON(map[string]any{"results": []map[string]string{
			{"id": "hotel", "reason": "hotel for the trip"},
			{"id": "made-up", "reason": "not a real id"},
			{"id": "flight", "reason": "the flight"},
			{"id": "hotel", "reason": "duplicate"},
		}}), ""
	})

	res, err := m.AISearch(context.Background(), "  when is my trip to Portugal?  ")
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 2 || res[0].Message.ID != "hotel" || res[1].Message.ID != "flight" || res[0].Reason != "hotel for the trip" {
		t.Fatalf("results = %+v", res)
	}
	if fc.count() != 2 {
		t.Fatalf("requests = %d", fc.count())
	}

	// No candidates: no ranking request.
	fc.mu.Lock()
	fc.reply = func(system, prompt string) (string, string) {
		return mustJSON(map[string]any{"queries": []string{"zzz"}}), ""
	}
	fc.mu.Unlock()
	if res, err := m.AISearch(context.Background(), "nothing matches qqq"); err != nil || len(res) != 0 || fc.count() != 3 {
		t.Fatalf("empty search: %v, %v, requests = %d", res, err, fc.count())
	}
}

func TestComposeAI(t *testing.T) {
	m := &account{}
	fc := withClaude(t, m, func(system, prompt string) (string, string) {
		return mustJSON(ComposeAIResult{Text: "  Hi Bob,\n\nFriday works.  ", Subject: "Friday"}), ""
	})
	ctx := context.Background()

	got, err := m.ComposeAI(ctx, ComposeAIRequest{Action: "write", Instructions: "tell bob friday works", To: "bob@example.com",
		Context: "> original <b>quoted</b> email"})
	if err != nil {
		t.Fatal(err)
	}
	if got.Text != "Hi Bob,\n\nFriday works." || got.Subject != "Friday" {
		t.Fatalf("write = %+v", got)
	}
	req, _ := fc.last()
	system, prompt := requestText(req)
	if !strings.Contains(prompt, "<instructions>tell bob friday works</instructions>") ||
		!strings.Contains(prompt, "<to>bob@example.com</to>") ||
		!strings.Contains(prompt, "<context>\n&gt; original &lt;b&gt;quoted&lt;/b&gt; email\n</context>") ||
		!strings.Contains(system, untrustedNote) {
		t.Errorf("prompt = %q", prompt)
	}
	if req["output_config"].(map[string]any)["effort"] != "medium" {
		t.Errorf("effort = %v", req["output_config"])
	}

	// Rewrites never change the subject; proofreading runs at low effort.
	got, err = m.ComposeAI(ctx, ComposeAIRequest{Action: "proofread", Text: "teh plan", Subject: "Plan"})
	if err != nil || got.Subject != "" {
		t.Fatalf("proofread = %+v, %v", got, err)
	}
	req, _ = fc.last()
	if _, prompt := requestText(req); !strings.Contains(prompt, "<text>\nteh plan\n</text>") {
		t.Errorf("proofread prompt = %q", prompt)
	}
	if req["output_config"].(map[string]any)["effort"] != "low" {
		t.Errorf("proofread effort = %v", req["output_config"])
	}

	before := fc.count()
	for name, bad := range map[string]ComposeAIRequest{
		"write without instructions":  {Action: "write"},
		"rewrite without text":        {Action: "shorter"},
		"custom rewrite without asks": {Action: "rewrite", Text: "x"},
		"unknown action":              {Action: "translate-to-klingon", Text: "x"},
		"too much text":               {Action: "shorter", Text: strings.Repeat("a", maxComposeChars+1)},
	} {
		if _, err := m.ComposeAI(ctx, bad); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
	if fc.count() != before {
		t.Errorf("invalid requests reached the API (%d calls)", fc.count()-before)
	}

	fc.mu.Lock()
	fc.reply = func(string, string) (string, string) { return mustJSON(ComposeAIResult{Text: "  "}), "" }
	fc.mu.Unlock()
	if _, err := m.ComposeAI(ctx, ComposeAIRequest{Action: "friendly", Text: "Send it."}); err == nil {
		t.Error("expected an error for an empty answer")
	}
}
