// API client + shared types for Rozszerzify
//
// Reads go through the offline cache and mutations that matter in the field
// (a tap, a corrected try) fall back to the persistent queue — see ./offline.

import { http, isOfflineError, errorMessage, ApiError, NetworkError } from './offline/http';
import { enqueuePrepared, newOpId, type NewOp, type QueuedOp } from './offline/queue';
import { readFeed, readFoodLog, readFoods, readMealLog, readMeals, readRanking, readStats, readWithCache } from './offline/reads';

export { ApiError, NetworkError, isOfflineError, errorMessage };

export interface Food {
  id: number;
  name: string;
  emoji: string;
  category: string;
  categories: string[];
  tries: number;
  target: number;
  notes: string;
  created_at: string;
  updated_at: string;
  last_tried_at: string | null;
  rating_avg: number;
  rating_count: number;
  rating_sum: number;
  last_note: string;
  last_rating: number;
  recent_ratings: number[];
  /** Meals this food is an ingredient of. */
  meal_names: string[];
  /** Meal that produced the latest try ('' when it was a standalone try). */
  last_meal_name: string;
}

export interface MealItem {
  food_id: number;
  name: string;
  emoji: string;
  category: string;
}

/** Another meal used as an ingredient of this one ("zupka na rosole"). */
export interface MealSubMeal {
  meal_id: number;
  name: string;
  emoji: string;
  /** Direct products of that meal (its own sub-meals add more). */
  food_count: number;
}

/** A meal (danie/posiłek): a reusable set of existing foods and meals. */
export interface Meal {
  id: number;
  name: string;
  emoji: string;
  notes: string;
  tries: number;
  target: number;
  created_at: string;
  updated_at: string;
  last_tried_at: string | null;
  rating_avg: number;
  rating_count: number;
  rating_sum: number;
  last_note: string;
  last_rating: number;
  recent_ratings: number[];
  items: MealItem[];
  /** Meals used as components, in serving order. */
  sub_meals: MealSubMeal[];
  /** Distinct products a single +1 records (whole expanded composition). */
  expanded_foods: number;
  /** Component meals a single +1 records (root excluded). */
  expanded_meals: number;
}

export interface Stats {
  start_date: string;
  started: boolean;
  days_since_start: number;
  days_until_start: number;
  birth_date: string;
  baby_age_months: number;
  baby_age_days: number;
  foods_total: number;
  foods_ok: number;
  foods_at_target: number;
  tries_total: number;
  foods_tried_today: number;
}

export interface LogEntry {
  id: number;
  note: string;
  rating: number;
  tried_at: string;
  /** Set when the try was recorded as part of eating a meal. */
  meal_log_id: number | null;
  meal_name: string;
  /** True when the product was served *with* that meal, not as its ingredient. */
  is_extra?: boolean;
  /** Set when this meal event was itself a component of a bigger serving. */
  parent_log_id?: number;
  parent_meal?: string;
  /** Recorded on this phone only; waiting in the offline queue (id is negative). */
  pending?: boolean;
}

/** One product recorded by a serving (a meal or a single product). */
export interface ServingProduct {
  food_id: number;
  name: string;
  emoji: string;
  category: string;
}

/** A meal eaten as part of this serving ("zupka na rosole"). */
export interface ServingSubMeal {
  meal_id: number;
  name: string;
  emoji: string;
}

/**
 * One row of the "Ostatnie" tab: a whole serving, not a counted product. A
 * meal eaten once is one row that unfolds into the products it recorded;
 * a product offered on its own is a row too.
 */
export interface Serving {
  kind: 'meal' | 'food';
  /** rz_meal_log.id or rz_food_log.id (negative while queued on this phone). */
  log_id: number;
  tried_at: string;
  rating: number;
  note: string;

  meal_id?: number;
  meal_name?: string;
  meal_emoji?: string;

  food_id?: number;
  food_name?: string;
  food_emoji?: string;
  category?: string;

