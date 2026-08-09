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

const LOGIN_PATH = "/admin/session/native/login";
const REFRESH_PATH = "/admin/session/native/refresh";

/**
 * Renew this far before expiry. The customer client is reactive-only, which is
 * fine for its 1-day token; the admin access token lives 15 minutes, so waiting
 * for a 401 means an operator eats a failed round trip on essentially every
 * screen after any pause.
 */
export const RENEW_SKEW_MS = 60_000;

export class AdminApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "AdminApiError";
    this.status = status;
  }
}

export type AdminApiClient = {
  login(email: string, password: string): Promise<AdminSession>;
  request<T>(path: string, init?: RequestInit): Promise<T>;
  logout(): Promise<void>;
};

type Deps = {
  baseUrl: string;
  store: AdminSessionStore;
  fetchImpl?: typeof fetch;
  now?: () => number;
};

type TokenResponse = {
  token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  writes_enabled?: unknown;
  admin?: { _id?: unknown; role?: unknown };
};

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

  let inFlight: Promise<AdminSession | null> | null = null;

  async function refresh(failed: AdminSession): Promise<AdminSession | null> {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const response = await fetchImpl(`${base}${REFRESH_PATH}`, {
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

        if (!response.ok) {
          // 401/403 → the refresh token is spent, sign out.
          // 404 → the ADMIN_NATIVE_SESSION_ENABLED kill switch was thrown under
          // a live fleet. Also a signed-out state, but a client that only
          // special-cases 401 would retry this forever.
          if ([401, 403, 404].includes(response.status)) {
            await deps.store.clear();
            return null;
          }
          // Anything else (500, 503, network) is the SERVER failing, not the
          // credential. AuthAdminGuard throws ServiceUnavailable on a Mongo
          // blip — clearing here would sign the whole ops team out during a
          // database wobble, mid-payout-window.
          return null;
        }

        const next = toSession((await response.json()) as TokenResponse, now());
        if (!next) return null;
        // Preserve identity: refresh does not re-send it.
        // writes_enabled comes from the REFRESH response, not the old session:
        // revoking the flag must take effect within one token lifetime.
        // writes_enabled comes from `next` — the REFRESH response — not from
        // the old session. Revoking the flag then takes effect within one
        // access-token lifetime instead of at the next sign-in.
        const merged = { ...next, _id: failed._id, role: failed.role };
        const committed = await deps.store.replaceIfAccessTokenMatches(
          failed.access_token,
          merged,
        );
        // Losing the CAS is not an error: another request already rotated.
        return committed ? merged : await deps.store.read();
      } catch {
        return null;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  async function currentSession(): Promise<AdminSession | null> {
    const session = await deps.store.read();
    if (!session) return null;
    if (session.access_expires_at > now()) return session;
    return refresh(session);
  }

  return {
    async login(email, password) {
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
      const session = toSession(
        (await response.json()) as TokenResponse,
        now(),
      );
      if (!session) throw new AdminApiError(502, "Malformed sign-in response.");
      await deps.store.write(session);
      return session;
    },

    async request<T>(path: string, init: RequestInit = {}): Promise<T> {
      const session = await currentSession();
      // Fail closed: an unauthenticated client must never reach an admin
      // endpoint, not even to discover it 401s.
      if (!session) throw new AdminApiError(401, "Not signed in.");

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

      let response = await send(session.access_token);

      if (response.status === 401) {
        const rotated = await refresh(session);
        if (!rotated) throw new AdminApiError(401, "Session expired.");
        response = await send(rotated.access_token);
      }

      if (!response.ok) {
        throw new AdminApiError(
          response.status,
          `Request failed (${response.status}).`,
        );
      }
      return (await response.json()) as T;
    },

    async logout() {
      // No server call: there is no cookie to clear, and /admin/session/logout
      // is origin-gated so a native client gets 403 anyway.
      await deps.store.clear();
    },
  };
}
