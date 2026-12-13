// Persistent queue of mutations recorded while offline.
//
// The camera-free workflow of this app is: baby eats, parent taps +1. That
// tap happens in kitchens, parks and basements — often with no signal. So a
// tap must never be lost and must never be silently doubled, which is what
// this module guarantees:
//
//   * every op is written to IndexedDB before the UI is updated;
//   * the queue is namespaced per account, so two children (or two parents)
//     on one phone never replay each other's taps;
//   * ops are replayed in order, with the op id sent as an idempotency key so
//     a retry after a timeout cannot record the same try twice;
//   * network failures back off and keep the op; only a real server refusal
//     (400/404/409...) drops it, and that is reported to the user.

import { idbDel, idbGet, idbSet } from './idb';
import { ApiError, NetworkError, authToken, http } from './http';
import { setOfflineStatus, offlineStatus } from './status';

export type OpKind =
  | 'try-food'
  | 'try-meal'
  | 'log-update'
  | 'log-delete'
  | 'meal-log-update'
  | 'meal-log-delete';

export interface QueuedOp {
  /** Also the idempotency key handed to the server. */
  id: string;
  kind: OpKind;
  path: string;
  method: 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  createdAt: number;
  attempts: number;
  /** Don't retry before this timestamp (exponential backoff). */
  nextAttemptAt: number;
  lastError?: string;
  // ── local echo data: lets the UI show the tap before it is sent ──
  foodId?: number;
  mealId?: number;
  mealName?: string;
  logId?: number;
  rating?: number;
  prevRating?: number;
  note?: string;
  triedAt?: string;
  /** Products of the serving after a "fix this serving" edit (meals only). */
  items?: number[];
  /** Products served alongside that meal (dodatki) — outside the recipe. */
  extras?: number[];
}

const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 60_000;
const REQUEST_TIMEOUT_MS = 20_000;

// ── storage helpers ────────────────────────────────────────────────────

function readAuthUserId(): number | null {
  try {
    const raw = localStorage.getItem('rozszerzify_auth');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { userId?: number };
    return typeof parsed.userId === 'number' ? parsed.userId : null;
  } catch {
    return null;
  }
}

function queueKey(): string | null {
  const uid = readAuthUserId();
  return uid === null ? null : `queue:${uid}`;
}

// Read-modify-write on a single array key: two taps in the same second must
// not overwrite each other, so all queue mutations go through one chain.
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
}

function newId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Id for a mutation that has not been queued yet (see api.ts mutate()). */
export function newOpId(): string {
  return newId();
}

async function readOps(): Promise<QueuedOp[]> {
  const key = queueKey();
  if (!key) return [];
  const ops = await idbGet<QueuedOp[]>(key);
  return Array.isArray(ops) ? ops : [];
}

async function writeOps(ops: QueuedOp[]): Promise<void> {
  const key = queueKey();
  if (!key) return;
  await idbSet(key, ops);
  setOfflineStatus({ pending: ops.length });
}

/** Public read used by the read-side overlay (sorted oldest first). */
export function pendingOps(): Promise<QueuedOp[]> {
  return serial(async () => (await readOps()).slice().sort((a, b) => a.createdAt - b.createdAt));
}

export async function refreshPendingCount(): Promise<void> {
  const ops = await pendingOps();
  setOfflineStatus({ pending: ops.length });
}

export async function clearQueue(): Promise<void> {
  const key = queueKey();
  if (!key) return;
  await serial(async () => {
    await idbDel(key);
    setOfflineStatus({ pending: 0 });
  });
}

// ── enqueue ────────────────────────────────────────────────────────────

export type NewOp = Omit<QueuedOp, 'id' | 'createdAt' | 'attempts' | 'nextAttemptAt'>;

export async function enqueue(op: NewOp): Promise<QueuedOp | null> {
  return enqueuePrepared({
    ...op,
    id: newId(),
    createdAt: Date.now(),
    attempts: 0,
    nextAttemptAt: 0,
  });
}

/**
 * Park an op that was already prepared (and whose id was already sent as an
 * idempotency key on a direct attempt that timed out). Reusing the id is what
 * keeps that ambiguous retry from recording the try twice.
 */
export async function enqueuePrepared(full: QueuedOp): Promise<QueuedOp | null> {
  const key = queueKey();
  if (!key) return null;
  return serial(async () => {
    const ops = await readOps();
    if (!ops.some((o) => o.id === full.id)) ops.push(full);
    await writeOps(ops);
    return full;
  });
}

// ── drains ─────────────────────────────────────────────────────────────

export interface FlushResult {
  sent: number;
  remaining: number;
  problems: string[];
}

let inflight: Promise<FlushResult> | null = null;

/**
 * Send everything that is due. Safe to call from anywhere and as often as
 * wanted: concurrent calls share one run, and ops are never sent twice.
 */
export function flushQueue(): Promise<FlushResult> {
  if (inflight) return inflight;
  inflight = doFlush().finally(() => {
    inflight = null;
  });
  return inflight;
}

