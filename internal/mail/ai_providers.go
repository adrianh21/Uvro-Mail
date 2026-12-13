package mail

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/zalando/go-keyring"
)

// AI features can use one of several providers, each with the user's own
// key: Claude (the Anthropic SDK, in ai.go), OpenAI, Google Gemini, or any
// server that speaks OpenAI's Chat Completions API (OpenRouter, Mistral,
// Groq, or a model running on this PC with Ollama or LM Studio). One is
// active at a time; each keeps its own key and model in Windows Credential
// Manager, so switching back costs nothing. Every feature goes through
// askJSON, which asks for an answer matching a JSON schema.

const (
	providerAnthropic  = "anthropic"
	providerOpenAI     = "openai"
	providerGemini     = "gemini"
	providerCompatible = "compatible"

	aiProviderUser    = "ai-provider"    // the active provider
	compatibleURLUser = "compatible-url" // the OpenAI-compatible server

	openAIBaseURL = "https://api.openai.com/v1"
	geminiBaseURL = "https://generativelanguage.googleapis.com"

	// maxAIResponse caps what is read from a provider (model lists from
	// OpenRouter run to a few megabytes).
	maxAIResponse = 16 << 20
)

type providerSpec struct {
	id, name  string
	assistant string // how the app names the AI: "Claude is reading…"
	keyUser   string // keyring entries
	modelUser string
}

var providerSpecs = []providerSpec{
	{providerAnthropic, "Claude (Anthropic)", "Claude", aiKeyringUser, aiModelUser},
	{providerOpenAI, "OpenAI", "OpenAI", "openai-api-key", "openai-model"},
	{providerGemini, "Google Gemini", "Gemini", "gemini-api-key", "gemini-model"},
	{providerCompatible, "OpenAI-compatible server", "", "compatible-api-key", "compatible-model"},
}

func findProvider(id string) (providerSpec, bool) {
	for _, p := range providerSpecs {
		if p.id == id {
			return p, true
		}
	}
	return providerSpec{}, false
}

// AIProvider is a provider as AI settings shows it.
type AIProvider struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Configured bool   `json:"configured"`
	// Model is the model chosen for it, or "" if none yet.
	Model string `json:"model"`
	// BaseURL is the server's address (the OpenAI-compatible one only).
	BaseURL string `json:"baseURL"`
}

// currentProvider is the provider AI features use: the one chosen in AI
// settings, else Claude (which is what every key saved before there was a
// choice belongs to).
func currentProvider() providerSpec {
	if id, err := keyring.Get(keyringService, aiProviderUser); err == nil {
		if p, ok := findProvider(id); ok {
			return p
		}
	}
	p, _ := findProvider(providerAnthropic)
	return p
}

func secret(user string) string {
	v, err := keyring.Get(keyringService, user)
	if err != nil {
		return ""
	}
	return v
}

// providerConfigured is whether p has what it needs to be used: a key, or
// for an OpenAI-compatible server its address (a local one needs no key).
func providerConfigured(p providerSpec) bool {
	if p.id == providerCompatible {
		return secret(compatibleURLUser) != ""
	}
	return secret(p.keyUser) != ""
}

// providerModel is the model chosen for p ("" if none).
func providerModel(p providerSpec) string {
	if p.id == providerAnthropic {
		return currentAIModel().ID
	}
	return secret(p.modelUser)
}

// assistantName is how the app names the AI when p is in use.
func assistantName(p providerSpec) string {
	if p.assistant != "" {
		return p.assistant
	}
	if model := providerModel(p); model != "" {
		return model[strings.LastIndex(model, "/")+1:]
	}
	return "The AI model"
}

// GetAIStatus reports which provider and model AI features use, and
// whether they can be used.
func (m *account) GetAIStatus() AIStatus {
	p := currentProvider()
	st := AIStatus{
		Configured: providerConfigured(p),
		Provider:   p.id,
		Assistant:  assistantName(p),
		Model:      providerModel(p),
	}
	if p.id == providerAnthropic {
		st.Models = aiModels
	}
	for _, q := range providerSpecs {
		info := AIProvider{ID: q.id, Name: q.name, Configured: providerConfigured(q), Model: providerModel(q)}
		if q.id == providerCompatible {
			info.BaseURL = secret(compatibleURLUser)
		}
		st.Providers = append(st.Providers, info)
	}
	return st
}

// SetAIProvider chooses the provider AI features use. Its key is set up
// separately, with SetAIKey.
func (m *account) SetAIProvider(id string) error {
	if _, ok := findProvider(id); !ok {
		return fmt.Errorf("unknown AI provider %q", id)
	}
	return keyring.Set(keyringService, aiProviderUser, id)
}

