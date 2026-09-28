/**
 * The one request core behind both admin HTTP layers: the shared axios client
 * (`lib/axios/client.ts`) and `ApiClient` (`lib/api.ts`).
 *
 * Both used to carry their own copy of session handling, and they drifted:
 * only ApiClient refreshed an expired direct-mode token. This module owns the
 * behaviour both need, so a 401 recovers identically everywhere:
 *
 * - strip any caller-supplied `Authorization` on browser real-API traffic
 *   (the BFF attaches the Nest JWT server-side);
 * - direct mode only: attach the in-memory access token, send
 *   `withCredentials`, and on a 401 refresh ONCE and retry ONCE;
 * - on a 401 that survives that, send the browser to sign-in;
 * - static mock hosting: serve the request from the lazily loaded mock core.
 *
 * Deliberately transport-agnostic: callers pass `send`, so the axios client
 * retries through its adapter (interceptors run once) and ApiClient through
 * `axios()`. Error shapes stay with each caller. This module must never create
 * an axios instance at load — `lib/api.ts` imports it, and the api test
 * harness mocks the `axios` module wholesale.
 */
import { isAdminDirectApiEnabled } from "@/lib/adminDirectApi";
import {
  getAccessToken,
  hasFreshAccessToken,
  refreshAccessToken,
} from "@/lib/adminSession";
import { isStaticHostingClient } from "@/lib/isStaticHostingClient";
import { shouldRedirectToSignInOn401, signInHrefFor } from "./sessionRedirect";

export type AdminRequestContext = {
  /** A real API is configured (not mock mode). */
  realApi: boolean;
  /** Absolute API origin; direct mode refreshes against it. */
  apiOrigin: string | undefined;
};

type HeaderBag = Record<string, unknown> & {
  set?: (name: string, value: string) => unknown;
  delete?: (name: string) => unknown;
  concat?: () => HeaderBag;
};

type RequestLike = { headers?: unknown; withCredentials?: boolean };

const isBrowser = (): boolean => typeof window !== "undefined";

/** Remove `Authorization` from a plain record or an AxiosHeaders instance. */
export function stripAuthorizationHeader(headers: unknown): void {
  if (!headers || typeof headers !== "object") return;
  const bag = headers as HeaderBag;
  if (typeof bag.delete === "function") {
    bag.delete("Authorization");
    bag.delete("authorization");
    return;
  }
  for (const key of Object.keys(bag)) {
    if (key.toLowerCase() === "authorization") delete bag[key];
  }
}

/** Copy of `headers` carrying `Authorization: Bearer <token>`. */
function setBearer(headers: unknown, token: string): unknown {
  const value = `Bearer ${token}`;
  const bag = headers as HeaderBag;
  if (bag && typeof bag.set === "function") {
    // AxiosHeaders: `concat()` clones, so a retry never rewrites the headers
    // of the attempt that already went out.
    const next = typeof bag.concat === "function" ? bag.concat() : bag;
    next.set?.("Authorization", value);
    return next;
  }
  const next: Record<string, unknown> = { ...(headers as object) };
  stripAuthorizationHeader(next);
  next.Authorization = value;
  return next;
}

function statusOf(error: unknown): number | undefined {
  const status = (error as { response?: { status?: unknown } } | null)?.response
    ?.status;
  return typeof status === "number" ? status : undefined;
}

/**
 * Token to retry a 401 with. When another request already renewed the session
 * after this one was sent, reuse that token instead of refreshing again — so a
 * late 401 cannot start a second refresh. Otherwise join (or start) the single
 * in-flight refresh `adminSession` shares across concurrent callers.
 */
async function renewAfter401(
  apiOrigin: string,
  sentToken: string | null,
): Promise<string | null> {
  if (sentToken && hasFreshAccessToken()) {
    const current = await getAccessToken(apiOrigin);
    if (current && current !== sentToken) return current;
  }
  return refreshAccessToken(apiOrigin);
}

