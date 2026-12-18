package db

import (
	"database/sql"
	"log"
	"strings"
)

// PresetCategory is one of the built-in categories installed for every
// account. Parents can rename, reorder and delete them, so this list is only
// a starting point — never re-applied once the user has categories.
type PresetCategory struct {
	Name  string
	Emoji string
	Order int
}

// PresetCategories mirrors the frontend's classic grouping, in the order the
// list view shows them. "mięso i ryby" was split into two categories (see
// splitMeatFish): accounts created before the split are migrated on boot.
var PresetCategories = []PresetCategory{
	{"alergeny", "⚠️", 10},
	{"warzywa", "🥕", 20},
	{"owoce", "🍎", 30},
	{"kasze i zboża", "🌾", 40},
	{"mięso", "🍗", 50},
	{"ryby", "🐟", 55},
	{"nabiał", "🥛", 60},
	{"inne", "✨", 70},
}

// customCategoryOrder is the sort_order given to categories a parent creates
// (or that show up in old data): after every preset, alphabetical.
const customCategoryOrder = 500

// EnsureCategories makes the category tables consistent with rz_foods:
//
//  1. every account gets the preset categories it is missing,
//  2. every food's primary category (rz_foods.category) exists as a category,
//  3. every food is linked to its primary category in rz_food_categories.
//
// Idempotent — safe (and cheap) to run on every boot, which is how existing
// installations get migrated.
func EnsureCategories(conn *sql.DB) error {
	for _, c := range PresetCategories {
		if _, err := conn.Exec(
			`INSERT INTO rz_categories (user_id, name, emoji, sort_order)
			 SELECT u.id, $1::text, $2::text, $3::int FROM rz_users u
			 WHERE NOT EXISTS (
			     SELECT 1 FROM rz_categories c WHERE c.user_id = u.id AND c.name = $1::text
			 )`,
			c.Name, c.Emoji, c.Order,
		); err != nil {
			return err
		}
	}

	// One-time migration: the old "mięso i ryby" preset is split into "mięso"
	// and "ryby", with every product re-sorted by its name (fish → ryby,
	// everything else → mięso). Runs before the two steps below, so foods
	// whose primary category changed get linked to their new primary here.
	if err := splitMeatFish(conn); err != nil {
		return err
	}

	// Categories that only exist because a food carries them (renamed or
	// hand-made ones from before categories were editable).
	if _, err := conn.Exec(
		`INSERT INTO rz_categories (user_id, name, emoji, sort_order)
		 SELECT DISTINCT f.user_id, f.category, '', $1::int FROM rz_foods f
		 WHERE NOT EXISTS (
		     SELECT 1 FROM rz_categories c WHERE c.user_id = f.user_id AND c.name = f.category
		 )`,
		customCategoryOrder,
	); err != nil {
		return err
	}

	if _, err := conn.Exec(
		`INSERT INTO rz_food_categories (food_id, category_id)
		 SELECT f.id, c.id FROM rz_foods f
		 JOIN rz_categories c ON c.user_id = f.user_id AND c.name = f.category
		 WHERE NOT EXISTS (
		     SELECT 1 FROM rz_food_categories fc WHERE fc.food_id = f.id AND fc.category_id = c.id
		 )`,
	); err != nil {
		return err
	}

	return nil
}

// normalizePL lowercases a food name and drops Polish diacritics, mirroring
// the frontend's normalize() — the keyword lists below match "żółtko" and
// "zoltko" alike.
func normalizePL(s string) string {
	r := strings.NewReplacer(
		"ą", "a", "ć", "c", "ę", "e", "ł", "l", "ń", "n",
		"ó", "o", "ś", "s", "ź", "z", "ż", "z",
	)
	return r.Replace(strings.ToLower(s))
}

// fishKeywords decides which half of the old "mięso i ryby" split a product
// belongs to: a name containing any of these goes to "ryby". Kept generous —
// anything the list misses just lands in "mięso", where it stays editable.
var fishKeywords = []string{
	"losos", "dorsz", "pstrag", "halibut", "makrela", "sardynka", "sardela",
	"miruna", "tilapia", "fladra", "mintaj", "sandacz", "tunczyk", "szczupak",
	"karp", "morszczuk", "witlinek", "sieja", "wegor", "okon", "leszcz",
	"sum", "lin", "klen", "storneta", "rekin", "ryb",
}

