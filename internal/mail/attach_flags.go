package mail

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"time"

	"golang.org/x/sync/errgroup"
)

// Mail cached by older versions has no attachment flag yet. Once the first
// sync is done, flagAttachments works them out: from downloaded bodies where
// there are any, else from Gmail (only the newest messages, to go easy on the
// quota). Synced mail is flagged as it arrives.

const (
	maxAttachLookups = 1000
	attachFlagWait   = time.Minute // let the sync settle first
)

func (s *syncer) flagAttachments(ctx context.Context) {
	select {
	case <-ctx.Done():
		return
	case <-time.After(attachFlagWait):
	}
	if _, synced, err := s.store.getMetaUint(metaHistoryID); err != nil || !synced {
		return // next start
	}
	if err := s.store.flagFromBodies(); err != nil {
		log.Printf("attachment flags from bodies: %v", err)
		return
	}
	ids, err := s.store.unflagged(maxAttachLookups)
	if err != nil || len(ids) == 0 {
		return
	}
	g, gctx := errgroup.WithContext(ctx)
	g.SetLimit(fetchConcurrency)
	for _, id := range ids {
		g.Go(func() error {
			if err := s.limiter.WaitN(gctx, costMessagesGet); err != nil {
				return err
			}
			msg, err := withRetry(gctx, s.gm.Users.Messages.Get("me", id).
				Format("metadata").Fields("payload/mimeType").Context(gctx).Do)
			switch {
			case isNotFound(err):
				return nil // the next sync removes it
			case err != nil:
				return fmt.Errorf("get message %s: %w", id, err)
			}
			return s.store.PutAIResult(kindAttach, id, flag(summarize(msg).Attachments))
		})
	}
	if err := g.Wait(); err != nil && ctx.Err() == nil {
		log.Printf("attachment flags: %v", err)
		return
	}
	if s.onChange != nil {
		s.onChange()
	}
}

// flagFromBodies flags messages whose body is downloaded but not flagged.
func (s *Store) flagFromBodies() error {
	rows, err := s.db.Query(`SELECT b.id, b.detail_json FROM message_bodies b
		WHERE NOT EXISTS (SELECT 1 FROM ai_results a WHERE a.message_id = b.id AND a.kind = ?)`, kindAttach)
	if err != nil {
		return err
	}
	found := map[string]bool{}
	for rows.Next() {
		var id, js string
		if err := rows.Scan(&id, &js); err != nil {
			rows.Close()
			return err
		}
		var d struct {
			Attachments []Attachment `json:"attachments"`
		}
		if json.Unmarshal([]byte(js), &d) == nil {
			found[id] = len(d.Attachments) > 0
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for id, has := range found {
		if err := s.PutAIResult(kindAttach, id, flag(has)); err != nil {
			return err
		}
	}
	return nil
}

// unflagged returns up to limit of the newest messages without a flag,
// leaving out spam and trash.
func (s *Store) unflagged(limit int) ([]string, error) {
	rows, err := s.db.Query(`SELECT m.id FROM messages m
		WHERE NOT EXISTS (SELECT 1 FROM ai_results a WHERE a.message_id = m.id AND a.kind = ?)
		AND `+notSpamOrTrash+`
		ORDER BY m.date DESC, m.id DESC LIMIT ?`, kindAttach, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}
