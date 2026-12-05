package mail

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"golang.org/x/time/rate"
	"google.golang.org/api/gmail/v1"
	"google.golang.org/api/option"
)

// fakeGmail is a minimal in-memory Gmail API covering what the syncer uses.
type fakeGmail struct {
	mu          sync.Mutex
	messages    map[string]*gmail.Message
	historyID   uint64
	history     []*gmail.History
	minHistory  uint64 // history before this id is "expired" (404)
	labels      []*gmail.Label
	sent        []*gmail.Message
	drafts      map[string]*gmail.Draft
	nextID      int
	lastQuery   string // of the last messages.list
	rateLimitN  atomic.Int32
	getCalls    atomic.Int32
	historyHits atomic.Int32
	threadCalls atomic.Int32
	modifyOnly  bool // token only has gmail.modify: permanent deletion is refused
	filters     []*gmail.Filter
	sendAs      []*gmail.SendAs
	noSettings  bool // token lacks gmail.settings.basic: filters are refused
}

func newFakeGmail() *fakeGmail {
	return &fakeGmail{messages: map[string]*gmail.Message{}, drafts: map[string]*gmail.Draft{}, historyID: 100, labels: []*gmail.Label{
		{Id: "INBOX", Name: "INBOX", Type: "system"},
		{Id: "SENT", Name: "SENT", Type: "system"},
		{Id: "Label_1", Name: "Receipts", Type: "user", Color: &gmail.LabelColor{BackgroundColor: "#16a766", TextColor: "#ffffff"}},
	}}
}

func (f *fakeGmail) add(id string, date int64, subject string, labels ...string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.historyID++
	f.messages[id] = &gmail.Message{
		Id: id, ThreadId: "t" + id, InternalDate: date, LabelIds: labels, Snippet: subject,
		Payload: &gmail.MessagePart{Headers: []*gmail.MessagePartHeader{
			{Name: "From", Value: "Sender <s@example.com>"},
			{Name: "Subject", Value: subject},
		}},
	}
	f.history = append(f.history, &gmail.History{Id: f.historyID,
		MessagesAdded: []*gmail.HistoryMessageAdded{{Message: &gmail.Message{Id: id}}}})
}

func (f *fakeGmail) relabel(id string, add, remove []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.historyID++
	m := f.messages[id]
	m.LabelIds = slices.DeleteFunc(m.LabelIds, func(l string) bool { return slices.Contains(remove, l) })
	m.LabelIds = append(m.LabelIds, add...)
	h := &gmail.History{Id: f.historyID}
	if len(add) > 0 {
		h.LabelsAdded = []*gmail.HistoryLabelAdded{{Message: &gmail.Message{Id: id}, LabelIds: add}}
	}
	if len(remove) > 0 {
		h.LabelsRemoved = []*gmail.HistoryLabelRemoved{{Message: &gmail.Message{Id: id}, LabelIds: remove}}
	}
	f.history = append(f.history, h)
}

// relabelLocked applies a label change and records history; f.mu must be held.
func (f *fakeGmail) relabelLocked(id string, add, remove []string) {
	m, ok := f.messages[id]
	if !ok {
		return
	}
	f.historyID++
	m.LabelIds = slices.DeleteFunc(m.LabelIds, func(l string) bool { return slices.Contains(remove, l) })
	for _, l := range add {
		if !slices.Contains(m.LabelIds, l) {
			m.LabelIds = append(m.LabelIds, l)
		}
	}
	h := &gmail.History{Id: f.historyID}
	if len(add) > 0 {
		h.LabelsAdded = []*gmail.HistoryLabelAdded{{Message: &gmail.Message{Id: id}, LabelIds: add}}
	}
	if len(remove) > 0 {
		h.LabelsRemoved = []*gmail.HistoryLabelRemoved{{Message: &gmail.Message{Id: id}, LabelIds: remove}}
	}
	f.history = append(f.history, h)
}

func (f *fakeGmail) remove(id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.historyID++
	delete(f.messages, id)
	f.history = append(f.history, &gmail.History{Id: f.historyID,
		MessagesDeleted: []*gmail.HistoryMessageDeleted{{Message: &gmail.Message{Id: id}}}})
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

func gerror(w http.ResponseWriter, code int, reason string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
		"code": code, "message": reason, "errors": []map[string]string{{"reason": reason}},
	}})
}

