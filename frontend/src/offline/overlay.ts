// Optimistic read-side overlay: the UI must show the taps that are still
// sitting in the offline queue, not the state the server had when the phone
// last had signal.
//
// These functions are pure and never mutate their input (state arrays in
// Preact are compared by reference). They are applied ONLY when the data came
// from the offline cache — if the numbers came from the server, every queued
// op that already landed would be counted twice.
//
// They are an approximation of the server logic, not a reimplementation: the
// queue drains as soon as there is signal, and the next successful fetch
// replaces every synthetic number with the real one. Deliberate shortcuts are
// noted per case (mostly "last_* fields may lag until sync").

import type { Food, LogEntry, Meal, Serving, Stats } from '../api';
import type { QueuedOp } from './queue';

const MEAL_WALK_DEPTH = 3; // mirrors mealWalkDepth in the Go handlers

function isoOrNull(at: string | undefined): string | null {
  return at ? at : null;
}

function newest(current: string | null, at: string | undefined): string | null {
  const next = isoOrNull(at);
  if (!next) return current;
  if (!current) return next;
  return new Date(next).getTime() > new Date(current).getTime() ? next : current;
}

function withAvg(f: Food): Food {
  f.rating_avg = f.rating_count > 0 ? Math.round((f.rating_sum / f.rating_count) * 100) / 100 : 0;
  return f;
}

/** +1 try on a food (same fields the server recomputes from the log). */
function addFoodTry(f: Food, rating: number, note: string, at: string | undefined, mealName?: string): void {
  f.tries += 1;
  f.rating_count += 1;
  f.rating_sum += rating;
  f.recent_ratings = [rating, ...(f.recent_ratings ?? [])].slice(0, 5);
  withAvg(f);
  const latest = newest(f.last_tried_at, at);
  // Only treat this as the newest try when it actually is the newest one; a
  // backdated entry must not overwrite the "last" snapshot.
  if (latest === isoOrNull(at) || f.last_tried_at === null) {
    f.last_tried_at = latest;
    f.last_rating = rating;
    f.last_note = note;
    if (mealName) f.last_meal_name = mealName;
  } else {
    f.last_tried_at = latest;
  }
}

/** Removes the aggregate contribution of one try. */
function removeFoodTry(f: Food, rating: number): void {
  f.tries = Math.max(0, f.tries - 1);
  f.rating_count = Math.max(0, f.rating_count - 1);
  f.rating_sum = Math.max(0, f.rating_sum - rating);
  const idx = (f.recent_ratings ?? []).indexOf(rating);
  if (idx >= 0) f.recent_ratings = [...f.recent_ratings.slice(0, idx), ...f.recent_ratings.slice(idx + 1)];
  withAvg(f);
  // last_tried_at / last_rating stay as-is: rebuilding them needs the full
  // log, which only the server has. Sync fixes them a moment later.
}

/** Changes the rating of an already-counted try (counter untouched). */
function shiftFoodRating(f: Food, delta: number): void {
  if (delta === 0) return;
  f.rating_sum = Math.max(0, f.rating_sum + delta);
  withAvg(f);
}

function addMealTry(m: Meal, rating: number, note: string, at: string | undefined): void {
  m.tries += 1;
  m.rating_count += 1;
  m.rating_sum += rating;
  m.recent_ratings = [rating, ...(m.recent_ratings ?? [])].slice(0, 5);
  m.rating_avg = m.rating_count > 0 ? Math.round((m.rating_sum / m.rating_count) * 100) / 100 : 0;
  const latest = newest(m.last_tried_at, at);
  if (latest === isoOrNull(at) || m.last_tried_at === null) {
    m.last_tried_at = latest;
    m.last_rating = rating;
    m.last_note = note;
  } else {
    m.last_tried_at = latest;
  }
}

function removeMealTry(m: Meal, rating: number): void {
  m.tries = Math.max(0, m.tries - 1);
  m.rating_count = Math.max(0, m.rating_count - 1);
  m.rating_sum = Math.max(0, m.rating_sum - rating);
  const idx = (m.recent_ratings ?? []).indexOf(rating);
  if (idx >= 0) m.recent_ratings = m.recent_ratings.filter((_, i) => i !== idx);
  m.rating_avg = m.rating_count > 0 ? Math.round((m.rating_sum / m.rating_count) * 100) / 100 : 0;
}