  products: ServingProduct[];
  /** What the dish was served with (dodatki) — same serving, outside the recipe. */
  extras: ServingProduct[];
  sub_meals: ServingSubMeal[];
  /** Recorded on this phone only; waiting in the offline queue. */
  pending?: boolean;
}

/** Edit of an already recorded serving (rating, note, when, products). */
export interface ServingPatch {
  rating: number;
  note: string;
  tried_at: string;
  /** Products this serving counted (meals only). */
  items?: number[];
  /** Products served alongside this serving (meals only); not in the recipe. */
  extras?: number[];
}

export interface RankingEntry {
  food_id: number;
  name: string;
  emoji: string;
  category: string;
  tries: number;
  rating_count: number;
  rating_avg: number;
  rating_sum: number;
}

export interface AuthResponse {
  token: string;
  user_id: number;
  username: string;
}

/** One editable grouping of foods (per account). */
export interface Category {
  id: number;
  name: string;
  emoji: string;
  sort_order: number;
  food_count: number;
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  return http<T>(path, {
    method: opts.method,
    body: opts.body,
    headers: opts.headers,
  });
}

interface RequestOptions {
  method?: string;
  body?: any;
  headers?: Record<string, string>;
}

/** Result of a mutation that may have been parked in the offline queue. */
export interface WriteResult {
  /** True when there was no network and the change waits for the next sync. */
  queued: boolean;
}

// Send now, or park the change in the offline queue when the request never
// reached the server. A server refusal (400/401/404…) is rethrown: those are
// the user's to see, not something to replay forever.
//
// The op id doubles as the idempotency key and is generated *before* the
// direct attempt: if the request timed out but the server committed it, the
// later retry from the queue carries the same key and is answered with the
// current state instead of recording the tap twice.
async function mutate<T>(
  path: string,
  method: 'POST' | 'PUT' | 'DELETE',
  body: unknown,
  op: Omit<NewOp, 'path' | 'method' | 'body'>,
): Promise<WriteResult> {
  const full: QueuedOp = {
    ...op,
    path,
    method,
    body,
    id: newOpId(),
    createdAt: Date.now(),
    attempts: 0,
    nextAttemptAt: 0,
  };
  try {
    await http<T>(path, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'X-Idempotency-Key': full.id },
    });
    return { queued: false };
  } catch (err) {
    if (!isOfflineError(err)) throw err;
    const queued = await enqueuePrepared(full);
    if (!queued) throw err;
    return { queued: true };
  }
}

