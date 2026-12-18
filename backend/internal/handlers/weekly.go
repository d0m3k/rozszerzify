package handlers

import (
	"database/sql"
	"log"
	"net/http"
	"strings"
	"time"
)

// WeeklyHandler serves the "last week" dashboard: how many times the kid ate
// meat, fish and egg, and which grains appeared on which day.
type WeeklyHandler struct {
	DB *sql.DB
}

// normalizePL lowercases and drops Polish diacritics (mirror of the frontend
// helper and of db.normalizePL) so "żółtko" and "zoltko" match alike.
func normalizePL(s string) string {
	r := strings.NewReplacer(
		"ą", "a", "ć", "c", "ę", "e", "ł", "l", "ń", "n",
		"ó", "o", "ś", "s", "ź", "z", "ż", "z",
	)
	return r.Replace(strings.ToLower(s))
}

type weeklyGrain struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
}

type weeklyDay struct {
	Date   string        `json:"date"`
	Meat   int           `json:"meat"`
	Fish   int           `json:"fish"`
	Egg    int           `json:"egg"`
	Grains []weeklyGrain `json:"grains"`
}

type weeklyTotals struct {
	Meat   int           `json:"meat"`
	Fish   int           `json:"fish"`
	Egg    int           `json:"egg"`
	Grains []weeklyGrain `json:"grains"`
}

type weeklyResponse struct {
	Days   []weeklyDay  `json:"days"`
	Totals weeklyTotals `json:"totals"`
}

// Days the dashboard covers: today plus the six before it.
const weeklyDays = 7

// Kid's local day boundary — the parent looks at "last week" on their own
// phone, not on the server's UTC clock.
const weeklyZone = "Europe/Warsaw"

// Category names the buckets are built from. They are the preset names the
// category split guarantees; a parent who renamed them simply gets zeros
// here, and the grain list falls back to the food's primary category.
const (
	catMeat   = "mięso"
	catFish   = "ryby"
	catGrains = "kasze i zboża"
)

// Weekly answers GET /api/weekly with per-day counts for the last 7 days.
func (h *WeeklyHandler) Weekly(w http.ResponseWriter, r *http.Request) {
	uid := contextUserID(r)

	loc, err := time.LoadLocation(weeklyZone)
	if err != nil {
		log.Printf("[WEEKLY] timezone %s: %v — falling back to UTC", weeklyZone, err)
		loc = time.UTC
	}
	now := time.Now().In(loc)
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)
	since := today.AddDate(0, 0, -(weeklyDays - 1))

	// One row per recorded product try (a meal try records one per distinct
	// product, so "kurczak w rosole dwa razy w tym daniu" counts once per
	// serving — the serving is the unit a parent thinks in).
	rows, err := h.DB.Query(`
		SELECT l.food_id, l.tried_at, f.name, f.category
		FROM rz_food_log l
		JOIN rz_foods f ON f.id = l.food_id
		WHERE l.user_id = $1 AND l.tried_at >= $2`,
		uid, since)
	if err != nil {
		log.Printf("[WEEKLY] query: %v", err)
		writeErr(w, http.StatusInternalServerError, "internal error")
		return
	}
	defer rows.Close()

	// Categories per food id (a food can carry several, e.g. gluten kasza in
	// both "kasze i zboża" and "alergeny").
	cats := make(map[int]map[string]bool)
	crows, cerr := h.DB.Query(`
		SELECT fc.food_id, c.name
		FROM rz_food_categories fc
		JOIN rz_categories c ON c.id = fc.category_id
		WHERE fc.food_id IN (SELECT id FROM rz_foods WHERE user_id = $1)`, uid)
	if cerr != nil {
		log.Printf("[WEEKLY] categories: %v", cerr)
	} else {
		for crows.Next() {
			var foodID int
			var name string
			if err := crows.Scan(&foodID, &name); err == nil {
				if cats[foodID] == nil {
					cats[foodID] = make(map[string]bool)
				}
				cats[foodID][name] = true
			}
		}
		crows.Close()
	}

	// Day buckets, oldest first, keyed by the Warsaw calendar date.
	index := make(map[string]int, weeklyDays)
	days := make([]weeklyDay, weeklyDays)
	for i := 0; i < weeklyDays; i++ {
		d := since.AddDate(0, 0, i)
		days[i] = weeklyDay{Date: d.Format("2006-01-02"), Grains: []weeklyGrain{}}
		index[days[i].Date] = i
	}
	totals := weeklyTotals{Grains: []weeklyGrain{}}

	type tryRow struct {
		foodID   int
		triedAt  time.Time
		name     string
		category string
	}
	for rows.Next() {
		var tr tryRow
		if err := rows.Scan(&tr.foodID, &tr.triedAt, &tr.name, &tr.category); err != nil {
			log.Printf("[WEEKLY] scan: %v", err)
			continue
		}
		local := tr.triedAt.In(loc).Format("2006-01-02")
		i, ok := index[local]
		if !ok {
			continue
		}
		set := cats[tr.foodID]
		has := func(name string) bool {
			return set[name] || tr.category == name
		}
		addGrain := func(g *[]weeklyGrain) {
			for j := range *g {
				if (*g)[j].Name == tr.name {
					(*g)[j].Count++
					return
				}
			}
			*g = append(*g, weeklyGrain{Name: tr.name, Count: 1})
		}
		if has(catMeat) {
			days[i].Meat++
			totals.Meat++
		}
		if has(catFish) {
			days[i].Fish++
			totals.Fish++
		}
		if isEgg(tr.name) {
			days[i].Egg++
			totals.Egg++
		}
		if has(catGrains) {
			addGrain(&days[i].Grains)
			addGrain(&totals.Grains)
		}
	}

	writeJSON(w, http.StatusOK, weeklyResponse{Days: days, Totals: totals})
}

// isEgg reports whether a product name talks about eggs — egg is not a
// category of its own (jajko lives in "alergeny" + "nabiał"), so the
// dashboard recognises it by name instead.
func isEgg(name string) bool {
	n := normalizePL(name)
	return strings.Contains(n, "jajko") || strings.Contains(n, "zoltko") ||
		strings.Contains(n, "jajeczn") || strings.Contains(n, "omlet") ||
		strings.Contains(n, "bialko jaj")
}
