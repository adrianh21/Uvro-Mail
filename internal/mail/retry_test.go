package mail

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"google.golang.org/api/googleapi"
)

func quotaErr(header http.Header) error {
	// The shape of Gmail's "Quota exceeded … Units per minute per user" error.
	return &googleapi.Error{
		Code:    http.StatusForbidden,
		Message: "Quota exceeded for quota metric 'Total Query Cost'",
		Errors:  []googleapi.ErrorItem{{Reason: "rateLimitExceeded"}},
		Header:  header,
	}
}

func fastRetries(t *testing.T) {
	t.Helper()
	base, maxWait, attempts := retryBase, retryMax, retryAttempts
	retryBase, retryMax, retryAttempts = time.Millisecond, 4*time.Millisecond, 7
	t.Cleanup(func() { retryBase, retryMax, retryAttempts = base, maxWait, attempts })
}

func TestWithRetryOutlastsQuotaErrors(t *testing.T) {
	fastRetries(t)
	calls := 0
	v, err := withRetry(context.Background(), func(...googleapi.CallOption) (string, error) {
		calls++
		if calls < 6 {
			return "", quotaErr(nil)
		}
		return "ok", nil
	})
	if err != nil || v != "ok" || calls != 6 {
		t.Fatalf("v=%q err=%v calls=%d", v, err, calls)
	}

	calls = 0
	_, err = withRetry(context.Background(), func(...googleapi.CallOption) (string, error) {
		calls++
		return "", quotaErr(nil)
	})
	if err == nil || calls != retryAttempts {
		t.Fatalf("gave up after %d calls (err %v), want %d", calls, err, retryAttempts)
	}
}

func TestWithRetryDoesNotRetryPermanentErrors(t *testing.T) {
	fastRetries(t)
	calls := 0
	_, err := withRetry(context.Background(), func(...googleapi.CallOption) (int, error) {
		calls++
		return 0, &googleapi.Error{Code: 403, Errors: []googleapi.ErrorItem{{Reason: "insufficientPermissions"}}}
	})
	if err == nil || calls != 1 {
		t.Fatalf("calls = %d, err = %v", calls, err)
	}
	calls = 0
	_, _ = withRetry(context.Background(), func(...googleapi.CallOption) (int, error) {
		calls++
		return 0, errors.New("not a Google API error")
	})
	if calls != 1 {
		t.Fatalf("plain error retried %d times", calls)
	}
}

func TestRetryAfterHeader(t *testing.T) {
	fastRetries(t)
	retryMax = 30 * time.Second
	if got := retryAfter(quotaErr(http.Header{"Retry-After": {"7"}})); got != 7*time.Second {
		t.Errorf("Retry-After 7 = %v", got)
	}
	if got := retryAfter(quotaErr(http.Header{"Retry-After": {"600"}})); got != 30*time.Second {
		t.Errorf("Retry-After 600 not capped: %v", got)
	}
	for _, h := range []http.Header{nil, {"Retry-After": {"soon"}}, {"Retry-After": {"0"}}} {
		if got := retryAfter(quotaErr(h)); got != 0 {
			t.Errorf("Retry-After %v = %v, want 0", h, got)
		}
	}
}

func TestWithRetryStopsWhenCancelled(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	calls := 0
	_, err := withRetry(ctx, func(...googleapi.CallOption) (int, error) {
		calls++
		return 0, quotaErr(nil)
	})
	if !errors.Is(err, context.Canceled) || calls != 1 {
		t.Fatalf("calls = %d, err = %v", calls, err)
	}
}

func TestSyncStaysUnderGmailMinuteQuota(t *testing.T) {
	// Worst case in any minute: a full burst plus a minute of steady refill.
	if worst := quotaUnitsPerSecond*60 + quotaBurst; worst > 6000*85/100 {
		t.Fatalf("sync can spend %d units/minute; Gmail allows 6000 per user", worst)
	}
	if quotaBurst < costMessagesGet {
		t.Fatal("burst smaller than one message fetch would block forever")
	}
}

func TestQuickRetryGivesUpSoonWithPlainMessage(t *testing.T) {
	fastRetries(t)
	calls := 0
	_, err := withQuickRetry(context.Background(), func(...googleapi.CallOption) (int, error) {
		calls++
		return 0, quotaErr(nil)
	})
	if calls != quickRetryAttempts {
		t.Fatalf("calls = %d, want %d", calls, quickRetryAttempts)
	}
	var gerr *googleapi.Error
	if !errors.As(err, &gerr) || strings.Contains(err.Error(), "Quota exceeded") {
		t.Fatalf("err = %v", err)
	}

	calls = 0
	v, err := withQuickRetry(context.Background(), func(...googleapi.CallOption) (string, error) {
		calls++
		if calls < 2 {
			return "", quotaErr(nil)
		}
		return "ok", nil
	})
	if err != nil || v != "ok" {
		t.Fatalf("v=%q err=%v", v, err)
	}

	permanent := &googleapi.Error{Code: 404}
	if _, err := withQuickRetry(context.Background(), func(...googleapi.CallOption) (int, error) {
		return 0, permanent
	}); err != permanent {
		t.Fatalf("permanent error changed: %v", err)
	}
}

func TestBackgroundLeavesHalfTheQuota(t *testing.T) {
	// Sync and attachment lookups together, worst case in any minute.
	worst := (quotaUnitsPerSecond)*60 + quotaBurst
	if worst > 6000*60/100 {
		t.Fatalf("background can spend %d units/minute; the UI needs room", worst)
	}
	if attachUnitsPerSecond >= quotaUnitsPerSecond/2 {
		t.Fatal("attachment lookups would crowd out sync")
	}
}
