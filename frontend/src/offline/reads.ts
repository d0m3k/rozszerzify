// Offline-aware reads.
//
// Every GET goes to the network first. When the request never reached the
// server (NetworkError), the last good response for that path is served from
// IndexedDB and the queued mutations are overlaid on top, so the screens show
// "what the parent did" rather than "what the server knew before the phone
// lost signal".
//
// If the server answered (even with an error) the cache is NOT used: a 401 or
// a 500 must stay visible, not be papered over with stale data.

import type { Food, LogEntry, Meal, RecentLogEntry, Stats } from '../api';
import { idbGet, idbSet } from './idb';
import { NetworkError, http } from './http';
import {
  applyPendingToFoodLog,
  applyPendingToFoods,
  applyPendingToMealLog,
  applyPendingToMeals,
  applyPendingToRecent,
  applyPendingToStats,
} from './overlay';
import { pendingOps } from './queue';

interface Snapshot<T> {
  at: number;
  data: T;
}

interface ReadResult<T> {
  data: T;
  fromCache: boolean;
}

function cacheUser(): string {
  try {
    const raw = localStorage.getItem('rozszerzify_auth');
    if (raw) {
      const parsed = JSON.parse(raw) as { userId?: number };
      if (typeof parsed.userId === 'number') return String(parsed.userId);
    }
  } catch {
    /* ignore */
  }
  return 'anon';
}

function snapshotKey(path: string): string {
  return `cache:${cacheUser()}:${path}`;
}

export async function saveSnapshot(path: string, data: unknown): Promise<void> {
  // Paged reads ("Pokaż starsze") would create one key per offset; only the
  // first page is worth keeping, the rest is refetched when online anyway.
  if (/[?&]offset=[1-9]/.test(path)) return;
  // The response already carries the account, and the key is namespaced by
  // user id: switching accounts on one phone cannot show the other baby's data.
  await idbSet(snapshotKey(path), { at: Date.now(), data } satisfies Snapshot<unknown>);
}

async function loadSnapshot<T>(path: string): Promise<T | null> {
  const hit = await idbGet<Snapshot<T>>(snapshotKey(path));
  return hit ? hit.data : null;
}

async function readThrough<T>(path: string): Promise<ReadResult<T>> {
  try {
    const data = await http<T>(path);
    void saveSnapshot(path, data);
    return { data, fromCache: false };
  } catch (err) {
    if (!(err instanceof NetworkError)) throw err;
    const cached = await loadSnapshot<T>(path);
    if (cached === null) throw err;
    return { data: cached, fromCache: true };
  }
}

/** Cache-only read used to expand meals for the overlay. */
async function cachedFoods(): Promise<Food[]> {
  return (await loadSnapshot<Food[]>('/api/foods')) ?? [];
}

async function cachedMeals(): Promise<Meal[]> {
  return (await loadSnapshot<Meal[]>('/api/meals')) ?? [];
}

export async function readFoods(): Promise<Food[]> {
  const { data, fromCache } = await readThrough<Food[]>('/api/foods');
  if (!fromCache) return data;
  const ops = await pendingOps();
  if (ops.length === 0) return data;
  return applyPendingToFoods(data, await cachedMeals(), ops);
}

export async function readMeals(): Promise<Meal[]> {
  const { data, fromCache } = await readThrough<Meal[]>('/api/meals');
  if (!fromCache) return data;
  const ops = await pendingOps();
  if (ops.length === 0) return data;
  return applyPendingToMeals(data, ops);
}

export async function readStats(): Promise<Stats> {
  const { data, fromCache } = await readThrough<Stats>('/api/stats');
  if (!fromCache) return data;
  const ops = await pendingOps();
  if (ops.length === 0) return data;
  return applyPendingToStats(data, applyPendingToFoods(await cachedFoods(), await cachedMeals(), ops));
}

export async function readFoodLog(foodId: number): Promise<LogEntry[]> {
  const { data, fromCache } = await readThrough<LogEntry[]>(`/api/foods/${foodId}/log`);
  if (!fromCache) return data;
  const ops = await pendingOps();
  if (ops.length === 0) return data;
  return applyPendingToFoodLog(data, foodId, ops);
}

export async function readMealLog(mealId: number): Promise<LogEntry[]> {
  const { data, fromCache } = await readThrough<LogEntry[]>(`/api/meals/${mealId}/log`);
  if (!fromCache) return data;
  const ops = await pendingOps();
  if (ops.length === 0) return data;
  return applyPendingToMealLog(data, mealId, ops);
}

export async function readRecentLog(limit: number, offset: number): Promise<RecentLogEntry[]> {
  const { data, fromCache } = await readThrough<RecentLogEntry[]>(`/api/log?limit=${limit}&offset=${offset}`);
  // Only the first page is overlaid: the synthetic rows belong at the top and
  // would otherwise be duplicated on every "Pokaż starsze" page.
  if (!fromCache || offset > 0) return data;
  const ops = await pendingOps();
  if (ops.length === 0) return data;
  return applyPendingToRecent(data, await cachedFoods(), await cachedMeals(), ops);
}

/** Cache-backed read without an overlay (categories: labels for the icons). */
export async function readWithCache<T>(path: string): Promise<T> {
  const { data } = await readThrough<T>(path);
  return data;
}

/** Reads that are fine to keep online-only (small, never needed offline). */
export async function readRanking<T>(): Promise<T> {
  const { data } = await readThrough<T>('/api/ranking');
  return data;
}
