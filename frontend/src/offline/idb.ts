// Tiny key/value store on top of IndexedDB, with a localStorage fallback.
//
// The app needs somewhere to keep (a) the last good copy of every API
// response, so the phone can still show food and meal lists with no signal,
// and (b) the queue of taps recorded while offline. Both are small JSON
// documents: a handful of keys, no queries, no indexes. IndexedDB is the
// right home (megabytes, survives eviction better than localStorage, and it
// is not blocked by the 5 MB localStorage cap), but private-mode WebViews
// refuse to open it — so every failure degrades to localStorage and, if that
// is blocked too, to memory. Nothing in the offline layer may throw because
// storage is unavailable; it must simply stop persisting.

const DB_NAME = 'rozszerzify-offline';
const DB_VERSION = 1;
const STORE = 'kv';
const LS_PREFIX = 'rzoff:';

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDB(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => {
      const db = req.result;
      // A newer tab can ask for a version bump; let it through instead of
      // pinning this one forever.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

// Keys that could not be persisted (no IndexedDB, no localStorage) still need
// to work for the lifetime of the tab, otherwise a single tap offline would
// vanish from the queue before it ever reached the network.
const memory = new Map<string, unknown>();

function lsGet<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    return raw === null ? null : (JSON.parse(raw) as T);
  } catch {
    return null;
  }
}

function lsSet(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function lsDel(key: string): void {
  try {
    localStorage.removeItem(LS_PREFIX + key);
  } catch {
    /* ignore */
  }
}

export async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openDB();
  if (!db) {
    if (memory.has(key)) return memory.get(key) as T;
    return lsGet<T>(key);
  }
  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? lsGet<T>(key));
      req.onerror = () => resolve(lsGet<T>(key));
    } catch {
      resolve(lsGet<T>(key));
    }
  });
}

export async function idbSet(key: string, value: unknown): Promise<void> {
  memory.set(key, value);
  const db = await openDB();
  if (!db) {
    lsSet(key, value);
    return;
  }
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => {
        lsSet(key, value);
        resolve();
      };
      tx.onabort = () => {
        lsSet(key, value);
        resolve();
      };
    } catch {
      lsSet(key, value);
      resolve();
    }
  });
}

export async function idbDel(key: string): Promise<void> {
  memory.delete(key);
  lsDel(key);
  const db = await openDB();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}
