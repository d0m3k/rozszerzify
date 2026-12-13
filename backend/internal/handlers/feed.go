package handlers

import (
	"database/sql"
	"log"
	"net/http"
	"strconv"
	"time"

	"github.com/lib/pq"
)

// The feed is the "Ostatnie" tab: one row per *serving*, not per counted
// product. A meal eaten once is a single row ("słoiczek dynia-marchewka-
// ziemniak") that unfolds into the products it recorded; a product offered on
// its own is a row as well. The per-product tries stay on the product pages —
// this screen answers "what did the kid eat today, and how much", which a list
// of thirty ingredients cannot.
type FeedHandler struct {
	DB *sql.DB
}

// FeedProduct is one product recorded by a serving.
type FeedProduct struct {
	FoodID   int    `json:"food_id"`
	Name     string `json:"name"`
	Emoji    string `json:"emoji"`
	Category string `json:"category"`
}

// FeedSubMeal is a meal that was eaten as a component of this serving.
type FeedSubMeal struct {
	MealID int    `json:"meal_id"`
	Name   string `json:"name"`
	Emoji  string `json:"emoji"`
}

// Serving is one row of the feed: a whole meal or a single product.
type Serving struct {
	Kind    string    `json:"kind"` // "meal" | "food"
	LogID   int       `json:"log_id"`
	TriedAt time.Time `json:"tried_at"`
	Rating  int       `json:"rating"`
	Note    string    `json:"note"`

	// Set for kind == "meal".
	MealID    int    `json:"meal_id,omitempty"`
	MealName  string `json:"meal_name,omitempty"`
	MealEmoji string `json:"meal_emoji,omitempty"`

	// Set for kind == "food".
	FoodID    int    `json:"food_id,omitempty"`
	FoodName  string `json:"food_name,omitempty"`
	FoodEmoji string `json:"food_emoji,omitempty"`
	Category  string `json:"category,omitempty"`

	// What the serving recorded (meals only; a plain product has none).
	// Products are the meal's ingredients; Extras are what it was served with
	// (masło orzechowe, owoce) — same serving, but outside the recipe.
	Products []FeedProduct `json:"products"`
	Extras   []FeedProduct `json:"extras"`
	SubMeals []FeedSubMeal `json:"sub_meals"`
}

// List returns the account's feed, newest first.
// Query: limit (default 50, max 200), offset (default 0).
func (h *FeedHandler) List(w http.ResponseWriter, r *http.Request) {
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
	uid := contextUserID(r)

	// A meal event is one row; a product try that was not part of any meal is
	// another. Product tries that belong to a meal (meal_log_id set) are left
	// out on purpose — they are already inside their meal's row.
	rows, err := h.DB.Query(
		`SELECT s.kind, s.log_id, s.tried_at, s.rating, s.note,
		        s.meal_id, s.meal_name, s.meal_emoji,
		        s.food_id, s.food_name, s.food_emoji, s.category
		 FROM (
		     SELECT 'meal'::text AS kind, ml.id AS log_id, ml.tried_at, ml.rating, ml.note,
		            ml.meal_id, m.name AS meal_name, m.emoji AS meal_emoji,
		            0 AS food_id, ''::text AS food_name, ''::text AS food_emoji, ''::text AS category
		     FROM rz_meal_log ml
		     JOIN rz_meals m ON m.id = ml.meal_id
		     WHERE ml.user_id = $1 AND ml.parent_log_id IS NULL
		     UNION ALL
		     SELECT 'food'::text, fl.id, fl.tried_at, fl.rating, fl.note,
		            0, '', '',
		            f.id, f.name, f.emoji, f.category
		     FROM rz_food_log fl
		     JOIN rz_foods f ON f.id = fl.food_id
		     WHERE fl.user_id = $1 AND fl.meal_log_id IS NULL
		 ) s
		 ORDER BY s.tried_at DESC, s.kind DESC, s.log_id DESC
		 LIMIT $2 OFFSET $3`,
		uid, limit, offset,
	)
	if err != nil {
		log.Printf("[FEED] list: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer rows.Close()

	servings := []Serving{}
	for rows.Next() {
		var s Serving
		if err := rows.Scan(&s.Kind, &s.LogID, &s.TriedAt, &s.Rating, &s.Note,
			&s.MealID, &s.MealName, &s.MealEmoji,
			&s.FoodID, &s.FoodName, &s.FoodEmoji, &s.Category); err != nil {
			log.Printf("[FEED] scan: %v", err)
			continue
		}
		s.Products = []FeedProduct{}
		s.Extras = []FeedProduct{}
		s.SubMeals = []FeedSubMeal{}
		servings = append(servings, s)
	}
	if err := rows.Err(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	// One extra query pair for the whole page instead of two per row.
	mealLogIDs := []int{}
	for _, s := range servings {
		if s.Kind == "meal" {
			mealLogIDs = append(mealLogIDs, s.LogID)
		}
	}
	if len(mealLogIDs) == 0 {
		writeJSON(w, http.StatusOK, servings)
		return
	}

	products := map[int][]FeedProduct{}
	extras := map[int][]FeedProduct{}
	prows, err := h.DB.Query(
		`SELECT fl.meal_log_id, f.id, f.name, f.emoji, f.category, fl.is_extra
		 FROM rz_food_log fl
		 JOIN rz_foods f ON f.id = fl.food_id
		 WHERE fl.meal_log_id = ANY($1)
		 ORDER BY fl.id`,
		pq.Array(mealLogIDs),
	)
	if err != nil {
		log.Printf("[FEED] products: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	for prows.Next() {
		var logID int
		var p FeedProduct
		var extra bool
		if err := prows.Scan(&logID, &p.FoodID, &p.Name, &p.Emoji, &p.Category, &extra); err != nil {
			continue
		}
		if extra {
			extras[logID] = append(extras[logID], p)
		} else {
			products[logID] = append(products[logID], p)
		}
	}
	prows.Close()
	if err := prows.Err(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	subs := map[int][]FeedSubMeal{}
	srows, err := h.DB.Query(
		`SELECT l.parent_log_id, m.id, m.name, m.emoji
		 FROM rz_meal_log l
		 JOIN rz_meals m ON m.id = l.meal_id
		 WHERE l.parent_log_id = ANY($1)
		 ORDER BY l.id`,
		pq.Array(mealLogIDs),
	)
	if err != nil {
		log.Printf("[FEED] sub meals: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	for srows.Next() {
		var logID int
		var sm FeedSubMeal
		if err := srows.Scan(&logID, &sm.MealID, &sm.Name, &sm.Emoji); err != nil {
			continue
		}
		subs[logID] = append(subs[logID], sm)
	}
	srows.Close()
	if err := srows.Err(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}

	for i := range servings {
		if servings[i].Kind != "meal" {
			continue
		}
		if list := products[servings[i].LogID]; len(list) > 0 {
			servings[i].Products = list
		}
		if list := extras[servings[i].LogID]; len(list) > 0 {
			servings[i].Extras = list
		}
		if list := subs[servings[i].LogID]; len(list) > 0 {
			servings[i].SubMeals = list
		}
	}

	writeJSON(w, http.StatusOK, servings)
}