// readUpload splits a multipart/related media upload into its JSON metadata
// and the raw message bytes.
func readUpload(r *http.Request, meta any) []byte {
	_, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil {
		panic(err)
	}
	mr := multipart.NewReader(r.Body, params["boundary"])
	p, err := mr.NextPart()
	if err != nil {
		panic(err)
	}
	json.NewDecoder(p).Decode(meta)
	p, err = mr.NextPart()
	if err != nil {
		panic(err)
	}
	media, _ := io.ReadAll(p)
	return media
}

func (f *fakeGmail) serveUpload(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/upload/gmail/v1/users/me/")
	f.nextID++
	n := strconv.Itoa(f.nextID)
	switch {
	case path == "messages/send":
		var m gmail.Message
		m.Raw = base64.URLEncoding.EncodeToString(readUpload(r, &m))
		f.sent = append(f.sent, &m)
		writeJSON(w, &gmail.Message{Id: "sent" + n, ThreadId: m.ThreadId})
	case path == "drafts" && r.Method == http.MethodPost:
		var d gmail.Draft
		raw := readUpload(r, &d)
		d.Id = "d" + n
		d.Message = &gmail.Message{Id: "dm" + n, ThreadId: d.Message.ThreadId, Raw: base64.URLEncoding.EncodeToString(raw)}
		f.drafts[d.Id] = &d
		writeJSON(w, &d)
	case path == "drafts/send":
		var d gmail.Draft
		raw := readUpload(r, &d)
		existing, ok := f.drafts[d.Id]
		if !ok {
			gerror(w, http.StatusNotFound, "notFound")
			return
		}
		delete(f.drafts, d.Id)
		m := &gmail.Message{Id: "sent" + n, ThreadId: existing.Message.ThreadId, Raw: base64.URLEncoding.EncodeToString(raw)}
		f.sent = append(f.sent, m)
		writeJSON(w, m)
	case strings.HasPrefix(path, "drafts/") && r.Method == http.MethodPut:
		id := strings.TrimPrefix(path, "drafts/")
		var d gmail.Draft
		raw := readUpload(r, &d)
		existing, ok := f.drafts[id]
		if !ok {
			gerror(w, http.StatusNotFound, "notFound")
			return
		}
		existing.Message = &gmail.Message{Id: "dm" + n, ThreadId: existing.Message.ThreadId, Raw: base64.URLEncoding.EncodeToString(raw)}
		writeJSON(w, existing)
	default:
		http.NotFound(w, r)
	}
}

