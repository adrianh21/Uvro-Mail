package mail

import (
	"context"
	"errors"
	"fmt"
	"log"
	"math"
	"math/rand/v2"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/sync/errgroup"
	"golang.org/x/time/rate"
	"google.golang.org/api/gmail/v1"
	"google.golang.org/api/googleapi"
)

const (
	// The first sync downloads metadata for up to this many inbox messages,
	// plus this many of the most recent messages across all mail.
	initialInboxLimit  = 2000
	initialRecentLimit = 500

	pollInterval = 30 * time.Second

	// Gmail meters each user in quota units: 6,000 units per minute by
	// default (100/s). Background work (sync, backfills) spends at most half
	// of that, so opening, replying and actions in the UI always have room.
	quotaUnitsPerSecond = 50
	quotaBurst          = 100
	fetchConcurrency    = 8

	// Quota cost of each Gmail call the syncer makes.
	costMessagesGet  = 5
	costMessagesList = 5
	costHistoryList  = 2
	costLabelsList   = 1
)

// Rate-limit retries back off from retryBase, doubling up to retryMax, for
// about two minutes in total: enough to outlast Gmail's per-minute window.
var (
	retryBase     = 2 * time.Second
	retryMax      = 30 * time.Second
	retryAttempts = 7

	// The UI's own Gmail calls retry for about 15 seconds instead: someone
	// is waiting on them.
	quickRetryAttempts = 4
)

// SyncStatus is pushed to the frontend as the "sync:status" event.
type SyncStatus struct {
	State    string `json:"state"` // "idle" | "syncing" | "error"
	Phase    string `json:"phase"` // "initial" | "incremental" | ""
	Done     int    `json:"done"`
	Total    int    `json:"total"`
	Error    string `json:"error"`
	LastSync int64  `json:"lastSync"` // unix ms of last successful sync
}

// syncer keeps the Store in step with Gmail.
type syncer struct {
	gm       *gmail.Service
	store    *Store
	limiter  *rate.Limiter
	onStatus func(SyncStatus)
	onChange func()
	onNew    func([]MessageSummary) // unread mail that just arrived in the inbox

	run sync.Mutex // one sync at a time

	complete sync.Map // ids of threads known to be fully cached

	mu     sync.Mutex
	status SyncStatus
}

func newSyncer(gm *gmail.Service, store *Store, onStatus func(SyncStatus), onChange func()) *syncer {
	s := &syncer{
		gm:       gm,
		store:    store,
		limiter:  rate.NewLimiter(quotaUnitsPerSecond, quotaBurst),
		onStatus: onStatus,
		onChange: onChange,
	}
	if last, ok, _ := store.getMetaUint(metaLastSync); ok && last <= math.MaxInt64 {
		s.status.LastSync = int64(last)
	}
	s.status.State = "idle"
	return s
}

func (s *syncer) Status() SyncStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.status
}

func (s *syncer) setStatus(update func(*SyncStatus)) {
	s.mu.Lock()
	update(&s.status)
	st := s.status
	s.mu.Unlock()
	if s.onStatus != nil {
		s.onStatus(st)
	}
}

