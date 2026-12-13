package handlers

import (
	"database/sql"
	"encoding/json"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"rozszerzify/internal/config"

	"github.com/go-chi/chi/v5"
	"github.com/lib/pq"
)

// Valid rating levels (how the kid reacted to one try):
// 1 = nie smakuje, 2 = zjada, ale niechętnie, 3 = smakuje, 4 = bardzo smakuje
const (
	RatingMin     = 1
	RatingMax     = 4
	ratingDefault = 3
)

// Bounds for a client-supplied try timestamp (see tryRequest.TriedAt).
const triedAtFutureSkew = 5 * time.Minute

var minTriedAt = time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)

type FoodHandler struct {
	DB  *sql.DB
	Cfg *config.Config
}

type Food struct {
	ID          int        `json:"id"`
	Name        string     `json:"name"`
	Emoji       string     `json:"emoji"`
	Category    string     `json:"category"`
	Categories  []string   `json:"categories"`
	Tries       int        `json:"tries"`
	Target      int        `json:"target"`
	Notes       string     `json:"notes"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	LastTriedAt *time.Time `json:"last_tried_at"`

	// Rating aggregates from the try log
	RatingAvg   float64 `json:"rating_avg"`
	RatingCount int     `json:"rating_count"`
	RatingSum   int     `json:"rating_sum"`

	// Note of the most recent try (per-serving note, more important than the
	// food-level note for quick glances)
	LastNote string `json:"last_note"`

	// Rating of the most recent try (0 when the food was never tried), plus a
	// small trace of the last few ratings for the "minki" row.
	LastRating    int   `json:"last_rating"`
	RecentRatings []int `json:"recent_ratings"`

	// Meals this food is an ingredient of (used to show the composition on
	// both the meal and the food screen) and the meal behind the latest try
	// (empty when the food was last offered on its own).
	MealNames    []string `json:"meal_names"`
	LastMealName string   `json:"last_meal_name"`
}

type LogEntry struct {
	ID      int       `json:"id"`
	Note    string    `json:"note"`
	Rating  int       `json:"rating"`
	TriedAt time.Time `json:"tried_at"`

	// Set when this try was recorded as part of eating a meal.
	MealLogID *int   `json:"meal_log_id"`
	MealName  string `json:"meal_name"`

	// True when the product was served *with* that meal (masło orzechowe do
	// kaszki) instead of being one of its ingredients. It still counts as a
	// try and belongs to the same serving — it just isn't in the recipe.
	IsExtra bool `json:"is_extra"`

	// Set when this meal event was itself a component of a bigger serving
	// ("rosół" eaten as part of "zupka").
	ParentLogID *int   `json:"parent_log_id,omitempty"`
	ParentMeal  string `json:"parent_meal,omitempty"`
}

// RecentLogEntry is one try in the account-wide feed: the food is denormalised
// so the "Ostatnie próby" page can render without a second lookup.
type RecentLogEntry struct {
	LogEntry
	FoodID     int      `json:"food_id"`
	FoodName   string   `json:"food_name"`
	FoodEmoji  string   `json:"food_emoji"`
	Category   string   `json:"category"`
	Categories []string `json:"categories"`
}

type rankingEntry struct {
	FoodID      int     `json:"food_id"`
	Name        string  `json:"name"`
	Emoji       string  `json:"emoji"`
	Category    string  `json:"category"`
	Tries       int     `json:"tries"`
	RatingCount int     `json:"rating_count"`
	RatingAvg   float64 `json:"rating_avg"`
	RatingSum   int     `json:"rating_sum"`
}

// fetchFood loads one food (with rating aggregates) for the given user.
func (h *FoodHandler) fetchFood(conn *sql.DB, id, userID int) (*Food, error) {
	f := &Food{}
	var recent pq.Int64Array
	var categories pq.StringArray
	err := conn.QueryRow(
		`SELECT f.id, f.name, f.emoji, f.category, f.tries, f.target, f.notes, f.created_at, f.updated_at, f.last_tried_at,
		        COALESCE((SELECT COUNT(*)::int FROM rz_food_log l WHERE l.food_id = f.id), 0),
		        COALESCE((SELECT ROUND(AVG(rating)::numeric, 2)::float8 FROM rz_food_log l WHERE l.food_id = f.id), 0),
		        COALESCE((SELECT SUM(rating)::int FROM rz_food_log l WHERE l.food_id = f.id), 0),
		        COALESCE((SELECT l.note FROM rz_food_log l WHERE l.food_id = f.id ORDER BY l.tried_at DESC, l.id DESC LIMIT 1), ''),
		        COALESCE((SELECT l.rating FROM rz_food_log l WHERE l.food_id = f.id ORDER BY l.tried_at DESC, l.id DESC LIMIT 1), 0),
		        COALESCE((SELECT ARRAY(SELECT l.rating FROM rz_food_log l WHERE l.food_id = f.id ORDER BY l.tried_at DESC, l.id DESC LIMIT 5)), ARRAY[]::int[]),
		        COALESCE((SELECT ARRAY(
		            SELECT c.name FROM rz_food_categories fc
		            JOIN rz_categories c ON c.id = fc.category_id
		            WHERE fc.food_id = f.id
		            ORDER BY (c.name <> f.category), c.sort_order, c.name
		        )), ARRAY[]::text[]),
		        COALESCE((SELECT l.meal_name FROM rz_food_log l WHERE l.food_id = f.id ORDER BY l.tried_at DESC, l.id DESC LIMIT 1), '')
		 FROM rz_foods f
		 WHERE f.id = $1 AND f.user_id = $2`,
		id, userID,
	).Scan(&f.ID, &f.Name, &f.Emoji, &f.Category, &f.Tries, &f.Target, &f.Notes, &f.CreatedAt, &f.UpdatedAt, &f.LastTriedAt,
		&f.RatingCount, &f.RatingAvg, &f.RatingSum, &f.LastNote, &f.LastRating, &recent, &categories, &f.LastMealName)
	if err != nil {
		log.Printf("[FOODS] fetch id=%d: %v", id, err)
		return nil, err
	}
	f.RecentRatings = intSlice(recent)
	f.Categories = categorySlice(categories)
	f.MealNames = []string{}
	names, err := mealNamesByFood(conn, userID, id)
	if err != nil {
		return nil, err
	}
	if list := names[f.ID]; len(list) > 0 {
		f.MealNames = list
	}
	return f, nil
}

// mealNamesByFood maps each food to the meals it belongs to, including meals
// that contain it through a component meal ("marchewka" → "zupka", via
// "rosół"). foodID = 0 means every food of the account.
func mealNamesByFood(conn *sql.DB, uid, foodID int) (map[int][]string, error) {
	rows, err := conn.Query(
		`WITH RECURSIVE up(food_id, id, depth) AS (
		     SELECT mi.food_id, mi.meal_id, 0
		     FROM rz_meal_items mi JOIN rz_foods f ON f.id = mi.food_id
		     WHERE f.user_id = $1 AND ($2 = 0 OR mi.food_id = $2)
		     UNION
		     SELECT up.food_id, s.meal_id, up.depth + 1
		     FROM rz_meal_submeals s JOIN up ON s.sub_meal_id = up.id
		     WHERE up.depth < $3
		 )
		 SELECT up.food_id, m.name
		 FROM up JOIN rz_meals m ON m.id = up.id
		 WHERE m.user_id = $1
		 GROUP BY up.food_id, m.name
		 ORDER BY up.food_id, m.name`,
		uid, foodID, mealWalkDepth,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := map[int][]string{}
	for rows.Next() {
		var fid int
		var name string
		if err := rows.Scan(&fid, &name); err != nil {
			return nil, err
		}
		out[fid] = append(out[fid], name)
	}
	return out, rows.Err()
}

// List returns all foods for the authenticated user.
func (h *FoodHandler) List(w http.ResponseWriter, r *http.Request) {
	uid := contextUserID(r)

	rows, err := h.DB.Query(
		`SELECT f.id, f.name, f.emoji, f.category, f.tries, f.target, f.notes, f.created_at, f.updated_at, f.last_tried_at,
		        COALESCE((SELECT COUNT(*)::int FROM rz_food_log l WHERE l.food_id = f.id), 0),
		        COALESCE((SELECT ROUND(AVG(rating)::numeric, 2)::float8 FROM rz_food_log l WHERE l.food_id = f.id), 0),
		        COALESCE((SELECT SUM(rating)::int FROM rz_food_log l WHERE l.food_id = f.id), 0),
		        COALESCE((SELECT l.note FROM rz_food_log l WHERE l.food_id = f.id ORDER BY l.tried_at DESC, l.id DESC LIMIT 1), ''),
		        COALESCE((SELECT l.rating FROM rz_food_log l WHERE l.food_id = f.id ORDER BY l.tried_at DESC, l.id DESC LIMIT 1), 0),
		        COALESCE((SELECT ARRAY(SELECT l.rating FROM rz_food_log l WHERE l.food_id = f.id ORDER BY l.tried_at DESC, l.id DESC LIMIT 5)), ARRAY[]::int[]),
		        COALESCE((SELECT ARRAY(
		            SELECT c.name FROM rz_food_categories fc
		            JOIN rz_categories c ON c.id = fc.category_id
		            WHERE fc.food_id = f.id
		            ORDER BY (c.name <> f.category), c.sort_order, c.name
		        )), ARRAY[]::text[]),
		        COALESCE((SELECT l.meal_name FROM rz_food_log l WHERE l.food_id = f.id ORDER BY l.tried_at DESC, l.id DESC LIMIT 1), '')
		 FROM rz_foods f
		 WHERE f.user_id = $1
		 ORDER BY f.id`,
		uid,
	)
	if err != nil {
		log.Printf("[FOODS] list: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer rows.Close()

	foods := []Food{}
	for rows.Next() {
		var f Food
		var recent pq.Int64Array
		var categories pq.StringArray
		if err := rows.Scan(&f.ID, &f.Name, &f.Emoji, &f.Category, &f.Tries, &f.Target, &f.Notes, &f.CreatedAt, &f.UpdatedAt, &f.LastTriedAt,
			&f.RatingCount, &f.RatingAvg, &f.RatingSum, &f.LastNote, &f.LastRating, &recent, &categories, &f.LastMealName); err != nil {
			log.Printf("[FOODS] scan: %v", err)
			continue
		}
		f.RecentRatings = intSlice(recent)
		f.Categories = categorySlice(categories)
		f.MealNames = []string{}
		foods = append(foods, f)
	}

	// One extra query for "which meals contain this food" (directly or via a
	// component meal) instead of a correlated subquery per row.
	if names, err := mealNamesByFood(h.DB, uid, 0); err == nil {
		for i := range foods {
			if list := names[foods[i].ID]; len(list) > 0 {
				foods[i].MealNames = list
			}
		}
	} else {
		log.Printf("[FOODS] meal names: %v", err)
	}

	writeJSON(w, http.StatusOK, foods)
}

// Get returns a single food.
func (h *FoodHandler) Get(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.Atoi(chi.URLParam(r, "id"))
	if err != nil || id < 1 {
		writeErr(w, http.StatusBadRequest, "invalid food id")
		return
	}
	f, err := h.fetchFood(h.DB, id, contextUserID(r))
	if err == sql.ErrNoRows {
		writeErr(w, http.StatusNotFound, "food not found")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, f)
}

type createFoodRequest struct {
	Name       string   `json:"name"`
	Emoji      string   `json:"emoji"`
	Category   string   `json:"category"`   // legacy single category
	Categories []string `json:"categories"` // full set; first one is primary
	Notes      string   `json:"notes"`
	Target     int      `json:"target"`
}

// Create adds a new food to the list.
func (h *FoodHandler) Create(w http.ResponseWriter, r *http.Request) {
	var req createFoodRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}

	name := strings.ToLower(strings.TrimSpace(req.Name))
	if name == "" {
		writeErr(w, http.StatusBadRequest, "name is required")
		return
	}
	if len([]rune(name)) > 120 {
		writeErr(w, http.StatusBadRequest, "name too long")
		return
	}
	categories := []string{normalizeCategory(req.Category)}
	if len(req.Categories) > 0 {
		categories = normalizeCategoryList(req.Categories)
	}
	emoji := normalizeEmoji(&req.Emoji)
	notes := strings.TrimSpace(req.Notes)
	if len([]rune(notes)) > 500 {
		writeErr(w, http.StatusBadRequest, "notes too long")
		return
	}
	target := req.Target
	if target < 1 {
		target = 15
	}
	if target > 100 {
		target = 100
	}

	uid := contextUserID(r)
	tx, err := h.DB.Begin()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer tx.Rollback()

	var id int
	err = tx.QueryRow(
		`INSERT INTO rz_foods (user_id, name, emoji, category, notes, target) VALUES ($1, $2, $3, $4, $5, $6)
		 ON CONFLICT (user_id, name) DO NOTHING RETURNING id`,
		uid, name, emoji, categories[0], notes, target,
	).Scan(&id)
	if err == sql.ErrNoRows {
		writeErr(w, http.StatusConflict, "already on the list")
		return
	}
	if err != nil {
		log.Printf("[FOODS] create: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	if ok, err := setFoodCategories(tx, uid, id, categories); err != nil {
		log.Printf("[FOODS] create categories: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	} else if !ok {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	if err := tx.Commit(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	f, err := h.fetchFood(h.DB, id, uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusCreated, f)
}

type tryRequest struct {
	Note    string `json:"note"`
	Rating  *int   `json:"rating"`   // 1..4; absent → 3 (smakuje)
	TriedAt string `json:"tried_at"` // RFC3339; empty/absent → now
}

// Try records one offering of the food: increments the counter,
// stamps last_tried_at and appends a log entry.
func (h *FoodHandler) Try(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.Atoi(chi.URLParam(r, "id"))
	if err != nil || id < 1 {
		writeErr(w, http.StatusBadRequest, "invalid food id")
		return
	}
	uid := contextUserID(r)

	var req tryRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}
	rating := ratingDefault
	if req.Rating != nil {
		rating = *req.Rating
	}
	if rating < RatingMin || rating > RatingMax {
		writeErr(w, http.StatusBadRequest, "rating must be between 1 and 4")
		return
	}
	note := strings.TrimSpace(req.Note)
	if len([]rune(note)) > 300 {
		writeErr(w, http.StatusBadRequest, "note too long")
		return
	}

	// Optional "when was it eaten" — the parent often records a meal hours or
	// days later. Empty means "just now". Guard against typos in the past and
	// against entries in the future.
	var triedAt *time.Time
	if strings.TrimSpace(req.TriedAt) != "" {
		ts, err := time.Parse(time.RFC3339, strings.TrimSpace(req.TriedAt))
		if err != nil {
			writeErr(w, http.StatusBadRequest, "tried_at must be an RFC3339 timestamp")
			return
		}
		if ts.After(time.Now().Add(triedAtFutureSkew)) {
			writeErr(w, http.StatusBadRequest, "tried_at cannot be in the future")
			return
		}
		if ts.Before(minTriedAt) {
			writeErr(w, http.StatusBadRequest, "tried_at is too far in the past")
			return
		}
		triedAt = &ts
	}

	tx, err := h.DB.Begin()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer tx.Rollback()

	var exists int
	if err := tx.QueryRow(
		`SELECT 1 FROM rz_foods WHERE id = $1 AND user_id = $2`,
		id, uid,
	).Scan(&exists); err == sql.ErrNoRows {
		writeErr(w, http.StatusNotFound, "food not found")
		return
	} else if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	// A retry of a request that already committed (offline queue) must not
	// record the try twice: answer with the current state instead.
	if key := idempotencyKey(r); key != "" {
		fresh, err := claimIdempotency(tx, uid, key)
		if err != nil {
			log.Printf("[FOODS] try claim idempotency: %v", err)
			writeErr(w, http.StatusInternalServerError, "internal error")
			return
		}
		if !fresh {
			_ = tx.Rollback()
			f, err := h.fetchFood(h.DB, id, uid)
			if err != nil {
				writeErr(w, http.StatusInternalServerError, "internal error")
				return
			}
			writeJSON(w, http.StatusOK, f)
			return
		}
	}

	if _, err := tx.Exec(
		`INSERT INTO rz_food_log (food_id, user_id, note, rating, tried_at)
		 VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, NOW()))`,
		id, uid, note, rating, triedAt,
	); err != nil {
		log.Printf("[FOODS] try insert log: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	// last_tried_at tracks the newest meal, so a backdated entry never moves
	// it backwards (GREATEST ignores NULLs → also covers the first-ever try).
	if _, err := tx.Exec(
		`UPDATE rz_foods
		 SET tries = tries + 1,
		     last_tried_at = GREATEST(last_tried_at, COALESCE($3::timestamptz, NOW())),
		     updated_at = NOW()
		 WHERE id = $1 AND user_id = $2`,
		id, uid, triedAt,
	); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	if err := tx.Commit(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	f, err := h.fetchFood(h.DB, id, uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	// Deliberately no Pushover alert here: parents record several tries a day
	// and the app shows the same milestones (first try, target, green last try)
	// inline. Only account and diet-start events notify.
	writeJSON(w, http.StatusOK, f)
}

// Untry rolls back the most recent try (mistake / double tap).
func (h *FoodHandler) Untry(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.Atoi(chi.URLParam(r, "id"))
	if err != nil || id < 1 {
		writeErr(w, http.StatusBadRequest, "invalid food id")
		return
	}
	uid := contextUserID(r)

	tx, err := h.DB.Begin()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer tx.Rollback()

	var tries int
	if err := tx.QueryRow(`SELECT tries FROM rz_foods WHERE id = $1 AND user_id = $2`, id, uid).Scan(&tries); err == sql.ErrNoRows {
		writeErr(w, http.StatusNotFound, "food not found")
		return
	} else if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	if tries > 0 {
		// Undo works on the last *recorded* entry (highest id) — that is the one
		// the parent just tapped +1 for, even if its tried_at is backdated.
		if _, err := tx.Exec(
			`DELETE FROM rz_food_log WHERE id = (SELECT id FROM rz_food_log WHERE food_id = $1 ORDER BY id DESC LIMIT 1)`,
			id,
		); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal error")
			return
		}
		if _, err := tx.Exec(
			`UPDATE rz_foods
			 SET tries = tries - 1,
			     last_tried_at = (SELECT MAX(tried_at) FROM rz_food_log WHERE food_id = $1),
			     updated_at = NOW()
			 WHERE id = $1 AND user_id = $2`,
			id, uid,
		); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal error")
			return
		}
	}

	if err := tx.Commit(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	f, err := h.fetchFood(h.DB, id, uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, f)
}

type updateFoodRequest struct {
	Name       *string   `json:"name"`
	Emoji      *string   `json:"emoji"`
	Category   *string   `json:"category"`   // legacy single category
	Categories *[]string `json:"categories"` // full set; first one is primary
	Notes      *string   `json:"notes"`
	Target     *int      `json:"target"`
}

// Update edits editable fields of a food.
func (h *FoodHandler) Update(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.Atoi(chi.URLParam(r, "id"))
	if err != nil || id < 1 {
		writeErr(w, http.StatusBadRequest, "invalid food id")
		return
	}
	uid := contextUserID(r)

	var req updateFoodRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}

	// Category handling: "categories" is the full set (primary first), the
	// legacy "category" is a one-element set.
	var catNames []string
	if req.Categories != nil {
		catNames = normalizeCategoryList(*req.Categories)
	} else if req.Category != nil {
		catNames = normalizeCategoryList([]string{*req.Category})
	}

	sets := []string{}
	args := []interface{}{}
	arg := func(v interface{}) string {
		args = append(args, v)
		return "$" + strconv.Itoa(len(args))
	}

	if req.Name != nil {
		name := strings.ToLower(strings.TrimSpace(*req.Name))
		if name == "" {
			writeErr(w, http.StatusBadRequest, "name cannot be empty")
			return
		}
		sets = append(sets, "name = "+arg(name))
	}
	if req.Emoji != nil {
		sets = append(sets, "emoji = "+arg(normalizeEmoji(req.Emoji)))
	}
	if req.Notes != nil {
		notes := strings.TrimSpace(*req.Notes)
		if len([]rune(notes)) > 500 {
			writeErr(w, http.StatusBadRequest, "notes too long")
			return
		}
		sets = append(sets, "notes = "+arg(notes))
	}
	if req.Target != nil {
		target := *req.Target
		if target < 1 {
			target = 1
		}
		if target > 100 {
			target = 100
		}
		sets = append(sets, "target = "+arg(target))
	}

	if len(sets) == 0 && catNames == nil {
		writeErr(w, http.StatusBadRequest, "nothing to update")
		return
	}
	// The category column and its stamp are written by setFoodCategories, so
	// only stamp here when this request does not touch categories: PostgreSQL
	// rejects a repeated assignment to the same column.
	if catNames == nil && len(sets) > 0 {
		sets = append(sets, "updated_at = NOW()")
	}

	tx, err := h.DB.Begin()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer tx.Rollback()

	if len(sets) > 0 {
		args = append(args, id, uid)
		res, err := tx.Exec(
			"UPDATE rz_foods SET "+strings.Join(sets, ", ")+
				" WHERE id = $"+strconv.Itoa(len(args)-1)+" AND user_id = $"+strconv.Itoa(len(args)),
			args...,
		)
		if err != nil {
			if isPGUniqueViolation(err) {
				writeErr(w, http.StatusConflict, "already on the list")
				return
			}
			log.Printf("[FOODS] update: %v", err)
			writeErr(w, http.StatusInternalServerError, "internal error")
			return
		}
		if n, err := res.RowsAffected(); err == nil && n == 0 {
			writeErr(w, http.StatusNotFound, "food not found")
			return
		}
	}

	if catNames != nil {
		ok, err := setFoodCategories(tx, uid, id, catNames)
		if err != nil {
			log.Printf("[FOODS] update categories: %v", err)
			writeErr(w, http.StatusInternalServerError, "internal error")
			return
		}
		if !ok {
			writeErr(w, http.StatusNotFound, "food not found")
			return
		}
	}

	if err := tx.Commit(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	f, err := h.fetchFood(h.DB, id, uid)
	if err == sql.ErrNoRows {
		writeErr(w, http.StatusNotFound, "food not found")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, f)
}

// Delete removes a food and its log entries (cascade).
func (h *FoodHandler) Delete(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.Atoi(chi.URLParam(r, "id"))
	if err != nil || id < 1 {
		writeErr(w, http.StatusBadRequest, "invalid food id")
		return
	}

	res, err := h.DB.Exec(`DELETE FROM rz_foods WHERE id = $1 AND user_id = $2`, id, contextUserID(r))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeErr(w, http.StatusNotFound, "food not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// Log lists the try history of a food (newest first).
func (h *FoodHandler) Log(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.Atoi(chi.URLParam(r, "id"))
	if err != nil || id < 1 {
		writeErr(w, http.StatusBadRequest, "invalid food id")
		return
	}

	rows, err := h.DB.Query(
		`SELECT l.id, l.note, l.rating, l.tried_at, l.meal_log_id, l.meal_name, l.is_extra
		 FROM rz_food_log l
		 JOIN rz_foods f ON f.id = l.food_id
		 WHERE l.food_id = $1 AND f.user_id = $2
		 ORDER BY l.tried_at DESC, l.id DESC
		 LIMIT 100`,
		id, contextUserID(r),
	)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer rows.Close()

	entries := []LogEntry{}
	for rows.Next() {
		var e LogEntry
		if err := rows.Scan(&e.ID, &e.Note, &e.Rating, &e.TriedAt, &e.MealLogID, &e.MealName, &e.IsExtra); err != nil {
			continue
		}
		entries = append(entries, e)
	}
	writeJSON(w, http.StatusOK, entries)
}

// RecentLog lists tries across every food of the account, newest first.
// Query: limit (default 50, max 200), offset (default 0). The feed is the
// global counterpart of GET /foods/{id}/log — same ordering (when it was
// eaten, then insertion) so backdated meals land in the right place.
func (h *FoodHandler) RecentLog(w http.ResponseWriter, r *http.Request) {
	limit, offset := 50, 0
	if v, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && v > 0 {
		limit = v
	}
	if limit > 200 {
		limit = 200
	}
	if v, err := strconv.Atoi(r.URL.Query().Get("offset")); err == nil && v > 0 {
		offset = v
	}

	rows, err := h.DB.Query(
		`SELECT l.id, l.note, l.rating, l.tried_at, l.meal_log_id, l.meal_name, l.is_extra,
		        f.id, f.name, f.emoji, f.category,
		        COALESCE((SELECT ARRAY(
		            SELECT c.name FROM rz_food_categories fc
		            JOIN rz_categories c ON c.id = fc.category_id
		            WHERE fc.food_id = f.id
		            ORDER BY (c.name <> f.category), c.sort_order, c.name
		        )), ARRAY[]::text[])
		 FROM rz_food_log l
		 JOIN rz_foods f ON f.id = l.food_id
		 WHERE l.user_id = $1 AND f.user_id = $1
		 ORDER BY l.tried_at DESC, l.id DESC
		 LIMIT $2 OFFSET $3`,
		contextUserID(r), limit, offset,
	)
	if err != nil {
		log.Printf("[FOODS] recent log: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer rows.Close()

	entries := []RecentLogEntry{}
	for rows.Next() {
		var e RecentLogEntry
		var categories pq.StringArray
		if err := rows.Scan(&e.ID, &e.Note, &e.Rating, &e.TriedAt, &e.MealLogID, &e.MealName, &e.IsExtra,
			&e.FoodID, &e.FoodName, &e.FoodEmoji, &e.Category, &categories); err != nil {
			continue
		}
		e.Categories = categorySlice(categories)
		entries = append(entries, e)
	}
	writeJSON(w, http.StatusOK, entries)
}

type updateLogRequest struct {
	Rating  *int    `json:"rating"`
	Note    *string `json:"note"`
	TriedAt string  `json:"tried_at"` // RFC3339; empty → keep the current value
}

// UpdateLog edits one recorded try (rating, note, when it was eaten) in place,
// so a mistyped entry is fixed rather than deleted and re-added. No trigger
// notifications: the meal already happened.
func (h *FoodHandler) UpdateLog(w http.ResponseWriter, r *http.Request) {
	foodID, err := strconv.Atoi(chi.URLParam(r, "id"))
	if err != nil || foodID < 1 {
		writeErr(w, http.StatusBadRequest, "invalid food id")
		return
	}
	logID, err := strconv.Atoi(chi.URLParam(r, "logId"))
	if err != nil || logID < 1 {
		writeErr(w, http.StatusBadRequest, "invalid log id")
		return
	}
	uid := contextUserID(r)

	var req updateLogRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}

	var triedAt *time.Time
	if strings.TrimSpace(req.TriedAt) != "" {
		ts, err := time.Parse(time.RFC3339, strings.TrimSpace(req.TriedAt))
		if err != nil {
			writeErr(w, http.StatusBadRequest, "tried_at must be an RFC3339 timestamp")
			return
		}
		if ts.After(time.Now().Add(triedAtFutureSkew)) {
			writeErr(w, http.StatusBadRequest, "tried_at cannot be in the future")
			return
		}
		if ts.Before(minTriedAt) {
			writeErr(w, http.StatusBadRequest, "tried_at is too far in the past")
			return
		}
		triedAt = &ts
	}

	sets := []string{}
	args := []interface{}{}
	arg := func(v interface{}) string {
		args = append(args, v)
		return "$" + strconv.Itoa(len(args))
	}
	if req.Rating != nil {
		if *req.Rating < RatingMin || *req.Rating > RatingMax {
			writeErr(w, http.StatusBadRequest, "rating must be between 1 and 4")
			return
		}
		sets = append(sets, "rating = "+arg(*req.Rating))
	}
	if req.Note != nil {
		note := strings.TrimSpace(*req.Note)
		if len([]rune(note)) > 300 {
			writeErr(w, http.StatusBadRequest, "note too long")
			return
		}
		sets = append(sets, "note = "+arg(note))
	}
	if triedAt != nil {
		sets = append(sets, "tried_at = "+arg(*triedAt))
	}
	if len(sets) == 0 {
		writeErr(w, http.StatusBadRequest, "nothing to update")
		return
	}

	tx, err := h.DB.Begin()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer tx.Rollback()

	// The entry must belong to the given food AND the food to the user.
	var foodIDOfEntry int
	err = tx.QueryRow(
		`SELECT l.food_id FROM rz_food_log l
		 JOIN rz_foods f ON f.id = l.food_id
		 WHERE l.id = $1 AND f.user_id = $2`,
		logID, uid,
	).Scan(&foodIDOfEntry)
	if err == sql.ErrNoRows {
		writeErr(w, http.StatusNotFound, "entry not found")
		return
	} else if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	if foodIDOfEntry != foodID {
		writeErr(w, http.StatusBadRequest, "entry does not belong to this food")
		return
	}

	args = append(args, logID)
	if _, err := tx.Exec(
		"UPDATE rz_food_log SET "+strings.Join(sets, ", ")+" WHERE id = $"+strconv.Itoa(len(args)),
		args...,
	); err != nil {
		log.Printf("[FOODS] update log: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	// A corrected date can become the newest (or no longer the newest) meal.
	if triedAt != nil {
		if _, err := tx.Exec(
			`UPDATE rz_foods
			 SET last_tried_at = (SELECT MAX(tried_at) FROM rz_food_log WHERE food_id = $1),
			     updated_at = NOW()
			 WHERE id = $1 AND user_id = $2`,
			foodID, uid,
		); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal error")
			return
		}
	}

	if err := tx.Commit(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	f, err := h.fetchFood(h.DB, foodID, uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, f)
}

// DeleteLog removes one specific try entry (✕ in the history list) and
// fixes the food counter + last_tried_at accordingly.
func (h *FoodHandler) DeleteLog(w http.ResponseWriter, r *http.Request) {
	foodID, err := strconv.Atoi(chi.URLParam(r, "id"))
	if err != nil || foodID < 1 {
		writeErr(w, http.StatusBadRequest, "invalid food id")
		return
	}
	logID, err := strconv.Atoi(chi.URLParam(r, "logId"))
	if err != nil || logID < 1 {
		writeErr(w, http.StatusBadRequest, "invalid log id")
		return
	}
	uid := contextUserID(r)

	tx, err := h.DB.Begin()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer tx.Rollback()

	// The entry must belong to the given food AND the food to the user.
	var foodIDOfEntry int
	err = tx.QueryRow(
		`SELECT l.food_id FROM rz_food_log l
		 JOIN rz_foods f ON f.id = l.food_id
		 WHERE l.id = $1 AND f.user_id = $2`,
		logID, uid,
	).Scan(&foodIDOfEntry)
	if err == sql.ErrNoRows {
		writeErr(w, http.StatusNotFound, "entry not found")
		return
	} else if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	if foodIDOfEntry != foodID {
		writeErr(w, http.StatusBadRequest, "entry does not belong to this food")
		return
	}

	if _, err := tx.Exec(`DELETE FROM rz_food_log WHERE id = $1`, logID); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	if _, err := tx.Exec(
		`UPDATE rz_foods
		 SET tries = GREATEST(tries - 1, 0),
		     last_tried_at = (SELECT MAX(tried_at) FROM rz_food_log WHERE food_id = $1),
		     updated_at = NOW()
		 WHERE id = $1 AND user_id = $2`,
		foodID, uid,
	); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	if err := tx.Commit(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	f, err := h.fetchFood(h.DB, foodID, uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	writeJSON(w, http.StatusOK, f)
}

// Ranking lists foods ordered by how well the kid received them
// (avg rating desc, then number of tries desc).
// intSlice converts a pq int array into []int.
func intSlice(a pq.Int64Array) []int {
	out := make([]int, len(a))
	for i, v := range a {
		out[i] = int(v)
	}
	return out
}

// categorySlice converts a pq text array into []string (never nil, so the
// JSON stays a list for the frontend).
func categorySlice(a pq.StringArray) []string {
	out := make([]string, len(a))
	copy(out, a)
	return out
}

func (h *FoodHandler) Ranking(w http.ResponseWriter, r *http.Request) {
	rows, err := h.DB.Query(
		`SELECT f.id, f.name, f.emoji, f.category, f.tries,
		        COUNT(l.id)::int AS cnt,
		        COALESCE(ROUND(AVG(l.rating)::numeric, 2)::float8, 0) AS avg_r,
		        COALESCE(SUM(l.rating)::int, 0) AS sum_r
		 FROM rz_foods f
		 LEFT JOIN rz_food_log l ON l.food_id = f.id AND l.user_id = f.user_id
		 WHERE f.user_id = $1
		 GROUP BY f.id
		 ORDER BY avg_r DESC, cnt DESC, f.name ASC`,
		contextUserID(r),
	)
	if err != nil {
		log.Printf("[FOODS] ranking: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer rows.Close()

	ranking := []rankingEntry{}
	for rows.Next() {
		var e rankingEntry
		if err := rows.Scan(&e.FoodID, &e.Name, &e.Emoji, &e.Category, &e.Tries, &e.RatingCount, &e.RatingAvg, &e.RatingSum); err != nil {
			continue
		}
		ranking = append(ranking, e)
	}
	writeJSON(w, http.StatusOK, ranking)
}

// Stats returns a small overview for the header.
func (h *FoodHandler) Stats(w http.ResponseWriter, r *http.Request) {
	uid := contextUserID(r)

	var foodsTotal, atTarget, triesTotal int
	if err := h.DB.QueryRow(
		`SELECT COUNT(*)::int,
		        COUNT(*) FILTER (WHERE tries >= target)::int,
		        COALESCE(SUM(tries), 0)::int
		 FROM rz_foods WHERE user_id = $1`,
		uid,
	).Scan(&foodsTotal, &atTarget, &triesTotal); err != nil {
		log.Printf("[FOODS] stats: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	var triedToday int
	if err := h.DB.QueryRow(
		`SELECT COUNT(DISTINCT food_id)::int FROM rz_food_log
		 WHERE user_id = $1 AND tried_at >= date_trunc('day', NOW())`,
		uid,
	).Scan(&triedToday); err != nil {
		triedToday = 0
	}

	// "OK" foods: reached the 15-try target OR the most recent try was green
	// (rating >= 3 — the kid ate it), which means we can stop focusing on it.
	var foodsOK int
	if err := h.DB.QueryRow(
		`SELECT COUNT(*)::int FROM rz_foods f
		 WHERE f.user_id = $1
		   AND (f.tries >= f.target
		        OR COALESCE((SELECT l.rating FROM rz_food_log l WHERE l.food_id = f.id ORDER BY l.tried_at DESC, l.id DESC LIMIT 1), 0) >= 3)`,
		uid,
	).Scan(&foodsOK); err != nil {
		foodsOK = 0
	}

	// Per-user dates (multi-account): fall back to the instance-wide env
	// values when the user row has none (legacy single-account setup).
	var userBirth, userStart sql.NullString
	if err := h.DB.QueryRow(
		`SELECT birth_date::text, start_date::text FROM rz_users WHERE id = $1`, uid,
	).Scan(&userBirth, &userStart); err != nil {
		log.Printf("[FOODS] stats user dates: %v", err)
	}
	startDate := h.Cfg.StartDate
	if userStart.Valid && userStart.String != "" {
		startDate = userStart.String
	}
	birthDate := h.Cfg.BirthDate
	if userBirth.Valid && userBirth.String != "" {
		birthDate = userBirth.String
	}

	var daysSinceStart, daysUntilStart int
	started := false
	if startDate != "" {
		start, err := time.Parse("2006-01-02", startDate)
		if err == nil {
			// The diet may not have started yet (start date in the future): show a
			// countdown instead of a day counter. All math on UTC midnights so the
			// day boundaries are unambiguous.
			y, m, d := time.Now().UTC().Date()
			nowMid := time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
			sy, sm, sd := start.UTC().Date()
			startMid := time.Date(sy, sm, sd, 0, 0, 0, 0, time.UTC)

			started = !nowMid.Before(startMid)
			if started {
				daysSinceStart = int(nowMid.Sub(startMid).Hours()/24) + 1
			} else {
				daysUntilStart = int(startMid.Sub(nowMid).Hours() / 24)
			}
		}
	}

	// Baby's age (calendar months + leftover days). Only when a birth date
	// is configured (kept out of the public repo).
	ageMonths, ageDays := 0, 0
	if birthDate != "" {
		if birth, err := time.Parse("2006-01-02", birthDate); err == nil {
			ageMonths, ageDays = ageMonthsDays(birth, time.Now())
		}
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"start_date":        startDate,
		"started":           started,
		"days_since_start":  daysSinceStart,
		"days_until_start":  daysUntilStart,
		"birth_date":        birthDate,
		"baby_age_months":   ageMonths,
		"baby_age_days":     ageDays,
		"foods_total":       foodsTotal,
		"foods_ok":          foodsOK,
		"foods_at_target":   atTarget,
		"tries_total":       triesTotal,
		"foods_tried_today": triedToday,
	})
}

// ageMonthsDays returns the calendar age as (months, days) between birth and now.
func ageMonthsDays(birth, now time.Time) (int, int) {
	if now.Before(birth) {
		return 0, 0
	}
	months := (now.Year()-birth.Year())*12 + int(now.Month()) - int(birth.Month())
	if now.Day() < birth.Day() {
		months--
	}
	anchor := birth.AddDate(0, months, 0)
	if anchor.After(now) {
		anchor = birth.AddDate(0, months-1, 0)
		months--
	}
	next := anchor.AddDate(0, 1, 0)
	days := int(now.Sub(anchor).Hours() / 24)
	monthLen := int(next.Sub(anchor).Hours() / 24)
	if days >= monthLen {
		months++
		days = 0
	}
	return months, days
}

// normalizeCategory lowercases and trims a category, defaulting to "inne".
func normalizeCategory(c string) string {
	c = strings.ToLower(strings.TrimSpace(c))
	if c == "" {
		return "inne"
	}
	if len([]rune(c)) > 40 {
		c = string([]rune(c)[:40])
	}
	return c
}