func (f *fakeGmail) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/upload/") {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.serveUpload(w, r)
		return
	}
	path := strings.TrimPrefix(r.URL.Path, "/gmail/v1/users/me/")
	q := r.URL.Query()
	f.mu.Lock()
	defer f.mu.Unlock()

	switch {
	case path == "drafts" && r.Method == http.MethodGet:
		resp := &gmail.ListDraftsResponse{}
		for _, d := range f.drafts {
			resp.Drafts = append(resp.Drafts, &gmail.Draft{Id: d.Id, Message: &gmail.Message{Id: d.Message.Id}})
		}
		writeJSON(w, resp)

	case strings.HasPrefix(path, "drafts/") && r.Method == http.MethodGet:
		d, ok := f.drafts[strings.TrimPrefix(path, "drafts/")]
		if !ok {
			gerror(w, http.StatusNotFound, "notFound")
			return
		}
		writeJSON(w, d)

	case strings.HasPrefix(path, "drafts/") && r.Method == http.MethodDelete:
		id := strings.TrimPrefix(path, "drafts/")
		if _, ok := f.drafts[id]; !ok {
			gerror(w, http.StatusNotFound, "notFound")
			return
		}
		delete(f.drafts, id)
		w.WriteHeader(http.StatusNoContent)

	case path == "drafts/send" && r.Method == http.MethodPost:
		var d gmail.Draft
		json.NewDecoder(r.Body).Decode(&d)
		existing, ok := f.drafts[d.Id]
		if !ok {
			gerror(w, http.StatusNotFound, "notFound")
			return
		}
		delete(f.drafts, d.Id)
		f.nextID++
		m := &gmail.Message{Id: "sent" + strconv.Itoa(f.nextID), ThreadId: existing.Message.ThreadId, Raw: existing.Message.Raw}
		f.sent = append(f.sent, m)
		writeJSON(w, m)

	case path == "settings/sendAs":
		writeJSON(w, &gmail.ListSendAsResponse{SendAs: f.sendAs})

	case strings.HasPrefix(path, "settings/filters") && f.noSettings:
		gerror(w, http.StatusForbidden, "insufficientPermissions")

	case path == "settings/filters" && r.Method == http.MethodPost:
		var fl gmail.Filter
		json.NewDecoder(r.Body).Decode(&fl)
		fl.Id = "f" + strconv.Itoa(len(f.filters)+1)
		f.filters = append(f.filters, &fl)
		writeJSON(w, &fl)

	case path == "settings/filters":
		writeJSON(w, &gmail.ListFiltersResponse{Filter: f.filters})

	case strings.HasPrefix(path, "settings/filters/") && r.Method == http.MethodDelete:
		id := strings.TrimPrefix(path, "settings/filters/")
		f.filters = slices.DeleteFunc(f.filters, func(x *gmail.Filter) bool { return x.Id == id })
		w.WriteHeader(http.StatusNoContent)

	case path == "labels" && r.Method == http.MethodPost:
		var l gmail.Label
		json.NewDecoder(r.Body).Decode(&l)
		l.Id, l.Type = "Label_"+strconv.Itoa(len(f.labels)+1), "user"
		f.labels = append(f.labels, &l)
		writeJSON(w, &l)

	case path == "labels":
		writeJSON(w, &gmail.ListLabelsResponse{Labels: f.labels})

	case strings.HasPrefix(path, "labels/"):
		id := strings.TrimPrefix(path, "labels/")
		i := slices.IndexFunc(f.labels, func(l *gmail.Label) bool { return l.Id == id })
		if i < 0 && r.Method == http.MethodGet && id == strings.ToUpper(id) {
			// System labels such as TRASH and SPAM always exist.
			f.labels = append(f.labels, &gmail.Label{Id: id, Name: id, Type: "system"})
			i = len(f.labels) - 1
		}
		if i < 0 {
			gerror(w, http.StatusNotFound, "notFound")
			return
		}
		l := f.labels[i]
		switch r.Method {
		case http.MethodGet:
			out := *l
			for _, m := range f.messages {
				if slices.Contains(m.LabelIds, id) {
					out.MessagesTotal++
				}
			}
			writeJSON(w, &out)
		case http.MethodPatch:
			var raw map[string]json.RawMessage
			json.NewDecoder(r.Body).Decode(&raw)
			if v, ok := raw["name"]; ok {
				json.Unmarshal(v, &l.Name)
			}
			if v, ok := raw["color"]; ok {
				l.Color = nil
				json.Unmarshal(v, &l.Color)
			}
			writeJSON(w, l)
		case http.MethodDelete:
			f.labels = slices.Delete(f.labels, i, i+1)
			for _, m := range f.messages {
				m.LabelIds = slices.DeleteFunc(m.LabelIds, func(x string) bool { return x == id })
			}
			w.WriteHeader(http.StatusNoContent)
		}

	case path == "messages/batchDelete" && r.Method == http.MethodPost:
		if f.modifyOnly {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusForbidden)
			json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
				"code": 403, "message": "Request had insufficient authentication scopes.",
				"errors": []map[string]string{{"reason": "insufficientPermissions"}},
			}})
			return
		}
		var req gmail.BatchDeleteMessagesRequest
		json.NewDecoder(r.Body).Decode(&req)
		for _, id := range req.Ids {
			delete(f.messages, id)
		}
		w.WriteHeader(http.StatusNoContent)

	case path == "messages/batchModify" && r.Method == http.MethodPost:
		var req gmail.BatchModifyMessagesRequest
		json.NewDecoder(r.Body).Decode(&req)
		for _, id := range req.Ids {
			f.relabelLocked(id, req.AddLabelIds, req.RemoveLabelIds)
		}
		w.WriteHeader(http.StatusNoContent)

	case path == "messages/send" && r.Method == http.MethodPost:
		var m gmail.Message
		json.NewDecoder(r.Body).Decode(&m)
		f.sent = append(f.sent, &m)
		writeJSON(w, &gmail.Message{Id: "sent1", ThreadId: m.ThreadId})

	case strings.HasSuffix(path, "/trash") && r.Method == http.MethodPost:
		id := strings.TrimSuffix(strings.TrimPrefix(path, "messages/"), "/trash")
		f.relabelLocked(id, []string{"TRASH"}, []string{"INBOX", "SPAM"})
		writeJSON(w, f.messages[id])

	case strings.HasSuffix(path, "/untrash") && r.Method == http.MethodPost:
		id := strings.TrimSuffix(strings.TrimPrefix(path, "messages/"), "/untrash")
		f.relabelLocked(id, []string{"INBOX"}, []string{"TRASH"})
		writeJSON(w, f.messages[id])

	case strings.HasPrefix(path, "threads/"):
		id := strings.TrimPrefix(path, "threads/")
		f.threadCalls.Add(1)
		t := &gmail.Thread{Id: id}
		for _, m := range f.messages {
			if m.ThreadId == id {
				t.Messages = append(t.Messages, &gmail.Message{Id: m.Id, ThreadId: id})
			}
		}
		if len(t.Messages) == 0 {
			gerror(w, http.StatusNotFound, "notFound")
			return
		}
		writeJSON(w, t)

	case path == "profile":
		writeJSON(w, &gmail.Profile{EmailAddress: "me@example.com", HistoryId: f.historyID})

	case path == "messages":
		f.lastQuery = q.Get("q")
		var list []*gmail.Message
		for _, m := range f.messages {
			want := q["labelIds"]
			if !slices.ContainsFunc(want, func(l string) bool { return !slices.Contains(m.LabelIds, l) }) &&
				(q.Get("includeSpamTrash") == "true" || slices.Contains(want, "SPAM") || slices.Contains(want, "TRASH") ||
					!slices.ContainsFunc(m.LabelIds, func(l string) bool { return l == "SPAM" || l == "TRASH" })) {
				list = append(list, m)
			}
		}
		sort.Slice(list, func(i, j int) bool { return list[i].InternalDate > list[j].InternalDate })
		start, _ := strconv.Atoi(q.Get("pageToken"))
		size, _ := strconv.Atoi(q.Get("maxResults"))
		if size == 0 {
			size = 100
		}
		size = min(size, 2) // force pagination in tests
		end := min(start+size, len(list))
		resp := &gmail.ListMessagesResponse{}
		for _, m := range list[start:end] {
			resp.Messages = append(resp.Messages, &gmail.Message{Id: m.Id, ThreadId: m.ThreadId})
		}
		if end < len(list) {
			resp.NextPageToken = strconv.Itoa(end)
		}
		writeJSON(w, resp)

	case strings.HasPrefix(path, "messages/"):
		f.getCalls.Add(1)
		if f.rateLimitN.Load() > 0 {
			f.rateLimitN.Add(-1)
			gerror(w, http.StatusTooManyRequests, "rateLimitExceeded")
			return
		}
		m, ok := f.messages[strings.TrimPrefix(path, "messages/")]
		if !ok {
			gerror(w, http.StatusNotFound, "notFound")
			return
		}
		writeJSON(w, m)

	case path == "history":
		f.historyHits.Add(1)
		start, _ := strconv.ParseUint(q.Get("startHistoryId"), 10, 64)
		if start < f.minHistory {
			gerror(w, http.StatusNotFound, "notFound")
			return
		}
		resp := &gmail.ListHistoryResponse{HistoryId: f.historyID}
		for _, h := range f.history {
			if h.Id > start {
				resp.History = append(resp.History, h)
			}
		}
		writeJSON(w, resp)

	default:
		http.NotFound(w, r)
	}
}

