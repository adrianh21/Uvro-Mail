package mail

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/zalando/go-keyring"
)

// fakeProvider stands in for OpenAI, Gemini or an OpenAI-compatible server.
type fakeProvider struct {
	mu       sync.Mutex
	key      string // the key it accepts ("" accepts none)
	requests []map[string]any
	headers  []http.Header
	// answer returns the model's text and how it ended ("" for normal).
	answer func(body map[string]any) (text, finish string)
	// noSchema makes it reject json_schema answers, like some local servers.
	noSchema bool
}

func (f *fakeProvider) authorized(r *http.Request) bool {
	if f.key == "" {
		return true
	}
	return r.Header.Get("Authorization") == "Bearer "+f.key || r.Header.Get("x-goog-api-key") == f.key
}

func (f *fakeProvider) record(r *http.Request) map[string]any {
	var body map[string]any
	json.NewDecoder(r.Body).Decode(&body)
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests = append(f.requests, body)
	f.headers = append(f.headers, r.Header.Clone())
	return body
}

func (f *fakeProvider) last() (map[string]any, http.Header) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.requests[len(f.requests)-1], f.headers[len(f.headers)-1]
}

func (f *fakeProvider) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	gemini := strings.HasPrefix(r.URL.Path, "/v1beta/")
	if !f.authorized(r) {
		if gemini {
			w.WriteHeader(400)
			w.Write([]byte(`{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}`))
			return
		}
		w.WriteHeader(401)
		w.Write([]byte(`{"error":{"message":"Incorrect API key provided","type":"invalid_request_error"}}`))
		return
	}
	switch {
	case r.Method == "GET" && r.URL.Path == "/models":
		json.NewEncoder(w).Encode(map[string]any{"object": "list", "data": []any{
			map[string]any{"id": "gpt-5.4-mini", "created": 300},
			map[string]any{"id": "text-embedding-3-large", "created": 400},
			map[string]any{"id": "gpt-5.4", "created": 200},
			map[string]any{"id": "dall-e-3", "created": 100},
			map[string]any{"id": "o4", "created": 150},
			map[string]any{"id": "gpt-6.3-astra", "created": 250},
			map[string]any{"id": "gpt-realtime", "created": 500},
		}})
	case r.Method == "GET" && r.URL.Path == "/v1beta/models":
		// Two pages, as Gemini pages its list.
		if r.URL.Query().Get("pageToken") == "" {
			json.NewEncoder(w).Encode(map[string]any{"models": []any{
				map[string]any{"name": "models/gemini-2.5-flash", "displayName": "Gemini 2.5 Flash", "description": "Fast. Cheap.", "supportedGenerationMethods": []string{"generateContent"}},
				map[string]any{"name": "models/text-embedding-004", "supportedGenerationMethods": []string{"embedContent"}},
				map[string]any{"name": "models/gemini-3.8-flash-preview", "supportedGenerationMethods": []string{"generateContent"}},
			}, "nextPageToken": "p2"})
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"models": []any{
			map[string]any{"name": "models/gemini-3.5-flash", "displayName": "Gemini 3.5 Flash", "supportedGenerationMethods": []string{"generateContent", "countTokens"}},
			map[string]any{"name": "models/gemini-3.5-flash-lite", "supportedGenerationMethods": []string{"generateContent"}},
			map[string]any{"name": "models/gemini-3.5-pro-tts", "supportedGenerationMethods": []string{"generateContent"}},
		}})
	case r.Method == "POST" && r.URL.Path == "/chat/completions":
		body := f.record(r)
		if rf, _ := body["response_format"].(map[string]any); f.noSchema && rf["type"] == "json_schema" {
			w.WriteHeader(400)
			w.Write([]byte(`{"error":"response_format json_schema is not supported"}`))
			return
		}
		text, finish := f.answer(body)
		msg := map[string]any{"role": "assistant", "content": text}
		if finish == "refusal" {
			msg["content"], msg["refusal"], finish = nil, "I can't help with that.", "stop"
		}
		if finish == "" {
			finish = "stop"
		}
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"index": 0, "message": msg, "finish_reason": finish}}})
	case r.Method == "POST" && strings.HasPrefix(r.URL.Path, "/v1beta/models/") && strings.HasSuffix(r.URL.Path, ":generateContent"):
		body := f.record(r)
		text, finish := f.answer(body)
		if finish == "blocked" {
			json.NewEncoder(w).Encode(map[string]any{"promptFeedback": map[string]any{"blockReason": "SAFETY"}})
			return
		}
		if finish == "" {
			finish = "STOP"
		}
		json.NewEncoder(w).Encode(map[string]any{"candidates": []any{map[string]any{
			"content": map[string]any{"role": "model", "parts": []any{
				map[string]any{"text": "thinking about it", "thought": true},
				map[string]any{"text": text},
			}},
			"finishReason": finish,
		}}})
	default:
		http.NotFound(w, r)
	}
}