// SetAIKey checks a provider's key (and for an OpenAI-compatible server,
// its address) against the provider, saves it and makes that provider the
// one AI features use. A key can be left empty only for an
// OpenAI-compatible server, such as a local model.
func (m *account) SetAIKey(ctx context.Context, provider, key, baseURL string) error {
	p, ok := findProvider(provider)
	if !ok {
		return fmt.Errorf("unknown AI provider %q", provider)
	}
	key = strings.TrimSpace(key)
	if p.id == providerAnthropic {
		if err := m.setClaudeKey(ctx, key); err != nil {
			return err
		}
		return m.SetAIProvider(p.id)
	}

	if key == "" && p.id != providerCompatible {
		return errors.New("enter an API key")
	}
	var base string
	if p.id == providerCompatible {
		var err error
		if base, err = compatibleURL(baseURL); err != nil {
			return err
		}
	}
	conn := m.providerConn(p, key, base)
	models, err := m.listModels(ctx, conn)
	if err != nil {
		if p.id == providerCompatible {
			return fmt.Errorf("couldn't connect: %w", err)
		}
		return fmt.Errorf("the key didn't work: %w", err)
	}
	if len(models) == 0 {
		return fmt.Errorf("%s didn't list any models this app can use", p.name)
	}

	if p.id == providerCompatible {
		if err := keyring.Set(keyringService, compatibleURLUser, base); err != nil {
			return err
		}
	}
	if key == "" {
		if err := keyring.Delete(keyringService, p.keyUser); err != nil && !errors.Is(err, keyring.ErrNotFound) {
			return err
		}
	} else if err := keyring.Set(keyringService, p.keyUser, key); err != nil {
		return err
	}
	if !slices.ContainsFunc(models, func(x AIModel) bool { return x.ID == secret(p.modelUser) }) {
		if err := keyring.Set(keyringService, p.modelUser, defaultModel(p.id, models)); err != nil {
			return err
		}
	}
	return m.SetAIProvider(p.id)
}

// ClearAIKey removes a provider's saved key (and server address), turning
// AI features off if it's the one in use.
func (m *account) ClearAIKey(provider string) error {
	p, ok := findProvider(provider)
	if !ok {
		return fmt.Errorf("unknown AI provider %q", provider)
	}
	users := []string{p.keyUser}
	if p.id == providerCompatible {
		users = append(users, compatibleURLUser)
	}
	for _, u := range users {
		if err := keyring.Delete(keyringService, u); err != nil && !errors.Is(err, keyring.ErrNotFound) {
			return err
		}
	}
	return nil
}

// ListAIModels lists the models a provider offers for its saved key.
func (m *account) ListAIModels(ctx context.Context, provider string) ([]AIModel, error) {
	p, ok := findProvider(provider)
	if !ok {
		return nil, fmt.Errorf("unknown AI provider %q", provider)
	}
	if p.id == providerAnthropic {
		return aiModels, nil
	}
	conn, err := m.savedConn(p)
	if err != nil {
		return nil, err
	}
	return m.listModels(ctx, conn)
}

// setListedModel chooses the model for a provider other than Claude, after
// checking that its key can use it.
func (m *account) setListedModel(ctx context.Context, p providerSpec, id string) error {
	conn, err := m.savedConn(p)
	if err != nil {
		return err
	}
	models, err := m.listModels(ctx, conn)
	if err != nil {
		return fmt.Errorf("couldn't switch models: %w", err)
	}
	if !slices.ContainsFunc(models, func(x AIModel) bool { return x.ID == id }) {
		return fmt.Errorf("%s doesn't offer the model %q to this key", p.name, id)
	}
	return keyring.Set(keyringService, p.modelUser, id)
}

// compatibleURL checks and tidies the address of an OpenAI-compatible
// server. Email is sent there, so it must be HTTPS unless the server runs
// on this computer.
func compatibleURL(raw string) (string, error) {
	raw = strings.TrimRight(strings.TrimSpace(raw), "/")
	if raw == "" {
		return "", errors.New("enter the server's address, such as http://localhost:11434/v1")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return "", fmt.Errorf("%q isn't a web address; it should look like https://openrouter.ai/api/v1", raw)
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", errors.New("the address can't include a user name, query or fragment")
	}
	if u.Scheme == "http" && !isLoopback(u.Hostname()) {
		return "", errors.New("use https:// for a server on another computer, so your email isn't sent unencrypted (http:// is fine for one on this PC)")
	}
	return u.String(), nil
}