func newFakeClient(t *testing.T, f *fakeGmail) *gmail.Service {
	t.Helper()
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	gm, err := gmail.NewService(context.Background(),
		option.WithEndpoint(srv.URL+"/"), option.WithHTTPClient(srv.Client()))
	if err != nil {
		t.Fatal(err)
	}
	return gm
}

func newTestSyncer(t *testing.T, f *fakeGmail) (*syncer, *Store, *atomic.Int32) {
	t.Helper()
	gm := newFakeClient(t, f)
	store := newTestStore(t)
	var changes atomic.Int32
	s := newSyncer(gm, store, nil, func() { changes.Add(1) })
	s.limiter = rate.NewLimiter(rate.Inf, 0) // no client-side throttling in tests
	return s, store, &changes
}

func inboxIDs(t *testing.T, s *Store) []string {
	t.Helper()
	got, _, err := s.ListByLabel("INBOX", "", 100)
	if err != nil {
		t.Fatal(err)
	}
	return ids(got)
}

func TestSyncFullThenIncremental(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "first", "INBOX", "UNREAD")
	f.add("m2", 2000, "second", "INBOX")
	f.add("m3", 3000, "archived")
	f.add("m4", 4000, "third", "INBOX")
	s, store, changes := newTestSyncer(t, f)
	ctx := context.Background()

	if err := s.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	if got := inboxIDs(t, store); !slices.Equal(got, []string{"m4", "m2", "m1"}) {
		t.Fatalf("inbox after full sync = %v", got)
	}
	if ok, _ := store.ExistingIDs([]string{"m3"}); !ok["m3"] {
		t.Error("recent non-inbox message not cached")
	}
	if hid, ok, _ := store.getMetaUint(metaHistoryID); !ok || hid != f.historyID {
		t.Errorf("history id = %d (ok=%v), want %d", hid, ok, f.historyID)
	}
	if st := s.Status(); st.State != "idle" || st.LastSync == 0 {
		t.Errorf("status after sync = %+v", st)
	}

	// Changes on the server: new mail, mark read, archive, delete.
	f.add("m5", 5000, "new mail", "INBOX", "UNREAD")
	f.relabel("m1", nil, []string{"UNREAD"})
	f.relabel("m2", nil, []string{"INBOX"})
	f.remove("m4")
	getsBefore := f.getCalls.Load()
	changesBefore := changes.Load()

	if err := s.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	if got := inboxIDs(t, store); !slices.Equal(got, []string{"m5", "m1"}) {
		t.Fatalf("inbox after incremental = %v", got)
	}
	page, _, _ := store.ListByLabel("INBOX", "", 10)
	if !page[0].Unread || page[1].Unread {
		t.Errorf("unread flags wrong: %+v", page)
	}
	// Only the new message should be fetched; label changes apply locally.
	if n := f.getCalls.Load() - getsBefore; n != 1 {
		t.Errorf("incremental sync made %d message fetches, want 1", n)
	}
	if changes.Load() == changesBefore {
		t.Error("onChange not called after changes")
	}

	// A sync with nothing new does no fetches and no change notification.
	getsBefore, changesBefore = f.getCalls.Load(), changes.Load()
	if err := s.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	if f.getCalls.Load() != getsBefore || changes.Load() != changesBefore {
		t.Error("idle sync did work")
	}
}