function describe(op: QueuedOp): string {
  switch (op.kind) {
    case 'try-food':
      return `+1 produktu #${op.foodId}`;
    case 'try-meal':
      return `+1 dania #${op.mealId}`;
    case 'log-delete':
      return `usunięcie próby produktu #${op.foodId}`;
    case 'meal-log-delete':
      return `usunięcie próby dania #${op.mealId}`;
    case 'log-update':
      return `poprawa próby produktu #${op.foodId}`;
    case 'meal-log-update':
      return `poprawa próby dania #${op.mealId}`;
    default:
      return 'zmiana';
  }
}

/** 404 on an edit/delete means the entry is already gone — the goal is met. */
function isAlreadyApplied(op: QueuedOp, err: unknown): boolean {
  if (!(err instanceof ApiError) || err.status !== 404) return false;
  return (
    op.kind === 'log-delete' ||
    op.kind === 'meal-log-delete' ||
    op.kind === 'log-update' ||
    op.kind === 'meal-log-update'
  );
}

async function send(op: QueuedOp): Promise<void> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    : null;
  try {
    await http(op.path, {
      method: op.method,
      body: op.body === undefined ? undefined : JSON.stringify(op.body),
      headers: { 'X-Idempotency-Key': op.id },
      signal: controller?.signal,
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function backoffMs(attempts: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1));
}

async function doFlush(): Promise<FlushResult> {
  const result: FlushResult = { sent: 0, remaining: 0, problems: [] };
  if (!authToken() || queueKey() === null) return result;

  let ops = await pendingOps();
  if (ops.length === 0) {
    setOfflineStatus({ pending: 0 });
    return result;
  }

  setOfflineStatus({ flushing: true });
  let sent = 0;
  const problems: string[] = [];

  try {
    for (const op of ops) {
      if (op.nextAttemptAt > Date.now()) continue;
      try {
        await send(op);
        sent += 1;
        await serial(async () => {
          await writeOps((await readOps()).filter((o) => o.id !== op.id));
        });
      } catch (err) {
        const offline = err instanceof NetworkError || (err as Error)?.name === 'AbortError';
        if (offline) {
          // Still no usable network: keep the op and let backoff grow.
          await serial(async () => {
            const list = await readOps();
            const attempts = (list.find((o) => o.id === op.id)?.attempts ?? 0) + 1;
            await writeOps(
              list.map((o) =>
                o.id === op.id
                  ? { ...o, attempts, nextAttemptAt: Date.now() + backoffMs(attempts), lastError: 'offline' }
                  : o,
              ),
            );
          });
          setOfflineStatus({ online: false });
          break;
        }
        if (err instanceof ApiError && err.status === 401) {
          // Token expired / wrong account: stop, keep the ops for later.
          break;
        }
        if (isAlreadyApplied(op, err)) {
          sent += 1;
          await serial(async () => {
            await writeOps((await readOps()).filter((o) => o.id !== op.id));
          });
          continue;
        }
        // The server rejected the op itself (validation, deleted food, cycle…).
        // Retrying forever would block every following op, so drop it loudly.
        problems.push(`${describe(op)}: ${(err as Error).message}`);
        await serial(async () => {
          await writeOps((await readOps()).filter((o) => o.id !== op.id));
        });
      }
    }
  } finally {
    ops = await pendingOps();
    result.sent = sent;
    result.remaining = ops.length;
    result.problems = problems;
    setOfflineStatus({
      pending: ops.length,
      flushing: false,
      // Never asserted positively here: navigator.onLine stays true on a dead
      // link. Only a successful send (or the browser's `online` event) may
      // flip this back to reachable.
      ...(sent > 0 ? { online: true } : {}),
      lastSentAt: sent > 0 ? Date.now() : offlineStatus().lastSentAt,
      problems,
    });
  }
  return result;
}

// ── bootstrap ──────────────────────────────────────────────────────────

export type FlushListener = (r: FlushResult) => void;
const flushListeners = new Set<FlushListener>();

/** Called once after a drain that actually sent something (App refreshes). */
export function onFlushed(fn: FlushListener): () => void {
  flushListeners.add(fn);
  return () => flushListeners.delete(fn);
}

let started = false;

/**
 * Wire the queue to the browser: drain on start, when the connection comes
 * back, when the app is brought to the foreground, and every 20 s while
 * something is waiting. Idempotent.
 */
export function initOffline(): void {
  if (started) return;
  started = true;

  setOfflineStatus({ online: typeof navigator === 'undefined' ? true : navigator.onLine !== false });

  const drain = () => {
    flushQueue().then((r) => {
      if (r.sent > 0 || r.problems.length > 0) {
        for (const fn of flushListeners) fn(r);
      }
    }).catch(() => undefined);
  };

  window.addEventListener('online', () => {
    setOfflineStatus({ online: true });
    drain();
  });
  window.addEventListener('offline', () => setOfflineStatus({ online: false }));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') drain();
  });
  window.setInterval(() => {
    const s = offlineStatus();
    if (s.pending > 0 && !s.flushing) drain();
  }, 20_000);

  refreshPendingCount().catch(() => undefined);
  drain();
}

/** Send now, ignoring backoff (the "Wyślij teraz" button). */
export async function retryNow(): Promise<FlushResult> {
  await serial(async () => {
    const list = await readOps();
    await writeOps(list.map((o) => ({ ...o, nextAttemptAt: 0 })));
  });
  const result = await flushQueue();
  if (result.sent > 0 || result.problems.length > 0) {
    for (const fn of flushListeners) fn(result);
  }
  return result;
}