func isLoopback(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// --- connections ---

// providerConn is what a request to a provider needs.
type providerConn struct {
	p    providerSpec
	key  string
	base string // API root, without a trailing slash
}

func (m *account) providerConn(p providerSpec, key, base string) providerConn {
	switch p.id {
	case providerOpenAI:
		base = openAIBaseURL
	case providerGemini:
		base = geminiBaseURL
	}
	if override := m.aiEndpoints[p.id]; override != "" && p.id != providerCompatible {
		base = override
	}
	return providerConn{p: p, key: key, base: base}
}

// savedConn is the saved connection to p, or errNoAIKey.
func (m *account) savedConn(p providerSpec) (providerConn, error) {
	if !providerConfigured(p) {
		return providerConn{}, errNoAIKey
	}
	return m.providerConn(p, secret(p.keyUser), secret(compatibleURLUser)), nil
}

// providerError is an HTTP error answer from a provider.
type providerError struct {
	status int
	msg    string
}

func (e *providerError) Error() string { return fmt.Sprintf("%d: %s", e.status, e.msg) }

// call sends one request to a provider and decodes the JSON answer.
func (m *account) call(ctx context.Context, c providerConn, method, path string, body, out any) error {
	ctx, cancel := context.WithTimeout(ctx, aiRequestTimeout)
	defer cancel()
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.key != "" {
		if c.p.id == providerGemini {
			req.Header.Set("x-goog-api-key", c.key)
		} else {
			req.Header.Set("Authorization", "Bearer "+c.key)
		}
	}
	client := m.aiHTTP
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxAIResponse))
	if err != nil {
		return err
	}
	if resp.StatusCode/100 != 2 {
		return &providerError{status: resp.StatusCode, msg: errorText(data)}
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("unexpected answer: %w", err)
	}
	return nil
}

// errorText finds the message in a provider's error answer.
func errorText(data []byte) string {
	var e struct {
		Error json.RawMessage `json:"error"`
	}
	msg := strings.TrimSpace(string(data))
	if json.Unmarshal(data, &e) == nil && len(e.Error) > 0 {
		var inner struct {
			Message string `json:"message"`
		}
		var s string
		if json.Unmarshal(e.Error, &inner) == nil && inner.Message != "" {
			msg = inner.Message
		} else if json.Unmarshal(e.Error, &s) == nil && s != "" {
			msg = s
		}
	}
	if len(msg) > 300 {
		msg = msg[:300] + "…"
	}
	return msg
}

// providerFailure turns a failed request into a message for the UI.
func providerFailure(c providerConn, err error) error {
	name := c.p.name
	var pe *providerError
	if !errors.As(err, &pe) {
		if isNetError(err) && !errors.Is(err, context.Canceled) {
			return fmt.Errorf("couldn't reach %s: %w", name, err)
		}
		return err
	}
	keyProblem := strings.Contains(strings.ToLower(pe.msg), "api key")
	switch {
	case pe.status == 401 || (pe.status == 400 && keyProblem && c.p.id == providerGemini):
		return fmt.Errorf("the %s API key was rejected; update it in AI settings", name)
	case pe.status == 403:
		return errors.New("this API key doesn't have access to the chosen model; pick another in AI settings")
	case pe.status == 404:
		return fmt.Errorf("%s couldn't find that (%s); check the model in AI settings", name, pe.msg)
	case pe.status == 429:
		return fmt.Errorf("%s's rate limit or quota was reached; try again later (%s)", name, pe.msg)
	case pe.status >= 500:
		return fmt.Errorf("%s is busy or having problems; try again shortly", name)
	}
	return fmt.Errorf("%s error (%d): %s", name, pe.status, pe.msg)
}

// --- model lists ---

// listModels lists the models c's key can use for text, newest or most
// likely first.
func (m *account) listModels(ctx context.Context, c providerConn) ([]AIModel, error) {
	var models []AIModel
	var err error
	if c.p.id == providerGemini {
		models, err = m.geminiModels(ctx, c)
	} else {
		models, err = m.chatModels(ctx, c)
	}
	if err != nil {
		return nil, providerFailure(c, err)
	}
	return models, nil
}

// Words in the names of models that don't answer text prompts.
var notTextModels = []string{"embed", "tts", "whisper", "dall-e", "transcribe", "audio", "realtime", "image",
	"moderation", "search", "davinci", "babbage", "sora", "computer-use", "robotics", "live", "aqa", "veo", "imagen"}

func textModel(id string) bool {
	id = strings.ToLower(id)
	for _, w := range notTextModels {
		if strings.Contains(id, w) {
			return false
		}
	}
	return true
}

type listedModel struct {
	ID      string `json:"id"`
	Created int64  `json:"created"`
}