function shiftMealRating(m: Meal, delta: number): void {
  if (delta === 0) return;
  m.rating_sum = Math.max(0, m.rating_sum + delta);
  m.rating_avg = m.rating_count > 0 ? Math.round((m.rating_sum / m.rating_count) * 100) / 100 : 0;
}

/** Every product one tap on this meal records (the expanded composition). */
export function expandMealFoodIds(meals: Meal[], mealId: number): number[] {
  const byId = new Map(meals.map((m) => [m.id, m]));
  const foods = new Set<number>();
  const seen = new Set<number>();
  const walk = (id: number, depth: number) => {
    if (depth > MEAL_WALK_DEPTH || seen.has(id)) return;
    const m = byId.get(id);
    if (!m) return;
    seen.add(id);
    for (const it of m.items) foods.add(it.food_id);
    for (const s of m.sub_meals) walk(s.meal_id, depth + 1);
  };
  walk(mealId, 0);
  return [...foods];
}

/** The meal itself plus every meal used as a component (one try each). */
export function expandMealIds(meals: Meal[], mealId: number): number[] {
  const byId = new Map(meals.map((m) => [m.id, m]));
  const out: number[] = [];
  const seen = new Set<number>();
  const walk = (id: number, depth: number) => {
    if (depth > MEAL_WALK_DEPTH || seen.has(id)) return;
    const m = byId.get(id);
    if (!m) return;
    seen.add(id);
    out.push(id);
    for (const s of m.sub_meals) walk(s.meal_id, depth + 1);
  };
  walk(mealId, 0);
  return out;
}

interface FoodMealIndex {
  foods: Map<number, Food>;
  meals: Map<number, Meal>;
}

function index(foods: Food[], meals: Meal[]): FoodMealIndex {
  return {
    foods: new Map(foods.map((f) => [f.id, f])),
    meals: new Map(meals.map((m) => [m.id, m])),
  };
}

/** Looks a meal up in the untouched list (expansion needs the composition). */
function mealIn(meals: Meal[], id: number): Meal | null {
  return meals.find((m) => m.id === id) ?? null;
}

// Copy-on-write accessors: the queue never touches the arrays already handed
// to components.
function takeFood(ix: FoodMealIndex, id: number | undefined): Food | null {
  if (id === undefined || id === null) return null;
  const cur = ix.foods.get(id);
  if (!cur) return null;
  const copy = { ...cur };
  ix.foods.set(id, copy);
  return copy;
}

function takeMeal(ix: FoodMealIndex, id: number | undefined): Meal | null {
  if (id === undefined || id === null) return null;
  const cur = ix.meals.get(id);
  if (!cur) return null;
  const copy = { ...cur };
  ix.meals.set(id, copy);
  return copy;
}

export function applyPendingToFoods(foods: Food[], meals: Meal[], ops: QueuedOp[]): Food[] {
  if (ops.length === 0) return foods;
  const ix = index(foods, []);

  for (const op of ops) {
    switch (op.kind) {
      case 'try-food': {
        const f = takeFood(ix, op.foodId);
        if (f) addFoodTry(f, op.rating ?? 3, op.note ?? '', op.triedAt, op.mealName);
        break;
      }
      case 'try-meal': {
        if (op.mealId === undefined) break;
        const mealName = mealIn(meals, op.mealId)?.name;
        for (const fid of expandMealFoodIds(meals, op.mealId)) {
          const f = takeFood(ix, fid);
          if (f) addFoodTry(f, op.rating ?? 3, op.note ?? '', op.triedAt, mealName);
        }
        break;
      }
      case 'log-update': {
        const f = takeFood(ix, op.foodId);
        if (f) shiftFoodRating(f, (op.rating ?? 3) - (op.prevRating ?? 3));
        break;
      }
      case 'meal-log-update': {
        if (op.mealId === undefined) break;
        const delta = (op.rating ?? 3) - (op.prevRating ?? 3);
        for (const fid of expandMealFoodIds(meals, op.mealId)) {
          const f = takeFood(ix, fid);
          if (f) shiftFoodRating(f, delta);
        }
        break;
      }
      case 'log-delete': {
        const f = takeFood(ix, op.foodId);
        if (f) removeFoodTry(f, op.rating ?? 3);
        break;
      }
      case 'meal-log-delete': {
        if (op.mealId === undefined) break;
        for (const fid of expandMealFoodIds(meals, op.mealId)) {
          const f = takeFood(ix, fid);
          if (f) removeFoodTry(f, op.rating ?? 3);
        }
        break;
      }
      default:
        break;
    }
  }
  return foods.map((f) => ix.foods.get(f.id) ?? f);
}

