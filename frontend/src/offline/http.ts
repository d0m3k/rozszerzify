// Low-level HTTP used by both the online API client and the offline queue.
//
// The important distinction here is "the server said no" (ApiError, with a
// status) versus "we never reached the server" (NetworkError). Only the
// second one is allowed to fall back to cached data or to be parked in the
// offline queue — a 400 must never be retried forever.

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export class NetworkError extends Error {
  constructor(message = 'Brak połączenia z internetem') {
    super(message);
    this.name = 'NetworkError';
  }
}

export interface RequestOptions {
  method?: string;
  body?: BodyInit | null;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export function authToken(): string | null {
  try {
    return localStorage.getItem('raz_token');
  } catch {
    return null;
  }
}

export async function http<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { ...opts.headers };
  const token = authToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (opts.body !== undefined && opts.body !== null && !(opts.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method || 'GET',
      headers,
      body: opts.body,
      signal: opts.signal,
    });
  } catch (err) {
    // fetch rejects for offline, DNS failures, CORS and aborts. Aborts are
    // the caller's own doing and must stay aborts.
    if ((err as Error)?.name === 'AbortError') throw err;
    throw new NetworkError();
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    if (res.status === 401) {
      try {
        localStorage.removeItem('raz_token');
      } catch {
        /* ignore */
      }
    }
    throw new ApiError((body && body.error) || res.statusText || 'Wystąpił błąd', res.status);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** True when the request never reached the server (offline / flaky network). */
export function isOfflineError(err: unknown): boolean {
  return err instanceof NetworkError;
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return 'Wystąpił błąd';
}
