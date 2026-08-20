/**
 * Admin API client for the Expo admin app.
 *
 * Reimplements — rather than imports — the refresh discipline from
 * `apps/app/src/api/client.ts`. That file is entangled with the customer
 * session (Firebase / LINE / Google / Telegram provider teardown, PDPA consent
 * headers, PostHog identity headers, a 428 legal gate). Metro would bundle
 * those provider SDKs into an admin app, and the customer headers must never be
 * sent from an operator's phone: they bind the device to a customer person
 * profile and push an operator identifier into a PDPA-scoped pipeline.
 *
 * What IS copied is the hard-won concurrency shape:
 *   - one in-flight refresh, keyed on the token that failed
 *   - commit through a compare-and-set, so a stale rotation cannot win
 *   - retry the original request exactly once
 *
 * Two deltas from the customer client, both load-bearing:
 *   - path is /admin/session/native/refresh, not /auth/refresh
 *   - the REQUEST body key is `refreshToken` (camelCase, per
 *     AdminNativeRefreshDto). The RESPONSE shape already matches.
 */

import type {
  AdminSession,
  AdminSessionStore,
} from "@admin/auth/adminSessionStore";
import {
  type AdminIdentity,
  sharedAdminIdentityUpdates,
} from "@admin/auth/adminIdentityUpdates";
import {
  type AdminCountrySet,
  type AdminGeoScope,
  parseAdminCountrySet,
  parseAdminGeoScope,
} from "@admin/auth/adminGeoScope";

const LOGIN_PATH = "/admin/session/native/login";
const REFRESH_PATH = "/admin/session/native/refresh";
const LOGOUT_PATH = "/admin/session/native/logout";
const REFRESH_UNAVAILABLE_CODE = "ADMIN_SESSION_REFRESH_UNAVAILABLE";

/**
 * Renew this far before expiry. The customer client is reactive-only, which is
 * fine for its 1-day token; the admin access token lives 15 minutes, so waiting
 * for a 401 means an operator eats a failed round trip on essentially every
 * screen after any pause.
 */
export const RENEW_SKEW_MS = 60_000;

export class AdminApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "AdminApiError";
    this.status = status;
    this.code = code;
  }
}

export type AdminLoginResult = AdminSession & {
  scope: AdminGeoScope;
  countrySet: AdminCountrySet;
};

export type AdminApiClient = {
  login(email: string, password: string): Promise<AdminLoginResult>;
  request<T>(
    path: string,
    init?: RequestInit,
    expectedAdminId?: string,
  ): Promise<T>;
  logout(): Promise<void>;
};

type Deps = {
  baseUrl: string;
  store: AdminSessionStore;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Identity only. Tokens never cross into React state. */
  notifyIdentity?: (identity: AdminIdentity | null) => void;
};

type TokenResponse = {
  token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  writes_enabled?: unknown;
  admin?: {
    _id?: unknown;
    role?: unknown;
    scope?: unknown;
    countrySet?: unknown;
  };
};

type ErrorResponse = { code?: unknown };

function sessionIdentity(
  session: Pick<AdminSession, "_id" | "role" | "writes_enabled">,
  previous?: AdminIdentity | null,
): AdminIdentity {
  return {
    _id: session._id,
    role: session.role,
    writesEnabled: session.writes_enabled === true,
    ...(previous?.scope ? { scope: previous.scope } : {}),
    ...(previous?.countrySet !== undefined
      ? { countrySet: previous.countrySet }
      : {}),
  };
}

function identityFromLogin(
  body: TokenResponse,
  session: Pick<AdminSession, "_id" | "role" | "writes_enabled">,
): AdminIdentity {
  return {
    _id: session._id,
    role: session.role,
    writesEnabled: session.writes_enabled === true,
    scope: parseAdminGeoScope(body.admin?.scope),
    countrySet: parseAdminCountrySet(body.admin?.countrySet),
  };
}