func TestSyncExpiredHistoryResyncs(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "old", "INBOX")
	s, store, _ := newTestSyncer(t, f)
	ctx := context.Background()
	if err := s.Sync(ctx); err != nil {
		t.Fatal(err)
	}

	// Server drops old history and the mailbox changes completely.
	f.remove("m1")
	f.add("m2", 2000, "fresh", "INBOX")
	f.mu.Lock()
	f.minHistory = f.historyID // our stored id is now too old
	f.history = nil
	f.mu.Unlock()

	if err := s.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	if got := inboxIDs(t, store); !slices.Equal(got, []string{"m2"}) {
		t.Errorf("inbox after resync = %v", got)
	}
}

func TestSyncRetriesRateLimits(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "a", "INBOX")
	f.add("m2", 2000, "b", "INBOX")
	f.rateLimitN.Store(2)
	s, store, _ := newTestSyncer(t, f)
	if err := s.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := inboxIDs(t, store); len(got) != 2 {
		t.Errorf("inbox = %v", got)
	}
}

func TestSyncFullSyncResumesWithStartHistory(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "a", "INBOX")
	s, store, _ := newTestSyncer(t, f)

	// Simulate an interrupted first sync: start history recorded, m1 cached,
	// then m1 was archived on the server before we resumed.
	startHID := f.historyID
	store.setMetaUint(metaFullSyncHistory, startHID)
	store.UpsertMessage(storedMessage{MessageSummary: MessageSummary{ID: "m1", Date: 1000}, Labels: []string{"INBOX"}})
	f.relabel("m1", nil, []string{"INBOX"})

	if err := s.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := inboxIDs(t, store); len(got) != 0 {
		t.Errorf("stale cached message not corrected on resume: %v", got)
	}
	if _, ok, _ := store.getMeta(metaFullSyncHistory); ok {
		t.Error("resume marker not cleared")
	}
}