export const api = {
  login: (username: string, password: string) =>
    request<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  register: (data: { username: string; password: string; birth_date: string; start_date?: string; turnstile?: string }) =>
    request<{ message: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Public runtime config — tells the frontend whether Turnstile is enabled
  // (turnstile_site_key present) so the register form can render the widget.
  getConfig: () =>
    request<{ turnstile_site_key?: string }>('/api/config'),

  listFoods: () => readFoods(),
  createFood: (data: { name: string; categories: string[]; emoji?: string; notes?: string; target?: number }) =>
    request<Food>('/api/foods', { method: 'POST', body: JSON.stringify(data) }),
  updateFood: (id: number, data: { name?: string; emoji?: string; categories?: string[]; notes?: string; target?: number }) =>
    request<Food>(`/api/foods/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteFood: (id: number) => request<{ ok: boolean }>(`/api/foods/${id}`, { method: 'DELETE' }),

  listCategories: () => readWithCache<Category[]>('/api/categories'),
  createCategory: (name: string, emoji?: string) =>
    request<Category>('/api/categories', { method: 'POST', body: JSON.stringify({ name, emoji }) }),
  updateCategory: (id: number, data: { name?: string; emoji?: string; sort_order?: number }) =>
    request<Category>(`/api/categories/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteCategory: (id: number) => request<{ ok: boolean }>(`/api/categories/${id}`, { method: 'DELETE' }),

  // ── queueable mutations ──────────────────────────────────────────
  // A tap recorded in a kitchen without signal is the whole point of the
  // offline mode, so these six calls fall back to the persistent queue
  // instead of failing.
  tryFood: (id: number, rating: number, note?: string, triedAt?: string) =>
    mutate<Food>(
      `/api/foods/${id}/try`,
      'POST',
      { rating, note: note || '', tried_at: triedAt || '' },
      { kind: 'try-food', foodId: id, rating, note: note || '', triedAt: triedAt || '' },
    ),
  tryMeal: (id: number, rating: number, note?: string, triedAt?: string, mealName?: string, extras?: number[]) =>
    mutate<Meal>(
      `/api/meals/${id}/try`,
      'POST',
      { rating, note: note || '', tried_at: triedAt || '', extras: extras ?? [] },
      { kind: 'try-meal', mealId: id, mealName, rating, note: note || '', triedAt: triedAt || '', extras: extras ?? [] },
    ),
  updateLog: (foodId: number, logId: number, data: { rating?: number; note?: string; tried_at?: string }, prev?: { rating?: number }) =>
    mutate<Food>(`/api/foods/${foodId}/log/${logId}`, 'PUT', data, {
      kind: 'log-update',
      foodId,
      logId,
      rating: data.rating,
      prevRating: prev?.rating,
      note: data.note,
      triedAt: data.tried_at,
    }),
  deleteLog: (foodId: number, logId: number, rating?: number) =>
    mutate<Food>(`/api/foods/${foodId}/log/${logId}`, 'DELETE', undefined, {
      kind: 'log-delete',
      foodId,
      logId,
      rating,
    }),
  updateMealLog: (mealId: number, logId: number, data: { rating?: number; note?: string; tried_at?: string; items?: number[]; extras?: number[] }, prev?: { rating?: number }) =>
    mutate<Meal>(`/api/meals/${mealId}/log/${logId}`, 'PUT', data, {
      kind: 'meal-log-update',
      mealId,
      logId,
      rating: data.rating,
      prevRating: prev?.rating,
      note: data.note,
      triedAt: data.tried_at,
      items: data.items,
      extras: data.extras,
    }),
  deleteMealLog: (mealId: number, logId: number, rating?: number) =>
    mutate<Meal>(`/api/meals/${mealId}/log/${logId}`, 'DELETE', undefined, {
      kind: 'meal-log-delete',
      mealId,
      logId,
      rating,
    }),

  foodLog: (id: number) => readFoodLog(id),
  /** "Ostatnie": one row per serving (a whole meal or a single product). */
  feed: (limit = 50, offset = 0) => readFeed(limit, offset),

  listMeals: () => readMeals(),
  createMeal: (data: { name: string; emoji?: string; notes?: string; target?: number; items: number[]; sub_meals?: number[] }) =>
    request<Meal>('/api/meals', { method: 'POST', body: JSON.stringify(data) }),
  updateMeal: (id: number, data: { name?: string; emoji?: string; notes?: string; target?: number; items?: number[]; sub_meals?: number[] }) =>
    request<Meal>(`/api/meals/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteMeal: (id: number) => request<{ ok: boolean }>(`/api/meals/${id}`, { method: 'DELETE' }),
  mealLog: (id: number) => readMealLog(id),

  ranking: () => readRanking<RankingEntry[]>(),
  stats: () => readStats(),
  /** "Tydzień": dashboard ostatnich 7 dni (mięso / ryby / jajko / zboża). */
  weekly: () => readWithCache<WeeklyData>('/api/weekly'),
};

// ── Weekly dashboard ─────────────────────────────────────────────────

/** Which grains (products from "kasze i zboża") were eaten, and how often. */
export interface WeeklyGrain {
  name: string;
  count: number;
}

export interface WeeklyDay {
  /** YYYY-MM-DD, kid's local (Warsaw) calendar day. */
  date: string;
  meat: number;
  fish: number;
  egg: number;
  grains: WeeklyGrain[];
}

export interface WeeklyData {
  days: WeeklyDay[];
  totals: {
    meat: number;
    fish: number;
    egg: number;
    grains: WeeklyGrain[];
  };
}

// ── Data helpers ──────────────────────────────────────────────────────

export const RATINGS = [
  { v: 1, emoji: '😖', label: 'Nie zjadł' },
  { v: 2, emoji: '😐', label: 'Zjadł niechętnie' },
  { v: 3, emoji: '🙂', label: 'Zjadł' },
  { v: 4, emoji: '🤩', label: 'Zjadł i chciał więcej' },
];

export function ratingMeta(v: number) {
  return RATINGS.find((r) => r.v === v) ?? RATINGS[2];
}

export const CATEGORY_ORDER = ['alergeny', 'warzywa', 'owoce', 'kasze i zboża', 'mięso', 'ryby', 'nabiał', 'inne'];

export const CATEGORIES: Record<string, { label: string; emoji: string }> = {
  'alergeny': { label: 'Alergeny', emoji: '⚠️' },
  'warzywa': { label: 'Warzywa', emoji: '🥕' },
  'owoce': { label: 'Owoce', emoji: '🍎' },
  'kasze i zboża': { label: 'Kasze i zboża', emoji: '🌾' },
  'mięso': { label: 'Mięso', emoji: '🍗' },
  'ryby': { label: 'Ryby', emoji: '🐟' },
  'nabiał': { label: 'Nabiał', emoji: '🥛' },
  'inne': { label: 'Inne', emoji: '✨' },
};

export function categoryLabel(cat: string): string {
  return CATEGORIES[cat]?.label ?? cat;
}

// Emoji resolution: the account's own category first (parents can pick none,
// presets carry one), then the built-in map, then a neutral sparkle.
export function categoryEmoji(cat: string, cats?: Category[]): string {
  return cats?.find((c) => c.name === cat)?.emoji || CATEGORIES[cat]?.emoji || '✨';
}

/** Categories of a food, always at least one (the primary). */
export function foodCategories(f: Food): string[] {
  return f.categories && f.categories.length > 0 ? f.categories : [f.category];
}

// Per-food emoji, falling back to the category emoji.
const FOOD_EMOJI: Record<string, string> = {
  marchewka: '🥕', ziemniak: '🥔', brokuł: '🥦', kalafior: '🥦', dynia: '🎃',
  cukinia: '🥒', batat: '🍠', 'groszek zielony': '🟢', burak: '🌱', pietruszka: '🌿',
  awokado: '🥑',
  jabłko: '🍎', gruszka: '🍐', banan: '🍌', morela: '🍑', brzoskwinia: '🍑',
  śliwka: '🟣', malina: '🍓', borówka: '🫐', mango: '🥭',
  'kasza jaglana': '🌾', 'kaszka ryżowa': '🍚', 'kaszka kukurydziana': '🌽',
  'płatki owsiane': '🥣',
  indyk: '🦃', kurczak: '🍗', cielęcina: '🥩', łosoś: '🐟', dorsz: '🐟',
  'żółtko jaja': '🥚',
  'jogurt naturalny': '🥛', twarożek: '🧀',
  'mleko krowie (do picia)': '🥛',
  'gluten (kasza manna)': '🌾',
  'soja (tofu)': '🍶',
  'orzeszki ziemne': '🥜', migdały: '🌰', 'orzechy laskowe': '🌰',
  'sezam (tahini)': '🌱', 'jajko (całe)': '🥚', krewetki: '🦐',
  'oliwa z oliwek': '🫒', 'olej rzepakowy': '💧', 'siemię lniane': '🌰',
};

export function foodEmoji(name: string, category: string, cats?: Category[]): string {
  return FOOD_EMOJI[name.toLowerCase()] ?? categoryEmoji(category, cats);
}

/** Icon of a food: its own emoji, else the name table, else its category. */
export function foodIcon(f: Food, cats?: Category[]): string {
  return f.emoji || foodEmoji(f.name, f.category, cats);
}

/** Icon of a meal: its own emoji, else a bowl. */
export function mealIcon(m: Meal): string {
  return m.emoji || '🍲';
}

/** Icon of one ingredient of a meal. */
export function mealItemIcon(it: MealItem, cats?: Category[]): string {
  return it.emoji || foodEmoji(it.name, it.category, cats);
}

/** Icon of a meal used as a component. */
export function subMealIcon(s: MealSubMeal): string {
  return s.emoji || '🍲';
}

/**
 * Meal ids that must not be added as a component of `id`: the meal itself and
 * every meal that already contains it (transitively) — adding any of them
 * would close a cycle. The server enforces the same rule, this is just UX.
 */
export function forbiddenComponents(meals: Meal[], id: number): Set<number> {
  const parents = new Map<number, number[]>();
  for (const m of meals) {
    for (const s of m.sub_meals) {
      const list = parents.get(s.meal_id) ?? [];
      list.push(m.id);
      parents.set(s.meal_id, list);
    }
  }
  const out = new Set<number>([id]);
  const stack = [id];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const p of parents.get(cur) ?? []) {
      if (!out.has(p)) {
        out.add(p);
        stack.push(p);
      }
    }
  }
  return out;
}

/**
 * Emoji offered as one-tap picks when setting a food/category/meal icon —
 * the full food-and-drink set, grouped so the grid scans fast: fruits,
 * vegetables, grains & bread, meat, fish & seafood, eggs & dairy, prepared
 * dishes, snacks & sweets, nuts & extras, drinks, then the neutral ones.
 * Anything missing can still be typed into the field itself.
 */
export const EMOJI_PALETTE = [
  // owoce
  '🍎', '🍐', '🍊', '🍋', '🍌', '🍉', '🍇', '🍓', '🫐', '🍈', '🍒', '🍑', '🥭', '🍍', '🥥', '🥝', '🍅',
  // warzywa
  '🥬', '🥒', '🌶️', '🌽', '🥕', '🧄', '🧅', '🥔', '🍠', '🍆', '🥑', '🥦', '🍄', '🎃', '🌱', '🌿', '🍃',
  // zboża, pieczywo, śniadanie
  '🌾', '🥣', '🍚', '🍙', '🍞', '🥖', '🥐', '🥨', '🥯', '🥞', '🧇', '🧈',
  // mięso
  '🥩', '🍖', '🍗', '🦃', '🐔', '🍔', '🌭',
  // ryby i owoce morza
  '🐟', '🦐', '🍤', '🦀', '🦞', '🦑', '🐙',
  // jajka i nabiał
  '🥚', '🍳', '🧀', '🥛', '🍼',
  // gotowe dania i posiłki
  '🍲', '🥘', '🍝', '🍜', '🍛', '🍣', '🥟', '🥗', '🥪', '🌯', '🌮', '🥙', '🫕', '🍕',
  // przekąski i słodycze
  '🍿', '🍩', '🍪', '🧁', '🍰', '🎂', '🥧', '🍮', '🍦', '🍭', '🍬', '🍫', '🍯',
  // orzechy, nasiona, dodatki
  '🥜', '🌰', '🫘', '🫒', '🧂', '🥫',
  // napoje
  '💧', '🧃', '🥤', '🧋', '☕', '🍵',
  // uniwersalne
  '✨', '🍽️', '🥄', '🍴', '🥡', '🧺',
];

// <input type="datetime-local"> talks local wall-clock time ("2026-10-13T14:30"),
// which is what the parent sees on their own phone.
export function localInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Order for the group list: the account's own category order when known,
// otherwise the built-in order with unknown names sorted alphabetically after.
export function sortCategories(list: string[], order?: string[]): string[] {
  const rank = order ?? CATEGORY_ORDER;
  const known = rank.filter((c) => list.includes(c));
  const other = list.filter((c) => !rank.includes(c)).sort();
  return [...known, ...other];
}

export function progressPct(tries: number, target: number): number {
  if (target <= 0) return 0;
  return Math.min(100, Math.round((tries / target) * 100));
}

// normalize strips Polish diacritics for tolerant matching: "wolowina" →
// "wołowina", "smietana" → "śmietana". Uses NFD decomposition for accent
// marks plus an explicit map for ł (which NFD does not decompose).
export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

// ── Status logic ────────────────────────────────────────────────────────
// The key rule: if the LAST try was green (rating >= 3 — the kid ate it),
// the food is considered OK even before reaching the 15-try target — we can
// stop focusing on it. A recent refusal (rating 1-2) means "come back to it".

export type FoodStatus = 'new' | 'revisit' | 'progress' | 'ok';

export function foodStatus(f: Pick<Food, 'tries' | 'target' | 'last_rating'>): FoodStatus {
  if (f.tries <= 0) return 'new';
  if (f.tries < f.target && f.last_rating >= 1 && f.last_rating <= 2) return 'revisit';
  if (f.tries >= f.target || f.last_rating >= 3) return 'ok';
  return 'progress';
}

/** Same status rules as a food, applied to a meal's own try counter. */
export function mealStatus(m: Meal): FoodStatus {
  return foodStatus(m);
}

export const STATUS_META: Record<FoodStatus, { label: string; cls: string }> = {
  new: { label: '🧪 NOWE', cls: 'st-new' },
  revisit: { label: '⬅ wróć', cls: 'st-revisit' },
  progress: { label: 'w próbie', cls: 'st-progress' },
  ok: { label: '✓ OK', cls: 'st-ok' },
};

// Priority for the "Priorytet" sorting — what to try next:
// 0 = nowe (never tried), 1 = ostatnio nie zjadł (revisit), 2 = w próbie, 3 = OK
const TIER: Record<FoodStatus, number> = { new: 0, revisit: 1, progress: 2, ok: 3 };
export function priorityTier(f: Food): number {
  return TIER[foodStatus(f)];
}

export type SortMode = 'priorytet' | 'zalegle' | 'kategorie' | 'az';

/**
 * "Zaległe": foods split into never-tried and already-tried. The tried list
 * is ordered by how old the last try is — oldest first, so the top rows are
 * the ones the kid has not seen for the longest time.
 */
export function overdueBuckets(foods: Food[]): { untried: Food[]; tried: Food[] } {
  const untried: Food[] = [];
  const tried: Food[] = [];
  for (const f of foods) (f.tries > 0 ? tried : untried).push(f);
  untried.sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  tried.sort((a, b) => {
    const ta = a.last_tried_at ? Date.parse(a.last_tried_at) : 0;
    const tb = b.last_tried_at ? Date.parse(b.last_tried_at) : 0;
    return ta - tb || a.name.localeCompare(b.name, 'pl');
  });
  return { untried, tried };
}

/** Coarse "how long ago" label for a try: "dziś", "wczoraj", "12 dni temu". */
export function triedAgo(iso: string): string {
  const d = new Date(iso);
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = Math.round((today - day) / 86_400_000);
  if (days <= 0) return 'dziś';
  if (days === 1) return 'wczoraj';
  if (days < 31) return `${days} dni temu`;
  return `${Math.floor(days / 30)} mies. temu`;
}

export function sortFoods(foods: Food[], mode: SortMode, order?: string[]): { groups?: [string, Food[]][]; list?: Food[] } {
  if (mode === 'priorytet') {
    const list = [...foods].sort((a, b) => {
      const t = priorityTier(a) - priorityTier(b);
      if (t !== 0) return t;
      const ci = CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category);
      return (ci || a.name.localeCompare(b.name, 'pl'));
    });
    return { list };
  }
  if (mode === 'zalegle') {
    // Rendered by FoodsPage through overdueBuckets.
    return {};
  }
  if (mode === 'az') {
    return { list: [...foods].sort((a, b) => a.name.localeCompare(b.name, 'pl')) };
  }
  // kategorie — a food in several categories shows up under each of them
  const lists: Record<string, Food[]> = {};
  for (const f of foods) for (const c of foodCategories(f)) (lists[c] ||= []).push(f);
  for (const l of Object.values(lists)) l.sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  const groups = sortCategories(Object.keys(lists), order).map((c) => [c, lists[c]] as [string, Food[]]);
  return { groups };
}

export function fmtDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric' });
}
export function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit' })} ${d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}`;
}