export function applyPendingToMeals(meals: Meal[], ops: QueuedOp[]): Meal[] {
  if (ops.length === 0) return meals;
  const ix = index([], meals);
  for (const op of ops) {
    switch (op.kind) {
      case 'try-meal': {
        if (op.mealId === undefined) break;
        for (const id of expandMealIds(meals, op.mealId)) {
          const m = takeMeal(ix, id);
          if (m) addMealTry(m, op.rating ?? 3, op.note ?? '', op.triedAt);
        }
        break;
      }
      case 'meal-log-update': {
        const m = takeMeal(ix, op.mealId);
        if (m) shiftMealRating(m, (op.rating ?? 3) - (op.prevRating ?? 3));
        break;
      }
      case 'meal-log-delete': {
        // The root event also rolled back one try of every component meal.
        if (op.mealId === undefined) break;
        for (const id of expandMealIds(meals, op.mealId)) {
          const m = takeMeal(ix, id);
          if (m) removeMealTry(m, op.rating ?? 3);
        }
        break;
      }
      default:
        break;
    }
  }
  return meals.map((m) => ix.meals.get(m.id) ?? m);
}

/**
 * Stats are recomputed from the overlaid food list instead of being patched:
 * every field the screen shows (total / OK / at target / tries) is a pure
 * function of the foods, so recomputing keeps them consistent.
 */
export function applyPendingToStats(stats: Stats, foods: Food[]): Stats {
  let triesTotal = 0;
  let ok = 0;
  let atTarget = 0;
  for (const f of foods) {
    triesTotal += f.tries;
    if (f.tries >= f.target) atTarget += 1;
    if (f.tries > 0 && (f.last_rating >= 3 || f.tries >= f.target)) ok += 1;
  }
  return {
    ...stats,
    foods_total: foods.length,
    foods_ok: ok,
    foods_at_target: atTarget,
    tries_total: triesTotal,
  };
}

/** Synthetic history rows for tries that only exist on this device yet. */
function pendingFoodLogEntries(foodId: number, ops: QueuedOp[]): LogEntry[] {
  const out: LogEntry[] = [];
  ops.forEach((op, i) => {
    if (op.kind === 'try-food' && op.foodId === foodId) {
      out.push({
        id: -(i + 1),
        note: op.note ?? '',
        rating: op.rating ?? 3,
        tried_at: op.triedAt ?? new Date(op.createdAt).toISOString(),
        meal_log_id: null,
        meal_name: '',
        pending: true,
      });
    }
  });
  return out;
}

function byTriedAtDesc(a: { tried_at: string }, b: { tried_at: string }): number {
  return new Date(b.tried_at).getTime() - new Date(a.tried_at).getTime();
}

export function applyPendingToFoodLog(log: LogEntry[], foodId: number, ops: QueuedOp[]): LogEntry[] {
  if (ops.length === 0) return log;
  let out = log;
  const updates = new Map<number, QueuedOp>();
  const deleted = new Set<number>();
  for (const op of ops) {
    if (op.kind === 'log-update' && op.foodId === foodId && op.logId !== undefined) updates.set(op.logId, op);
    if (op.kind === 'log-delete' && op.foodId === foodId && op.logId !== undefined) deleted.add(op.logId);
  }
  if (updates.size > 0 || deleted.size > 0) {
    out = out
      .filter((l) => !deleted.has(l.id))
      .map((l) => {
        const op = updates.get(l.id);
        if (!op) return l;
        return {
          ...l,
          rating: op.rating ?? l.rating,
          note: op.note ?? l.note,
          tried_at: op.triedAt ?? l.tried_at,
          pending: true,
        };
      });
  }
  const synthetic = pendingFoodLogEntries(foodId, ops);
  if (synthetic.length === 0) return out;
  return [...synthetic, ...out].sort(byTriedAtDesc);
}

