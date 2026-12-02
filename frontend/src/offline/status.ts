// Small observable for the offline UI (badge in the top bar, "sent" toasts).
// Kept apart from the queue so components never import IndexedDB code paths.

import { useEffect, useState } from 'preact/hooks';

export interface OfflineStatus {
  /** navigator.onLine — a hint, not a guarantee (captive portals lie). */
  online: boolean;
  /** Mutations waiting in the queue (this account only). */
  pending: number;
  /** A queue drain is in progress. */
  flushing: boolean;
  /** Timestamp of the last successful drain, 0 when it never ran. */
  lastSentAt: number;
  /** Human-readable list of ops the server rejected for good. */
  problems: string[];
}

const initial: OfflineStatus = {
  online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  pending: 0,
  flushing: false,
  lastSentAt: 0,
  problems: [],
};

let state: OfflineStatus = initial;
const listeners = new Set<(s: OfflineStatus) => void>();

export function offlineStatus(): OfflineStatus {
  return state;
}

export function setOfflineStatus(patch: Partial<OfflineStatus>): void {
  const next = { ...state, ...patch };
  const same =
    next.online === state.online &&
    next.pending === state.pending &&
    next.flushing === state.flushing &&
    next.lastSentAt === state.lastSentAt &&
    next.problems.length === state.problems.length &&
    next.problems.every((p, i) => p === state.problems[i]);
  state = next;
  if (!same) for (const fn of listeners) fn(state);
}

export function subscribeOffline(fn: (s: OfflineStatus) => void): () => void {
  listeners.add(fn);
  fn(state);
  return () => listeners.delete(fn);
}

export function useOfflineStatus(): OfflineStatus {
  const [snap, setSnap] = useState(state);
  useEffect(() => subscribeOffline(setSnap), []);
  return snap;
}