function redirectToSignInIfSessionExpired(
  error: unknown,
  realApi: boolean,
): void {
  if (!isBrowser()) return;
  const response = (error as { response?: { status?: number; data?: unknown } })
    ?.response;
  if (
    response &&
    shouldRedirectToSignInOn401({
      status: response.status,
      realApi,
      isBrowser: true,
      pathname: window.location.pathname,
      data: response.data,
    })
  ) {
    // #2263 — keep the deep link across an expired-session bounce.
    window.location.assign(
      signInHrefFor(window.location.pathname, window.location.search),
    );
  }
}

/**
 * Send one admin request with session recovery. Resolves with whatever `send`
 * resolves; rejects with the transport's own error so each caller keeps its
 * error shape. `config` is prepared in place (headers, `withCredentials`).
 */
export async function sendAdminRequest<C extends RequestLike, R>(
  config: C,
  send: (config: C) => Promise<R>,
  ctx: AdminRequestContext,
): Promise<R> {
  const browserRealApi = isBrowser() && ctx.realApi;
  if (browserRealApi) stripAuthorizationHeader(config.headers);

  const direct = browserRealApi && isAdminDirectApiEnabled();
  let sentToken: string | null = null;
  if (direct) {
    if (ctx.apiOrigin) {
      sentToken = await getAccessToken(ctx.apiOrigin);
      if (sentToken) {
        config.headers = setBearer(config.headers ?? {}, sentToken);
      }
    }
    // Direct mode is cross-ORIGIN (admin.gogocash.co → api.gogocash.co) even
    // though it is same-SITE. Without this the browser neither stores the
    // refresh cookie that /admin/login returns nor sends it back.
    config.withCredentials = true;
  }

  try {
    return await send(config);
  } catch (error) {
    let failure: unknown = error;
    // Direct mode: a 401 is the expected steady state (15-minute access
    // token). Refresh ONCE and retry ONCE: a second 401 means the refresh
    // cookie is spent, and looping would hammer the endpoint.
    if (direct && ctx.apiOrigin && statusOf(error) === 401) {
      const renewed = await renewAfter401(ctx.apiOrigin, sentToken).catch(
        () => null,
      );
      if (renewed) {
        try {
          return await send({
            ...config,
            headers: setBearer(config.headers ?? {}, renewed),
          });
        } catch (retryError) {
          failure = retryError;
        }
      }
    }
    redirectToSignInIfSessionExpired(failure, ctx.realApi);
    throw failure;
  }
}

/** Static export + no real API: requests are served by the in-browser mock. */
export function shouldUseStaticMock(realApi: boolean): boolean {
  return !realApi && isBrowser() && isStaticHostingClient();
}

const MOCK_MARKER = "/api/mock";

/**
 * Serve one request from the mock core. The dynamic import keeps the 7k-line
 * mock core out of the root client bundle; it loads only when static mock
 * hosting actually routes a request here.
 *
 * `requireMockPrefix`: reject a URL that is not under `/api/mock` instead of
 * treating its whole path as the mock route.
 */
export async function runStaticMockRequest(options: {
  method: string;
  url: URL;
  body: unknown;
  requireMockPrefix?: boolean;
}): Promise<{ status: number; body: unknown }> {
  const { pathname } = options.url;
  const idx = pathname.indexOf(MOCK_MARKER);
  if (idx === -1 && options.requireMockPrefix) {
    throw new Error("Static mock: expected URL under /api/mock");
  }
  const rest = (
    idx === -1 ? pathname : pathname.slice(idx + MOCK_MARKER.length)
  ).replace(/^\/+/, "");
  const { handleMockApiRequest } = await import("@/lib/mockApiCore");
  return handleMockApiRequest({
    method: options.method.toUpperCase(),
    path: rest ? rest.split("/").filter(Boolean) : [],
    searchParams: options.url.searchParams,
    body: options.body,
  });
}
