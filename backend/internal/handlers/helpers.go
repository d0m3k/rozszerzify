package handlers

import (
	"database/sql"
	"encoding/json"
	"log"
	"net/http"
	"strings"

	"rozszerzify/internal/middleware"
)

func writeJSON(w http.ResponseWriter, status int, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, no-cache")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Printf("[JSON] encode error: %v", err)
	}
}

// writeErr writes a small JSON error body, keeping the {"error":...} contract.
func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// isPGUniqueViolation checks for PostgreSQL unique violation (code 23505).
func isPGUniqueViolation(err error) bool {
	return strings.Contains(err.Error(), "23505")
}

// contextUserID extracts the authenticated user id injected by middleware.
func contextUserID(r *http.Request) int {
	uid, _ := r.Context().Value(middleware.ContextUserID).(int)
	return uid
}

// idempotencyKey returns the retry key a client attached to a mutation.
//
// The PWA records taps offline and replays them later; a request that timed
// out on the phone may still have committed on the server. The key lets the
// second arrival be recognised as a retry instead of a second try. Empty or
// absurd values mean "no key" — the request then behaves exactly as before.
func idempotencyKey(r *http.Request) string {
	key := r.Header.Get("X-Idempotency-Key")
	if key == "" {
		key = r.Header.Get("Idempotency-Key")
	}
	key = strings.TrimSpace(key)
	if len(key) == 0 || len(key) > 100 {
		return ""
	}
	return key
}

// claimIdempotency stores the key inside tx and reports whether this is the
// first time it is seen. It must run in the same transaction as the mutation:
// a failed insert rolls the key back with it, so the client can retry.
//
// Old keys are deleted opportunistically — they only need to outlive the
// window in which a phone might still retry.
func claimIdempotency(tx *sql.Tx, userID int, key string) (bool, error) {
	if key == "" {
		return true, nil
	}
	if _, err := tx.Exec(
		`DELETE FROM rz_idempotency WHERE user_id = $1 AND created_at < NOW() - INTERVAL '14 days'`,
		userID,
	); err != nil {
		return false, err
	}
	res, err := tx.Exec(
		`INSERT INTO rz_idempotency (user_id, key) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
		userID, key,
	)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}