// providerAccount is an account with one message to summarize, pointed at
// fake providers.
func providerAccount(t *testing.T, f *fakeProvider) (*account, string) {
	t.Helper()
	keyring.MockInit()
	g := newFakeGmail()
	g.add("m1", 1000, "Invoice", "INBOX")
	m, _ := newTestService(t, g)
	m.store.PutBody(MessageDetail{ID: "m1", Subject: "Invoice", Date: 1000, Text: "Please pay by Friday."})
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	m.aiEndpoints = map[string]string{providerOpenAI: srv.URL, providerGemini: srv.URL}
	return m, srv.URL
}

func summaryAnswer(map[string]any) (string, string) {
	return mustJSON(Summary{Summary: "An invoice", KeyPoints: []string{"due Friday"}, ActionItems: []string{}}), ""
}

func TestOpenAIProvider(t *testing.T) {
	f := &fakeProvider{key: "sk-good", answer: summaryAnswer}
	m, _ := providerAccount(t, f)
	ctx := context.Background()

	if err := m.SetAIKey(ctx, "openai", "sk-bad", ""); err == nil || !strings.Contains(err.Error(), "rejected") {
		t.Fatalf("bad key: %v", err)
	}
	if st := m.GetAIStatus(); st.Configured || st.Provider != providerAnthropic {
		t.Fatalf("a rejected key changed things: %+v", st)
	}
	if err := m.SetAIKey(ctx, "openai", " sk-good\n", ""); err != nil {
		t.Fatal(err)
	}
	st := m.GetAIStatus()
	// The newest full GPT model is picked; mini, realtime and non-chat models aren't.
	if !st.Configured || st.Provider != providerOpenAI || st.Assistant != "OpenAI" || st.Model != "gpt-6.3-astra" {
		t.Fatalf("status = %+v", st)
	}
	models, err := m.ListAIModels(ctx, "openai")
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, x := range models {
		ids = append(ids, x.ID)
	}
	if strings.Join(ids, ",") != "gpt-5.4-mini,gpt-6.3-astra,gpt-5.4,o4" {
		t.Errorf("models = %v", ids)
	}

	s, err := m.Summarize(ctx, "m1", false)
	if err != nil || s.Summary != "An invoice" {
		t.Fatalf("summary = %+v, %v", s, err)
	}
	body, hdr := f.last()
	if hdr.Get("Authorization") != "Bearer sk-good" || body["model"] != "gpt-6.3-astra" {
		t.Errorf("request: auth %q, model %v", hdr.Get("Authorization"), body["model"])
	}
	rf := body["response_format"].(map[string]any)
	js := rf["json_schema"].(map[string]any)
	if rf["type"] != "json_schema" || js["strict"] != true || js["schema"].(map[string]any)["additionalProperties"] != false {
		t.Errorf("response_format = %v", rf)
	}
	msgs := body["messages"].([]any)
	if sys := msgs[0].(map[string]any); sys["role"] != "system" || !strings.Contains(sys["content"].(string), untrustedNote) {
		t.Errorf("system message = %v", sys)
	}
	if user := msgs[1].(map[string]any)["content"].(string); !strings.Contains(user, "Please pay by Friday.") {
		t.Errorf("prompt = %q", user)
	}

	if err := m.SetAIModel(ctx, "dall-e-3"); err == nil {
		t.Error("a model that isn't for text was accepted")
	}
	if err := m.SetAIModel(ctx, "gpt-5.4-mini"); err != nil {
		t.Fatal(err)
	}
	f.answer = func(map[string]any) (string, string) { return "", "refusal" }
	if _, err := m.Summarize(ctx, "m1", true); err == nil || !strings.Contains(err.Error(), "OpenAI declined") {
		t.Errorf("refusal: %v", err)
	}
	f.answer = func(map[string]any) (string, string) { return `{"summary":"An inv`, "length" }
	if _, err := m.Summarize(ctx, "m1", true); err == nil || !strings.Contains(err.Error(), "cut off") {
		t.Errorf("cut off: %v", err)
	}
	if body, _ := f.last(); body["model"] != "gpt-5.4-mini" {
		t.Errorf("model after switching = %v", body["model"])
	}

	// Switching to Claude keeps OpenAI's key, and back again.
	if err := m.SetAIProvider("anthropic"); err != nil {
		t.Fatal(err)
	}
	st = m.GetAIStatus()
	if st.Configured || st.Provider != providerAnthropic || len(st.Models) == 0 {
		t.Fatalf("after switching to Claude: %+v", st)
	}
	if p := st.Providers[1]; p.ID != providerOpenAI || !p.Configured || p.Model != "gpt-5.4-mini" {
		t.Errorf("OpenAI in the list = %+v", p)
	}
	if err := m.SetAIProvider("openai"); err != nil || !m.GetAIStatus().Configured {
		t.Fatalf("back to OpenAI: %v", err)
	}
	if err := m.ClearAIKey("openai"); err != nil || m.GetAIStatus().Configured {
		t.Fatalf("clear: %v", err)
	}
	if _, err := m.Summarize(ctx, "m1", true); err == nil || !strings.Contains(err.Error(), "AI settings") {
		t.Errorf("without a key: %v", err)
	}
	if err := m.SetAIProvider("nope"); err == nil {
		t.Error("an unknown provider was accepted")
	}
}