export function applyPendingToMealLog(log: LogEntry[], mealId: number, ops: QueuedOp[]): LogEntry[] {
  if (ops.length === 0) return log;
  let out = log;
  const updates = new Map<number, QueuedOp>();
  const deleted = new Set<number>();
  for (const op of ops) {
    if (op.kind === 'meal-log-update' && op.mealId === mealId && op.logId !== undefined) updates.set(op.logId, op);
    if (op.kind === 'meal-log-delete' && op.mealId === mealId && op.logId !== undefined) deleted.add(op.logId);
  }
  if (updates.size > 0 || deleted.size > 0) {
    out = out
      .filter((l) => !deleted.has(l.id))
      .map((l) => {
        const op = updates.get(l.id);
        if (!op) return l;
        return {
          ...l,
          rating: op.rating ?? l.rating,
          note: op.note ?? l.note,
          tried_at: op.triedAt ?? l.tried_at,
          pending: true,
        };
      });
  }
  const synthetic: LogEntry[] = [];
  ops.forEach((op, i) => {
    if (op.kind === 'try-meal' && op.mealId === mealId) {
      synthetic.push({
        id: -(i + 1),
        note: op.note ?? '',
        rating: op.rating ?? 3,
        tried_at: op.triedAt ?? new Date(op.createdAt).toISOString(),
        meal_log_id: null,
        meal_name: '',
        pending: true,
      });
    }
  });
  if (synthetic.length === 0) return out;
  return [...synthetic, ...out].sort(byTriedAtDesc);
}

/**
 * Every product of a meal after full expansion (direct items plus the items of
 * component meals), which is what one +1 of that meal records. Used by the
 * "Ostatnie" overlay to render a queued serving before it is sent.
 */
export function expandMealProducts(meals: Meal[], mealId: number): Meal['items'] {
  const byId = new Map(meals.map((m) => [m.id, m]));
  const out: Meal['items'] = [];
  const seen = new Set<number>();
  const byFood = new Set<number>();
  const walk = (id: number, depth: number) => {
    if (depth > MEAL_WALK_DEPTH || seen.has(id)) return;
    const m = byId.get(id);
    if (!m) return;
    seen.add(id);
    for (const it of m.items) {
      if (byFood.has(it.food_id)) continue;
      byFood.add(it.food_id);
      out.push(it);
    }
    for (const s of m.sub_meals) walk(s.meal_id, depth + 1);
  };
  walk(mealId, 0);
  return out;
}

/**
 * The "Ostatnie" feed: queued taps show up as whole servings right away, so
 * the list does not look empty while the queue drains. Edits and deletions of
 * already-sent servings are not projected — the server answers with the real
 * row a moment later.
 */
export function applyPendingToFeed(
  entries: Serving[],
  foods: Food[],
  meals: Meal[],
  ops: QueuedOp[],
): Serving[] {
  if (ops.length === 0) return entries;
  const foodById = new Map(foods.map((f) => [f.id, f]));
  const synthetic: Serving[] = [];

  ops.forEach((op, i) => {
    const at = op.triedAt ?? new Date(op.createdAt).toISOString();
    if (op.kind === 'try-food' && op.foodId !== undefined) {
      const f = foodById.get(op.foodId);
      if (!f) return;
      synthetic.push({
        kind: 'food',
        log_id: -(i + 1),
        tried_at: at,
        rating: op.rating ?? 3,
        note: op.note ?? '',
        food_id: f.id,
        food_name: f.name,
        food_emoji: f.emoji,
        category: f.category,
        products: [],
        extras: [],
        sub_meals: [],
        pending: true,
      });
    } else if (op.kind === 'try-meal' && op.mealId !== undefined) {
      const m = meals.find((x) => x.id === op.mealId);
      if (!m) return;
      synthetic.push({
        kind: 'meal',
        log_id: -(i + 1),
        tried_at: at,
        rating: op.rating ?? 3,
        note: op.note ?? '',
        meal_id: m.id,
        meal_name: m.name,
        meal_emoji: m.emoji,
        products: expandMealProducts(meals, m.id).map((it) => ({
          food_id: it.food_id,
          name: it.name,
          emoji: it.emoji,
          category: it.category,
        })),
        extras: (op.extras ?? [])
          .map((id) => foodById.get(id))
          .filter((f): f is Food => !!f)
          .map((f) => ({ food_id: f.id, name: f.name, emoji: f.emoji, category: f.category })),
        sub_meals: m.sub_meals.map((s) => ({ meal_id: s.meal_id, name: s.name, emoji: s.emoji })),
        pending: true,
      });
    }
  });

  if (synthetic.length === 0) return entries;
  return [...synthetic, ...entries].sort(byTriedAtDesc);
}