func (m *account) chatModels(ctx context.Context, c providerConn) ([]AIModel, error) {
	var list struct {
		Data []listedModel `json:"data"`
	}
	if err := m.call(ctx, c, http.MethodGet, "/models", nil, &list); err != nil {
		return nil, err
	}
	data := list.Data
	if c.p.id == providerOpenAI {
		// OpenAI also lists models for images, speech and embeddings.
		data = slices.DeleteFunc(data, func(x listedModel) bool {
			chat := strings.HasPrefix(x.ID, "gpt-") || strings.HasPrefix(x.ID, "chatgpt-") ||
				(len(x.ID) > 1 && x.ID[0] == 'o' && x.ID[1] >= '0' && x.ID[1] <= '9')
			return !chat || !textModel(x.ID)
		})
		slices.SortStableFunc(data, func(a, b listedModel) int {
			if a.Created != b.Created {
				return cmp.Compare(b.Created, a.Created)
			}
			return strings.Compare(a.ID, b.ID)
		})
	} else {
		data = slices.DeleteFunc(data, func(x listedModel) bool { return !textModel(x.ID) })
		slices.SortStableFunc(data, func(a, b listedModel) int {
			return strings.Compare(strings.ToLower(a.ID), strings.ToLower(b.ID))
		})
	}
	models := make([]AIModel, 0, len(data))
	for _, x := range data {
		if x.ID != "" {
			models = append(models, AIModel{ID: x.ID, Name: x.ID})
		}
	}
	return models, nil
}

func (m *account) geminiModels(ctx context.Context, c providerConn) ([]AIModel, error) {
	var models []AIModel
	token := ""
	for range 10 {
		var page struct {
			Models []struct {
				Name        string   `json:"name"`
				DisplayName string   `json:"displayName"`
				Description string   `json:"description"`
				Methods     []string `json:"supportedGenerationMethods"`
			} `json:"models"`
			Next string `json:"nextPageToken"`
		}
		path := "/v1beta/models?pageSize=1000"
		if token != "" {
			path += "&pageToken=" + url.QueryEscape(token)
		}
		if err := m.call(ctx, c, http.MethodGet, path, nil, &page); err != nil {
			return nil, err
		}
		for _, x := range page.Models {
			id := strings.TrimPrefix(x.Name, "models/")
			if !strings.Contains(id, "gemini") || !textModel(id) || !slices.Contains(x.Methods, "generateContent") {
				continue
			}
			name := x.DisplayName
			if name == "" {
				name = id
			}
			models = append(models, AIModel{ID: id, Name: name, Description: firstSentence(x.Description)})
		}
		if token = page.Next; token == "" {
			break
		}
	}
	return models, nil
}

func firstSentence(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.Index(s, ". "); i >= 0 {
		s = s[:i+1]
	}
	if len(s) > 160 {
		s = s[:160] + "…"
	}
	return s
}

var versionRe = regexp.MustCompile(`\d+(?:\.\d+)?`)

func modelVersion(id string) float64 {
	v, _ := strconv.ParseFloat(versionRe.FindString(id), 64)
	return v
}

// defaultModel picks a sensible model from a provider's list for a newly
// saved key; it can be changed in AI settings.
func defaultModel(provider string, models []AIModel) string {
	if len(models) == 0 {
		return ""
	}
	has := func(id string, words ...string) bool {
		for _, w := range words {
			if strings.Contains(id, w) {
				return true
			}
		}
		return false
	}
	switch provider {
	case providerOpenAI:
		// The newest full GPT model (the list is newest first).
		for _, x := range models {
			if strings.HasPrefix(x.ID, "gpt-") && !has(x.ID, "mini", "nano", "pro", "chat-latest", "codex", "oss", "preview") {
				return x.ID
			}
		}
	case providerGemini:
		// The newest stable Flash model: quick, cheap and good enough.
		best, bestV := "", -1.0
		for _, x := range models {
			if has(x.ID, "flash") && !has(x.ID, "lite", "preview", "exp", "thinking") {
				if v := modelVersion(x.ID); v > bestV {
					best, bestV = x.ID, v
				}
			}
		}
		if best != "" {
			return best
		}
	}
	return models[0].ID
}

// --- asking ---

// askProvider is askJSON for providers other than Claude: it returns the
// model's JSON answer as text.
func (m *account) askProvider(ctx context.Context, p providerSpec, system, prompt string, schema map[string]any) (string, error) {
	c, err := m.savedConn(p)
	if err != nil {
		return "", err
	}
	model := secret(p.modelUser)
	if model == "" {
		return "", errors.New("choose a model in AI settings to use AI features")
	}
	var text string
	if p.id == providerGemini {
		text, err = m.askGemini(ctx, c, model, system, prompt, schema)
	} else {
		text, err = m.askChat(ctx, c, model, system, prompt, schema)
	}
	if err != nil {
		return "", providerFailure(c, err)
	}
	return stripFences(text), nil
}