// eggKeywords: whole-egg products are neither meat nor fish — the split moves
// them to "nabiał" (the app already treats jajko as alergeny + nabiał).
var eggKeywords = []string{"jajko", "zoltko", "jajeczn", "omlet", "bialko jaj"}

func splitTarget(name string) string {
	n := normalizePL(name)
	for _, k := range fishKeywords {
		if strings.Contains(n, k) {
			return "ryby"
		}
	}
	for _, k := range eggKeywords {
		if strings.Contains(n, k) {
			return "nabiał"
		}
	}
	return "mięso"
}

// splitMeatFish migrates accounts that still have the old "mięso i ryby"
// preset: every product carrying that category is re-filed under "mięso",
// "ryby" or (for egg products) "nabiał", the old category is dropped, and
// both the primary category and the rz_food_categories links follow.
// Idempotent — accounts without the old category are untouched.
func splitMeatFish(conn *sql.DB) error {
	old := "mięso i ryby"

	rows, err := conn.Query(
		`SELECT DISTINCT u.id FROM rz_users u
		 JOIN rz_categories c ON c.user_id = u.id AND c.name = $1`,
		old,
	)
	if err != nil {
		return err
	}
	var ids []int
	for rows.Next() {
		var id int
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	for _, uid := range ids {
		// Targets must exist before anything is re-filed; EnsureCategories has
		// just inserted the presets, but a parent may have deleted them since.
		target := map[string]int{}
		for _, name := range []string{"mięso", "ryby", "nabiał"} {
			var cid int
			err := conn.QueryRow(
				`SELECT id FROM rz_categories WHERE user_id = $1 AND name = $2`,
				uid, name,
			).Scan(&cid)
			if err == sql.ErrNoRows {
				if err := conn.QueryRow(
					`INSERT INTO rz_categories (user_id, name, emoji, sort_order)
					 VALUES ($1, $2, '', $3) RETURNING id`,
					uid, name, customCategoryOrder,
				).Scan(&cid); err != nil {
					return err
				}
			} else if err != nil {
				return err
			}
			target[name] = cid
		}

		// Every food carrying the old category — as its primary or just as one
		// of its memberships. The new one is decided per product by name.
		frows, err := conn.Query(
			`SELECT f.id, f.name, (f.category = $2) AS is_primary
			 FROM rz_foods f
			 WHERE f.user_id = $1 AND (
			   f.category = $2 OR
			   EXISTS (SELECT 1 FROM rz_food_categories fc
			           JOIN rz_categories c ON c.id = fc.category_id
			           WHERE fc.food_id = f.id AND c.name = $2))`,
			uid, old,
		)
		if err != nil {
			return err
		}
		type foodTarget struct {
			id      int
			name    string
			cat     string
			primary bool
		}
		var foods []foodTarget
		for frows.Next() {
			var f foodTarget
			if err := frows.Scan(&f.id, &f.name, &f.primary); err != nil {
				frows.Close()
				return err
			}
			f.cat = splitTarget(f.name)
			foods = append(foods, f)
		}
		frows.Close()
		if err := frows.Err(); err != nil {
			return err
		}
		for _, f := range foods {
			if f.primary {
				if _, err := conn.Exec(
					`UPDATE rz_foods SET category = $1, updated_at = NOW() WHERE id = $2`,
					f.cat, f.id,
				); err != nil {
					return err
				}
			}
			// The membership follows the food to its new home; a food already
			// carrying the target (e.g. jajko in nabiał) keeps just that one.
			if _, err := conn.Exec(
				`INSERT INTO rz_food_categories (food_id, category_id)
				 VALUES ($1, $2) ON CONFLICT (food_id, category_id) DO NOTHING`,
				f.id, target[f.cat],
			); err != nil {
				return err
			}
		}

		if _, err := conn.Exec(
			`DELETE FROM rz_food_categories
			 WHERE category_id IN (SELECT id FROM rz_categories WHERE user_id = $1 AND name = $2)`,
			uid, old,
		); err != nil {
			return err
		}

		// The old category itself — empty by now.
		if _, err := conn.Exec(
			`DELETE FROM rz_categories WHERE user_id = $1 AND name = $2`,
			uid, old,
		); err != nil {
			return err
		}
	}
	return nil
}

// ensureCategoriesLogged runs EnsureCategories and only reports failures —
// a category hiccup must not stop the server from serving.
func EnsureCategoriesLogged(conn *sql.DB) {
	if err := EnsureCategories(conn); err != nil {
		log.Printf("categories: %v", err)
		return
	}
	log.Println("categories ready")
}