func TestGeminiProvider(t *testing.T) {
	f := &fakeProvider{key: "AIza-good", answer: summaryAnswer}
	m, _ := providerAccount(t, f)
	ctx := context.Background()

	if err := m.SetAIKey(ctx, "gemini", "AIza-bad", ""); err == nil || !strings.Contains(err.Error(), "rejected") {
		t.Fatalf("bad key: %v", err)
	}
	if err := m.SetAIKey(ctx, "gemini", "AIza-good", ""); err != nil {
		t.Fatal(err)
	}
	// The newest stable Flash; previews, lite and speech models aren't picked.
	if st := m.GetAIStatus(); st.Model != "gemini-3.5-flash" || st.Assistant != "Gemini" {
		t.Fatalf("status = %+v", st)
	}
	models, err := m.ListAIModels(ctx, "gemini")
	if err != nil || len(models) != 4 || models[0].Name != "Gemini 2.5 Flash" || models[0].Description != "Fast." {
		t.Fatalf("models = %+v, %v", models, err)
	}

	s, err := m.Summarize(ctx, "m1", false)
	if err != nil || s.Summary != "An invoice" {
		t.Fatalf("summary = %+v, %v (the thought part must be skipped)", s, err)
	}
	body, hdr := f.last()
	if hdr.Get("x-goog-api-key") != "AIza-good" || hdr.Get("Authorization") != "" {
		t.Errorf("auth headers = %v", hdr)
	}
	cfg := body["generationConfig"].(map[string]any)
	if cfg["responseMimeType"] != "application/json" || cfg["responseJsonSchema"] == nil {
		t.Errorf("generationConfig = %v", cfg)
	}
	sys := body["systemInstruction"].(map[string]any)["parts"].([]any)[0].(map[string]any)["text"].(string)
	if !strings.Contains(sys, untrustedNote) {
		t.Errorf("system = %q", sys)
	}

	f.answer = func(map[string]any) (string, string) { return "", "blocked" }
	if _, err := m.Summarize(ctx, "m1", true); err == nil || !strings.Contains(err.Error(), "Gemini declined") {
		t.Errorf("blocked: %v", err)
	}
	f.answer = func(map[string]any) (string, string) { return `{"summ`, "MAX_TOKENS" }
	if _, err := m.Summarize(ctx, "m1", true); err == nil || !strings.Contains(err.Error(), "cut off") {
		t.Errorf("cut off: %v", err)
	}
}