var (
	errDeclined = errors.New("declined")
	errCutOff   = errors.New("cut off")
)

func isNetError(err error) bool {
	var ne net.Error
	var ue *url.Error
	return errors.As(err, &ne) || errors.As(err, &ue)
}

// askChat asks through OpenAI's Chat Completions API.
func (m *account) askChat(ctx context.Context, c providerConn, model, system, prompt string, schema map[string]any) (string, error) {
	body := map[string]any{
		"model": model,
		"messages": []map[string]string{
			{"role": "system", "content": system},
			{"role": "user", "content": prompt},
		},
		"response_format": map[string]any{
			"type":        "json_schema",
			"json_schema": map[string]any{"name": "answer", "strict": true, "schema": schema},
		},
	}
	var resp chatResponse
	err := m.call(ctx, c, http.MethodPost, "/chat/completions", body, &resp)
	var pe *providerError
	if c.p.id == providerCompatible && errors.As(err, &pe) && (pe.status == 400 || pe.status == 422) {
		// Some servers can't hold the answer to a schema; ask for plain
		// JSON and describe the schema instead.
		schemaText, _ := json.Marshal(schema)
		body["messages"] = []map[string]string{
			{"role": "system", "content": system + "\n\nAnswer with only a JSON object that matches this JSON Schema:\n" + string(schemaText)},
			{"role": "user", "content": prompt},
		}
		body["response_format"] = map[string]any{"type": "json_object"}
		resp = chatResponse{}
		err = m.call(ctx, c, http.MethodPost, "/chat/completions", body, &resp)
	}
	if err != nil {
		return "", err
	}
	if len(resp.Choices) == 0 {
		return "", fmt.Errorf("%s gave no answer", c.p.name)
	}
	choice := resp.Choices[0]
	switch {
	case choice.Message.Refusal != "" || choice.FinishReason == "content_filter":
		return "", errDeclined
	case choice.FinishReason == "length":
		return "", errCutOff
	}
	return choice.Message.Content, nil
}

type chatResponse struct {
	Choices []struct {
		Message struct {
			Content string `json:"content"`
			Refusal string `json:"refusal"`
		} `json:"message"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
}

// askGemini asks through Gemini's generateContent.
func (m *account) askGemini(ctx context.Context, c providerConn, model, system, prompt string, schema map[string]any) (string, error) {
	part := func(text string) map[string]any { return map[string]any{"parts": []map[string]string{{"text": text}}} }
	user := part(prompt)
	user["role"] = "user"
	body := map[string]any{
		"systemInstruction": part(system),
		"contents":          []any{user},
		"generationConfig": map[string]any{
			"responseMimeType":   "application/json",
			"responseJsonSchema": schema,
		},
	}
	var resp struct {
		Candidates []struct {
			Content struct {
				Parts []struct {
					Text    string `json:"text"`
					Thought bool   `json:"thought"`
				} `json:"parts"`
			} `json:"content"`
			FinishReason string `json:"finishReason"`
		} `json:"candidates"`
		PromptFeedback struct {
			BlockReason string `json:"blockReason"`
		} `json:"promptFeedback"`
	}
	if err := m.call(ctx, c, http.MethodPost, "/v1beta/models/"+url.PathEscape(model)+":generateContent", body, &resp); err != nil {
		return "", err
	}
	if resp.PromptFeedback.BlockReason != "" || len(resp.Candidates) == 0 {
		return "", errDeclined
	}
	cand := resp.Candidates[0]
	var text strings.Builder
	for _, p := range cand.Content.Parts {
		if !p.Thought {
			text.WriteString(p.Text)
		}
	}
	switch cand.FinishReason {
	case "", "STOP":
	case "MAX_TOKENS":
		return "", errCutOff
	default:
		// SAFETY, PROHIBITED_CONTENT, BLOCKLIST, SPII, RECITATION, …
		if text.Len() == 0 {
			return "", errDeclined
		}
	}
	return text.String(), nil
}

// stripFences removes a ```json fence some local models put around JSON.
func stripFences(s string) string {
	s = strings.TrimSpace(s)
	if !strings.HasPrefix(s, "```") {
		return s
	}
	s = strings.TrimPrefix(s, "```")
	s = strings.TrimPrefix(s, "json")
	return strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(s), "```"))
}
