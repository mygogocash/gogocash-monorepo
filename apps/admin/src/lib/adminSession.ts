/**
 * Admin session held in memory, backed by the API's httpOnly refresh cookie.
 *
 * Phase 0 of the Expo migration (docs/admin-expo-migration-plan.md). Replaces
 * the NextAuth + BFF pair, which cannot exist on Expo because Expo has no
 * server runtime.
 *
 * The security property the BFF provided — "the Nest admin JWT is never
 * persisted anywhere JavaScript can read it" — is preserved, not traded away:
 *
 * - The refresh token lives ONLY in `admin_refresh_token`, which is httpOnly,
 *   secure, SameSite=Strict and path-scoped to `/admin/session`. JS cannot read
 *   it, and the browser will not attach it to ordinary admin API calls.
 * - The access token lives ONLY in this module's closure. Never localStorage,
 *   never sessionStorage, never a cookie. A page reload drops it and the app
 *   silently re-refreshes.
 *
 * Deliberately NOT exported: the raw token variable. Callers get
 * `withAccessToken()` so there is one code path that can attach it.
 */

const REFRESH_PATH = "/admin/session/refresh";
const LOGOUT_PATH = "/admin/session/logout";
const REFRESH_LOCK_NAME = "gogocash.admin.refresh-cookie.v1";

/** Renew this many seconds before expiry so an in-flight request never 401s. */
const RENEW_SKEW_SECONDS = 60;

type SessionState = {
  accessToken: string | null;
  /** Epoch ms at which the access token should be treated as expired. */
  expiresAt: number | null;
};

const state: SessionState = { accessToken: null, expiresAt: null };

/** In-flight refresh, so N concurrent 401s produce ONE network call. */
let inFlightRefresh: Promise<string | null> | null = null;

async function withCrossTabRefreshLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks) return task();
  return locks.request(REFRESH_LOCK_NAME, { mode: "exclusive" }, task);
}

export type AdminSessionListener = (signedIn: boolean) => void;
const listeners = new Set<AdminSessionListener>();

function emit(signedIn: boolean): void {
  for (const listener of listeners) {
    try {
      listener(signedIn);
    } catch {
      // A broken subscriber must not break session handling.
    }
  }
}

export function onAdminSessionChange(
  listener: AdminSessionListener,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setAccessToken(token: string, expiresInSeconds: number): void {
  state.accessToken = token;
  const ttl = Number.isFinite(expiresInSeconds) ? expiresInSeconds : 0;
  state.expiresAt = Date.now() + Math.max(0, ttl - RENEW_SKEW_SECONDS) * 1000;
  emit(true);
}

export function clearAccessToken(): void {
  const had = state.accessToken !== null;
  state.accessToken = null;
  state.expiresAt = null;
  if (had) emit(false);
}

/** True when a token is present AND not inside the renewal skew window. */
export function hasFreshAccessToken(now: number = Date.now()): boolean {
  return state.accessToken !== null && state.expiresAt !== null
    ? state.expiresAt > now
    : false;
}

/**
 * Exchange the httpOnly refresh cookie for a new access token.
 *
 * `credentials: "include"` is required: admin and API are different ORIGINS
 * (admin.gogocash.co vs api.gogocash.co) even though they are the same SITE,
 * so the cookie is only attached when the request opts in. The API additionally
 * origin-gates this route — see admin-session.controller.ts — because
 * SameSite=Strict does not separate the customer app from admin.
 *
 * Concurrent callers share one request. Returns null when the session is gone.
 */
export async function refreshAccessToken(
  apiBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  if (inFlightRefresh) return inFlightRefresh;

  inFlightRefresh = withCrossTabRefreshLock(async () => {
    try {
      const response = await fetchImpl(`${apiBaseUrl}${REFRESH_PATH}`, {
        method: "POST",
        credentials: "include",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        // 401 means the cookie is spent — the API has already cleared it.
        // Any other status is likely transient (the API reads Mongo here), so
        // do NOT destroy a possibly-valid session over a 500.
        if (response.status === 401 || response.status === 403) {
          clearAccessToken();
        }
        return null;
      }
      const body = (await response.json()) as {
        token?: unknown;
        expires_in?: unknown;
      };
      if (typeof body.token !== "string" || !body.token) {
        clearAccessToken();
        return null;
      }
      const expiresIn =
        typeof body.expires_in === "number" ? body.expires_in : 0;
      setAccessToken(body.token, expiresIn);
      return body.token;
    } catch {
      // Network failure is not proof of a dead session.
      return null;
    } finally {
      inFlightRefresh = null;
    }
  });

  return inFlightRefresh;
}

/**
 * Resolve a usable access token, refreshing first when the current one is
 * missing or inside the skew window. Returns null when signed out.
 */
export async function getAccessToken(
  apiBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  if (hasFreshAccessToken()) return state.accessToken;
  return refreshAccessToken(apiBaseUrl, fetchImpl);
}

/** Attach `Authorization` to `headers` when a token is available. */
export async function withAccessToken(
  headers: Record<string, string>,
  apiBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, string>> {
  const token = await getAccessToken(apiBaseUrl, fetchImpl);
  if (!token) return headers;
  return { ...headers, Authorization: `Bearer ${token}` };
}

/**
 * End the session for THIS browser. The API revokes the refresh chain before
 * clearing its cookie. A failed response leaves local state intact so the
 * operator can retry; displaying signed-out while a copied refresh token may
 * remain live would be a false security boundary.
 */
export async function logoutAdminSession(
  apiBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const response = await fetchImpl(`${apiBaseUrl}${LOGOUT_PATH}`, {
    method: "POST",
    credentials: "include",
    headers: { Accept: "application/json" },
  });
  if (!response.ok && response.status !== 401) {
    throw new Error("Sign-out could not revoke this browser session.");
  }
  clearAccessToken();
}

/** Test-only reset. Not for application code. */
export function __resetAdminSessionForTests(): void {
  state.accessToken = null;
  state.expiresAt = null;
  inFlightRefresh = null;
  listeners.clear();
}