// Run syncs immediately, then every pollInterval or whenever trigger fires,
// until ctx is cancelled.
func (s *syncer) Run(ctx context.Context, trigger <-chan struct{}) {
	ticker := time.NewTicker(pollInterval)
	defer ticker.Stop()
	for {
		// Errors are reported through status.
		if s.Sync(ctx) == nil {
			if err := s.backfillRecipients(ctx); err != nil && ctx.Err() == nil {
				log.Printf("backfill recipients: %v", err) // retried after the next sync
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-trigger:
		}
	}
}

// Sync performs one full or incremental sync.
func (s *syncer) Sync(ctx context.Context) error {
	s.run.Lock()
	defer s.run.Unlock()

	err := s.syncOnce(ctx)
	if ctx.Err() != nil {
		s.setStatus(func(st *SyncStatus) { st.State, st.Phase = "idle", "" })
		return ctx.Err()
	}
	if err != nil {
		s.setStatus(func(st *SyncStatus) { st.State, st.Phase, st.Error = "error", "", err.Error() })
		return err
	}
	now := time.Now().UnixMilli()
	_ = s.store.setMetaUint(metaLastSync, uint64(now))
	s.setStatus(func(st *SyncStatus) {
		st.State, st.Phase, st.Error, st.Done, st.Total, st.LastSync = "idle", "", "", 0, 0, now
	})
	return nil
}

func (s *syncer) syncOnce(ctx context.Context) error {
	if err := s.syncLabels(ctx); err != nil {
		return err
	}
	hid, ok, err := s.store.getMetaUint(metaHistoryID)
	if err != nil {
		return err
	}
	if !ok {
		return s.fullSync(ctx)
	}
	err = s.incrementalSync(ctx, hid)
	if isNotFound(err) {
		// History is only kept for a limited time; start over. What exists
		// only on this computer (which account this is, scheduled sends,
		// snoozes and mutes) is kept, so a resync doesn't lose it.
		if err := s.store.ResetForResync(); err != nil {
			return err
		}
		if err := s.fullSync(ctx); err != nil {
			return err
		}
		if restored, err := s.store.RestoreFlags(); err != nil {
			log.Printf("restore local marks after resync: %v", err)
		} else if restored && s.onChange != nil {
			s.onChange()
		}
		return nil
	}
	return err
}

// fullSync downloads metadata for recent and inbox messages. It is resumable:
// already-cached messages are skipped, and the history id captured at the
// first attempt is reused so the follow-up incremental sync catches anything
// that changed meanwhile.
func (s *syncer) fullSync(ctx context.Context) error {
	s.setStatus(func(st *SyncStatus) { st.State, st.Phase, st.Done, st.Total, st.Error = "syncing", "initial", 0, 0, "" })

	startHID, ok, err := s.store.getMetaUint(metaFullSyncHistory)
	if err != nil {
		return err
	}
	if !ok {
		profile, err := s.gm.Users.GetProfile("me").Context(ctx).Do()
		if err != nil {
			return fmt.Errorf("get profile: %w", err)
		}
		startHID = profile.HistoryId
		if err := s.store.setMetaUint(metaFullSyncHistory, startHID); err != nil {
			return err
		}
	}

	inbox, err := s.listIDs(ctx, "INBOX", initialInboxLimit)
	if err != nil {
		return err
	}
	recent, err := s.listIDs(ctx, "", initialRecentLimit)
	if err != nil {
		return err
	}
	ids := dedupe(append(inbox, recent...))

	have, err := s.store.ExistingIDs(ids)
	if err != nil {
		return err
	}
	missing := ids[:0:0]
	for _, id := range ids {
		if !have[id] {
			missing = append(missing, id)
		}
	}

	if err := s.fetchAndStore(ctx, missing, "initial"); err != nil {
		return err
	}
	if err := s.store.setMetaUint(metaHistoryID, startHID); err != nil {
		return err
	}
	_ = s.store.deleteMeta(metaFullSyncHistory)

	// Catch up on anything that changed while we were downloading.
	return s.incrementalSync(ctx, startHID)
}

func (s *syncer) listIDs(ctx context.Context, label string, limit int) ([]string, error) {
	var ids []string
	pageToken := ""
	for len(ids) < limit {
		if err := s.limiter.WaitN(ctx, costMessagesList); err != nil {
			return nil, err
		}
		call := s.gm.Users.Messages.List("me").MaxResults(int64(min(500, limit-len(ids)))).Context(ctx)
		if label != "" {
			call = call.LabelIds(label).IncludeSpamTrash(label == "SPAM" || label == "TRASH")
		}
		if pageToken != "" {
			call = call.PageToken(pageToken)
		}
		resp, err := withRetry(ctx, call.Do)
		if err != nil {
			return nil, fmt.Errorf("list messages: %w", err)
		}
		for _, m := range resp.Messages {
			ids = append(ids, m.Id)
		}
		if resp.NextPageToken == "" {
			break
		}
		pageToken = resp.NextPageToken
	}
	return ids, nil
}

// incrementalSync applies changes since hid using history.list.
func (s *syncer) incrementalSync(ctx context.Context, hid uint64) error {
	var (
		records   []*gmail.History
		newHID    = hid
		pageToken string
	)
	for {
		if err := s.limiter.WaitN(ctx, costHistoryList); err != nil {
			return err
		}
		call := s.gm.Users.History.List("me").StartHistoryId(hid).
			HistoryTypes("messageAdded", "messageDeleted", "labelAdded", "labelRemoved").
			Context(ctx)
		if pageToken != "" {
			call = call.PageToken(pageToken)
		}
		resp, err := withRetry(ctx, call.Do)
		if err != nil {
			return fmt.Errorf("list history: %w", err)
		}
		records = append(records, resp.History...)
		if resp.HistoryId > newHID {
			newHID = resp.HistoryId
		}
		if resp.NextPageToken == "" {
			break
		}
		pageToken = resp.NextPageToken
	}

	if len(records) > 0 {
		s.setStatus(func(st *SyncStatus) { st.State, st.Phase = "syncing", "incremental" })
	}

	changed := false
	toFetch := map[string]bool{}
	added := map[string]bool{}
	for _, h := range records {
		for _, a := range h.MessagesAdded {
			toFetch[a.Message.Id] = true
			added[a.Message.Id] = true
		}
		for _, d := range h.MessagesDeleted {
			delete(toFetch, d.Message.Id)
			if err := s.store.DeleteMessage(d.Message.Id); err != nil {
				return err
			}
			changed = true
		}
		for _, l := range h.LabelsAdded {
			if err := s.applyLabels(l.Message.Id, l.LabelIds, nil, toFetch, &changed); err != nil {
				return err
			}
		}
		for _, l := range h.LabelsRemoved {
			if err := s.applyLabels(l.Message.Id, nil, l.LabelIds, toFetch, &changed); err != nil {
				return err
			}
		}
	}

	var arrived []string
	if len(added) > 0 {
		ids := make([]string, 0, len(added))
		for id := range added {
			ids = append(ids, id)
		}
		have, err := s.store.ExistingIDs(ids)
		if err != nil {
			return err
		}
		for _, id := range ids {
			if !have[id] {
				arrived = append(arrived, id)
			}
		}
	}
	if len(toFetch) > 0 {
		ids := make([]string, 0, len(toFetch))
		for id := range toFetch {
			ids = append(ids, id)
		}
		if err := s.fetchAndStore(ctx, ids, "incremental"); err != nil {
			return err
		}
		changed = true
	}

	if err := s.store.setMetaUint(metaHistoryID, newHID); err != nil {
		return err
	}
	if changed && s.onChange != nil {
		s.onChange()
	}
	if len(arrived) > 0 && s.onNew != nil {
		msgs, err := s.store.newInboxMail(arrived)
		if err != nil {
			return err
		}
		if len(msgs) > 0 {
			s.onNew(msgs)
		}
	}
	return nil
}

func (s *syncer) applyLabels(id string, add, remove []string, toFetch map[string]bool, changed *bool) error {
	if toFetch[id] {
		return nil // will be fetched with its final labels
	}
	found, err := s.store.ChangeLabels(id, add, remove)
	if err != nil {
		return err
	}
	if found {
		*changed = true
	} else {
		toFetch[id] = true
	}
	return nil
}

// fetchAndStore downloads metadata for ids concurrently and writes them to the store.
func (s *syncer) fetchAndStore(ctx context.Context, ids []string, phase string) error {
	if len(ids) == 0 {
		return nil
	}
	var done atomic.Int64
	total := len(ids)
	s.setStatus(func(st *SyncStatus) { st.State, st.Phase, st.Done, st.Total = "syncing", phase, 0, total })

	// Report progress (and let the UI show new mail) at most every 750ms.
	var lastReport atomic.Int64
	report := func() {
		now := time.Now().UnixMilli()
		prev := lastReport.Load()
		if now-prev < 750 || !lastReport.CompareAndSwap(prev, now) {
			return
		}
		n := int(done.Load())
		s.setStatus(func(st *SyncStatus) { st.Done = n })
		if phase == "initial" && s.onChange != nil {
			s.onChange()
		}
	}

	if err := s.download(ctx, ids, func() { done.Add(1); report() }); err != nil {
		return err
	}
	s.setStatus(func(st *SyncStatus) { st.Done = total })
	return nil
}

// download fetches metadata for ids concurrently and writes it to the store,
// calling each (if set) after every message.
func (s *syncer) download(ctx context.Context, ids []string, each func()) error {
	g, gctx := errgroup.WithContext(ctx)
	g.SetLimit(fetchConcurrency)
	for _, id := range ids {
		g.Go(func() error {
			if err := s.limiter.WaitN(gctx, costMessagesGet); err != nil {
				return err
			}
			msg, err := withRetry(gctx, s.gm.Users.Messages.Get("me", id).
				Format("metadata").MetadataHeaders("From", "Subject", "To", "Cc").Context(gctx).Do)
			switch {
			case isNotFound(err):
				// Deleted since it was listed.
				if err := s.store.DeleteMessage(id); err != nil {
					return err
				}
			case err != nil:
				return fmt.Errorf("get message %s: %w", id, err)
			default:
				if err := s.store.UpsertMessage(storedMessage{MessageSummary: summarize(msg), Labels: msg.LabelIds, Recipients: sentRecipients(msg)}); err != nil {
					return err
				}
			}
			if each != nil {
				each()
			}
			return nil
		})
	}
	return g.Wait()
}

// withRetry retries rate-limit and server errors with exponential backoff
// (jittered, so parallel fetches don't retry in lockstep), honouring a
// Retry-After header when Gmail sends one.
func withRetry[T any](ctx context.Context, do func(...googleapi.CallOption) (T, error)) (T, error) {
	return retryN(ctx, retryAttempts, do)
}

// withQuickRetry is withRetry for calls the UI waits on. If Gmail's quota
// still says no, the error says so in plain words.
func withQuickRetry[T any](ctx context.Context, do func(...googleapi.CallOption) (T, error)) (T, error) {
	v, err := retryN(ctx, quickRetryAttempts, do)
	if isRateLimited(err) {
		err = &busyError{err}
	}
	return v, err
}

// busyError replaces Gmail's long quota message, keeping it for errors.As.
type busyError struct{ err error }

func (e *busyError) Error() string {
	return "Gmail's per-minute request limit was reached. Try again in a minute."
}
func (e *busyError) Unwrap() error { return e.err }

func retryN[T any](ctx context.Context, attempts int, do func(...googleapi.CallOption) (T, error)) (T, error) {
	delay := retryBase
	for attempt := 1; ; attempt++ {
		v, err := do()
		if err == nil || attempt >= attempts || !isRetryable(err) {
			return v, err
		}
		wait := retryAfter(err)
		if wait <= 0 {
			// 75–125% of the current delay.
			wait = delay*3/4 + time.Duration(rand.Int64N(int64(delay)/2+1))
		}
		select {
		case <-ctx.Done():
			return v, ctx.Err()
		case <-time.After(wait):
		}
		delay = min(delay*2, retryMax)
	}
}

// retryAfter returns the server's requested wait, capped at retryMax, or 0.
func retryAfter(err error) time.Duration {
	var gerr *googleapi.Error
	if !errors.As(err, &gerr) || gerr.Header == nil {
		return 0
	}
	secs, convErr := strconv.Atoi(strings.TrimSpace(gerr.Header.Get("Retry-After")))
	if convErr != nil || secs <= 0 {
		return 0
	}
	return min(time.Duration(secs)*time.Second, retryMax)
}

func isRetryable(err error) bool {
	var gerr *googleapi.Error
	if !errors.As(err, &gerr) {
		return false
	}
	return gerr.Code >= 500 || isRateLimited(err)
}

// isRateLimited reports whether err is Gmail turning a request away for
// quota.
func isRateLimited(err error) bool {
	var gerr *googleapi.Error
	if !errors.As(err, &gerr) {
		return false
	}
	if gerr.Code == http.StatusTooManyRequests {
		return true
	}
	if gerr.Code == http.StatusForbidden {
		for _, e := range gerr.Errors {
			if e.Reason == "rateLimitExceeded" || e.Reason == "userRateLimitExceeded" {
				return true
			}
		}
	}
	return false
}

func isNotFound(err error) bool {
	var gerr *googleapi.Error
	return errors.As(err, &gerr) && gerr.Code == http.StatusNotFound
}

func dedupe(ids []string) []string {
	seen := make(map[string]bool, len(ids))
	out := ids[:0:0]
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

// syncLabels refreshes the label list (1 quota unit) and notifies on change.
func (s *syncer) syncLabels(ctx context.Context) error {
	if err := s.limiter.WaitN(ctx, costLabelsList); err != nil {
		return err
	}
	resp, err := withRetry(ctx, s.gm.Users.Labels.List("me").Context(ctx).Do)
	if err != nil {
		return fmt.Errorf("list labels: %w", err)
	}
	labels := make([]Label, 0, len(resp.Labels))
	for _, l := range resp.Labels {
		lbl := Label{ID: l.Id, Name: l.Name, Type: l.Type}
		if l.Color != nil {
			lbl.Background, lbl.TextColor = l.Color.BackgroundColor, l.Color.TextColor
		}
		labels = append(labels, lbl)
	}
	changed, err := s.store.ReplaceLabels(labels)
	if err != nil {
		return err
	}
	if changed && s.onChange != nil {
		s.onChange()
	}
	return nil
}

// backfillLimit is how many messages are downloaded the first time a view
// other than the inbox is opened.
const backfillLimit = 500

// Backfill makes sure a view (label id or ViewAllMail) has its most recent
// messages cached. It runs once per view per cache; incremental sync keeps
// it current afterwards.
func (s *syncer) Backfill(ctx context.Context, view string) error {
	s.run.Lock()
	defer s.run.Unlock()

	key := "backfill:" + view
	if _, done, err := s.store.getMeta(key); err != nil || done {
		return err
	}
	if _, synced, err := s.store.getMetaUint(metaHistoryID); err != nil || !synced {
		return err // the first full sync will run; backfill afterwards
	}
	label := view
	if view == ViewAllMail {
		label = ""
	}
	ids, err := s.listIDs(ctx, label, backfillLimit)
	if err != nil {
		return err
	}
	have, err := s.store.ExistingIDs(ids)
	if err != nil {
		return err
	}
	var missing []string
	for _, id := range ids {
		if !have[id] {
			missing = append(missing, id)
		}
	}
	err = s.fetchAndStore(ctx, missing, "backfill")
	s.setStatus(func(st *SyncStatus) { st.State, st.Phase, st.Done, st.Total = "idle", "", 0, 0 })
	if err != nil {
		return err
	}
	if len(missing) > 0 && s.onChange != nil {
		s.onChange()
	}
	return s.store.setMeta(key, "1")
}

// Refresh re-downloads metadata for specific messages (e.g. after untrash,
// where Gmail decides which labels come back).
func (s *syncer) Refresh(ctx context.Context, ids []string) error {
	if err := s.fetchAndStore(ctx, ids, "refresh"); err != nil {
		return err
	}
	s.setStatus(func(st *SyncStatus) { st.State, st.Phase, st.Done, st.Total = "idle", "", 0, 0 })
	if s.onChange != nil {
		s.onChange()
	}
	return nil
}