async function responseErrorCode(
  response: Response,
): Promise<string | undefined> {
  try {
    const body = (await response.json()) as ErrorResponse;
    return typeof body?.code === "string" && body.code.trim()
      ? body.code
      : undefined;
  } catch {
    return undefined;
  }
}

function toSession(body: TokenResponse, now: number): AdminSession | null {
  if (typeof body.token !== "string" || !body.token) return null;
  if (typeof body.refresh_token !== "string" || !body.refresh_token)
    return null;
  const ttl = typeof body.expires_in === "number" ? body.expires_in : 0;
  return {
    access_token: body.token,
    refresh_token: body.refresh_token,
    access_expires_at: now + Math.max(0, ttl * 1000 - RENEW_SKEW_MS),
    _id: String(body.admin?._id ?? ""),
    role: String(body.admin?.role ?? ""),
    // Strictly `=== true`. Absent, "true", or 1 all mean NO: a client that
    // never heard an explicit yes does not write.
    writes_enabled: body.writes_enabled === true,
  };
}

export function createAdminApiClient(deps: Deps): AdminApiClient {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? (() => Date.now());
  const base = deps.baseUrl.replace(/\/+$/, "");
  const notifyIdentity =
    deps.notifyIdentity ?? sharedAdminIdentityUpdates.publish;
  let lastIdentity: AdminIdentity | null = null;
  const emitIdentity = (identity: AdminIdentity | null): void => {
    lastIdentity = identity;
    try {
      notifyIdentity(identity);
    } catch {
      // A view listener cannot turn a successful auth operation into a failed
      // login/refresh or prevent a local logout.
    }
  };

  const inFlightByAccessToken = new Map<string, Promise<AdminSession | null>>();
  let logoutInFlight: Promise<void> | null = null;

  async function denyWritesIfSessionMatches(
    failed: AdminSession,
  ): Promise<boolean> {
    const denied = { ...failed, writes_enabled: false };
    const committed = await deps.store.replaceIfAccessTokenMatches(
      failed.access_token,
      denied,
    );
    if (committed) emitIdentity(sessionIdentity(denied, lastIdentity));
    return committed;
  }

  function refreshUnavailable(): AdminApiError {
    return new AdminApiError(
      503,
      "Session refresh is temporarily unavailable.",
      REFRESH_UNAVAILABLE_CODE,
    );
  }

  async function handleTransientRefreshFailure(
    failed: AdminSession,
  ): Promise<AdminSession | null> {
    try {
      const denied = await denyWritesIfSessionMatches(failed);
      if (!denied) {
        // A newer login/rotation won while this request was in flight. Use it;
        // never downgrade or overwrite it on the strength of an old failure.
        const current = await deps.store.read();
        if (!current) return null;
        if (current.access_token !== failed.access_token) return current;
      }
    } catch {
      // Storage itself is unavailable. Do not publish signed-out and do not
      // mutate an identity we cannot prove is still current.
    }
    throw refreshUnavailable();
  }

  async function handleInvalidRefresh(
    failed: AdminSession,
  ): Promise<AdminSession | null> {
    // A disabled refresh route does not itself revoke the seven-day chain.
    // Revoke before forgetting local credentials so cycling the server switch
    // cannot resurrect a copied refresh token. A 401 here proves the chain is
    // already unusable; every other failure remains uncertain and is retained.
    try {
      const revoked = await fetchImpl(`${base}${LOGOUT_PATH}`, {
        method: "POST",
        credentials: "omit",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ refreshToken: failed.refresh_token }),
      });
      if (!revoked.ok && revoked.status !== 401) {
        return handleTransientRefreshFailure(failed);
      }
    } catch {
      return handleTransientRefreshFailure(failed);
    }
    try {
      const cleared = await deps.store.clearIfAccessTokenMatches(
        failed.access_token,
      );
      if (cleared) {
        emitIdentity(null);
        return null;
      }
      const current = await deps.store.read();
      if (!current) {
        emitIdentity(null);
        return null;
      }
      // The refusal belongs to an older token. Preserve the newer login and
      // let the original request retry with it.
      emitIdentity(sessionIdentity(current, lastIdentity));
      return current;
    } catch {
      return handleTransientRefreshFailure(failed);
    }
  }

  async function performRefresh(
    failed: AdminSession,
  ): Promise<AdminSession | null> {
    let response: Response;
    try {
      response = await fetchImpl(`${base}${REFRESH_PATH}`, {
        method: "POST",
        // credentials are never included: there is no cookie in this flow and
        // RN's ambient jar must not be invited into it.
        credentials: "omit",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ refreshToken: failed.refresh_token }),
      });
    } catch {
      return handleTransientRefreshFailure(failed);
    }

    // 401/403 → the refresh token is spent. 404 means the native-session kill
    // switch was thrown. All clear only the exact session that made the call.
    if ([401, 403, 404].includes(response.status)) {
      return handleInvalidRefresh(failed);
    }
    if (!response.ok) return handleTransientRefreshFailure(failed);

    let next: AdminSession | null;
    try {
      next = toSession((await response.json()) as TokenResponse, now());
    } catch {
      return handleTransientRefreshFailure(failed);
    }
    if (!next) return handleTransientRefreshFailure(failed);

    // Refresh does not re-send identity. The write flag DOES come from the new
    // response so a revocation takes effect within one access-token lifetime.
    const merged = { ...next, _id: failed._id, role: failed.role };
    try {
      const committed = await deps.store.replaceIfAccessTokenMatches(
        failed.access_token,
        merged,
      );
      if (committed) {
        emitIdentity(sessionIdentity(merged, lastIdentity));
        return merged;
      }
      const current = await deps.store.read();
      if (current) emitIdentity(sessionIdentity(current, lastIdentity));
      return current;
    } catch {
      return handleTransientRefreshFailure(failed);
    }
  }

  function refresh(failed: AdminSession): Promise<AdminSession | null> {
    if (logoutInFlight) {
      // Do not rotate behind a logout. On confirmed logout the caller becomes
      // signed out; on logout uncertainty preserve whatever credential is
      // still current so the request can fail honestly or retry later.
      return logoutInFlight.then(
        () => null,
        () => deps.store.read(),
      );
    }
    const existing = inFlightByAccessToken.get(failed.access_token);
    if (existing) return existing;

    const task = performRefresh(failed);
    inFlightByAccessToken.set(failed.access_token, task);
    const cleanup = () => {
      if (inFlightByAccessToken.get(failed.access_token) === task) {
        inFlightByAccessToken.delete(failed.access_token);
      }
    };
    task.then(cleanup, cleanup);
    return task;
  }

  async function currentSession(): Promise<AdminSession | null> {
    const session = await deps.store.read();
    if (!session) return null;
    if (session.access_expires_at > now()) return session;
    return refresh(session);
  }

  async function performLogout(): Promise<void> {
    // A refresh that already started owns the stale token snapshot. Join it,
    // then revoke the rotated credential that actually landed in SecureStore.
    await Promise.allSettled([...inFlightByAccessToken.values()]);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const session = await deps.store.read();
      if (!session) {
        emitIdentity(null);
        return;
      }

      let response: Response;
      try {
        response = await fetchImpl(`${base}${LOGOUT_PATH}`, {
          method: "POST",
          credentials: "omit",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ refreshToken: session.refresh_token }),
        });
      } catch {
        throw new AdminApiError(
          503,
          "Sign-out could not revoke this device session. Try again.",
        );
      }

      // A 401 proves the refresh credential is already unusable. Every other
      // failure leaves server authority uncertain, so retain the local session.
      if (!response.ok && response.status !== 401) {
        throw new AdminApiError(
          response.status,
          "Sign-out could not revoke this device session. Try again.",
        );
      }

      const cleared = await deps.store.clearIfAccessTokenMatches(
        session.access_token,
      );
      if (cleared) {
        emitIdentity(null);
        return;
      }

      const current = await deps.store.read();
      if (!current) {
        emitIdentity(null);
        return;
      }
      if (current._id !== session._id) {
        throw new AdminApiError(
          409,
          "A newer admin session became active; sign-out was not applied to it.",
        );
      }
      // The same identity rotated between revocation and CAS. Revoke that
      // exact current credential on the next bounded iteration.
    }

    throw new AdminApiError(
      503,
      "Sign-out could not clear the current device session. Try again.",
    );
  }

  return {
    async login(email, password) {
      if (logoutInFlight) await logoutInFlight;
      const response = await fetchImpl(`${base}${LOGIN_PATH}`, {
        method: "POST",
        credentials: "omit",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ email, password }),
      });
      if (!response.ok) {
        throw new AdminApiError(
          response.status,
          response.status === 404
            ? "Native admin sign-in is not enabled on this server."
            : "Sign-in failed.",
        );
      }
      const body = (await response.json()) as TokenResponse;
      const session = toSession(body, now());
      if (!session) throw new AdminApiError(502, "Malformed sign-in response.");
      const identity = identityFromLogin(body, session);
      await deps.store.write(session);
      emitIdentity(identity);
      return {
        ...session,
        scope: identity.scope ?? parseAdminGeoScope(undefined),
        countrySet: identity.countrySet ?? parseAdminCountrySet(undefined),
      };
    },

    async request<T>(
      path: string,
      init: RequestInit = {},
      expectedAdminId?: string,
    ): Promise<T> {
      const session = await currentSession();
      // Fail closed: an unauthenticated client must never reach an admin
      // endpoint, not even to discover it 401s.
      if (!session) throw new AdminApiError(401, "Not signed in.");
      if (expectedAdminId && session._id !== expectedAdminId) {
        throw new AdminApiError(
          409,
          "The signed-in admin changed before this request was sent.",
          "ADMIN_SESSION_IDENTITY_CHANGED",
        );
      }

      const send = (token: string) =>
        fetchImpl(`${base}${path}`, {
          ...init,
          credentials: "omit",
          headers: {
            Accept: "application/json",
            ...(init.headers as Record<string, string> | undefined),
            Authorization: `Bearer ${token}`,
          },
        });

      let requestSession = session;
      let response = await send(requestSession.access_token);

      if (response.status === 401) {
        const rotated = await refresh(requestSession);
        if (!rotated) throw new AdminApiError(401, "Session expired.");
        if (expectedAdminId && rotated._id !== expectedAdminId) {
          throw new AdminApiError(
            409,
            "The signed-in admin changed before this request was retried.",
            "ADMIN_SESSION_IDENTITY_CHANGED",
          );
        }
        requestSession = rotated;
        response = await send(requestSession.access_token);
      }

      if (!response.ok) {
        const code = await responseErrorCode(response);
        if (code === "ADMIN_NATIVE_WRITES_DISABLED") {
          try {
            // Key the downgrade to the bearer that received the refusal. If a
            // newer login wins before the response lands, its write flag stays
            // untouched; after a refresh, the retried bearer is downgraded.
            await denyWritesIfSessionMatches(requestSession);
          } catch {
            // The server refusal still proves this write did not happen. A
            // local storage failure must not turn it into an unknown outcome.
          }
        }
        throw new AdminApiError(
          response.status,
          `Request failed (${response.status}).`,
          code,
        );
      }
      return (await response.json()) as T;
    },

    async logout() {
      if (logoutInFlight) return logoutInFlight;
      const task = performLogout();
      logoutInFlight = task;
      const cleanup = () => {
        if (logoutInFlight === task) logoutInFlight = null;
      };
      task.then(cleanup, cleanup);
      return task;
    },
  };
}