func TestCompatibleProvider(t *testing.T) {
	f := &fakeProvider{noSchema: true, answer: func(body map[string]any) (string, string) {
		return "```json\n" + mustJSON(Summary{Summary: "Local summary", KeyPoints: []string{}, ActionItems: []string{}}) + "\n```", ""
	}}
	m, base := providerAccount(t, f)
	ctx := context.Background()

	if err := m.SetAIKey(ctx, "compatible", "", "http://192.0.2.7:11434/v1"); err == nil || !strings.Contains(err.Error(), "https") {
		t.Fatalf("plain http to another computer: %v", err)
	}
	// A local server needs no key.
	if err := m.SetAIKey(ctx, "compatible", "", base+"/"); err != nil {
		t.Fatal(err)
	}
	st := m.GetAIStatus()
	if !st.Configured || st.Provider != providerCompatible || st.Model != "gpt-5.4" || st.Providers[3].BaseURL != base {
		t.Fatalf("status = %+v", st)
	}
	if err := m.SetAIModel(ctx, "dall-e-3"); err == nil {
		t.Error("a model that isn't for text was accepted")
	}
	if err := m.SetAIModel(ctx, "gpt-6.3-astra"); err != nil {
		t.Fatal(err)
	}
	if st := m.GetAIStatus(); st.Assistant != "gpt-6.3-astra" {
		t.Errorf("assistant = %q", st.Assistant)
	}

	// It can't hold the answer to a schema, so it's asked for plain JSON
	// with the schema described, and the fence around the answer is removed.
	s, err := m.Summarize(ctx, "m1", false)
	if err != nil || s.Summary != "Local summary" {
		t.Fatalf("summary = %+v, %v", s, err)
	}
	body, hdr := f.last()
	if hdr.Get("Authorization") != "" {
		t.Errorf("a key was sent: %q", hdr.Get("Authorization"))
	}
	if rf := body["response_format"].(map[string]any); rf["type"] != "json_object" {
		t.Errorf("retry response_format = %v", rf)
	}
	sys := body["messages"].([]any)[0].(map[string]any)["content"].(string)
	if !strings.Contains(sys, "JSON Schema") || !strings.Contains(sys, `"keyPoints"`) {
		t.Errorf("retry system = %q", sys)
	}

	if err := m.ClearAIKey("compatible"); err != nil || m.GetAIStatus().Configured || m.GetAIStatus().Providers[3].BaseURL != "" {
		t.Fatalf("clear: %v / %+v", err, m.GetAIStatus())
	}
}

func TestCompatibleURL(t *testing.T) {
	for in, want := range map[string]string{
		"https://openrouter.ai/api/v1/":  "https://openrouter.ai/api/v1",
		" http://localhost:11434/v1 ":    "http://localhost:11434/v1",
		"http://127.0.0.1:1234/v1":       "http://127.0.0.1:1234/v1",
		"http://[::1]:8080/v1":           "http://[::1]:8080/v1",
		"http://192.168.1.5:11434/v1":    "",
		"ftp://example.com":              "",
		"openrouter.ai/api/v1":           "",
		"https://user:pw@example.com/v1": "",
		"https://example.com/v1?x=1":     "",
		"":                               "",
	} {
		got, err := compatibleURL(in)
		if want == "" && err == nil {
			t.Errorf("%q was accepted as %q", in, got)
		}
		if want != "" && (err != nil || got != want) {
			t.Errorf("%q = %q, %v; want %q", in, got, err, want)
		}
	}
}
