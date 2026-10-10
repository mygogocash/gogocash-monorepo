import type { LoginRequest, LoginResponse } from "@/types/api";

/**
 * The admin's API upstream on Cloudflare Workers (preview runbook D2,
 * approved 2026-10-10).
 *
 * On Workers the admin reaches its API only through a service binding, never
 * a URL, so a public `API_URL` or `NEXT_PUBLIC_API_URL` cannot connect it to
 * live data (`NEXT_PUBLIC_API_URL` stays the browser's BFF-mode signal only).
 * Exactly one of two bindings is allowed:
 * - ADMIN_SYNTHETIC_API: the synthetic API Worker (fixtures, no real data).
 * - ADMIN_API_UPSTREAM (D2 phase 2): the gateway's AdminUpstream RPC
 *   entrypoint, which forwards to the real API origin. It needs the staff
 *   member's IP from this request's cf-connecting-ip, which the gateway pins
 *   for the API's rate limits and audit; without it the call is refused.
 * Both bindings at once, or API_URL next to either, fails closed.
 *
 * Outside Workers (Railway, local Node, tests) this reports `onWorkers: false`
 * and `resolveAdminUpstream` applies unchanged.
 */

export const SYNTHETIC_API_BINDING = "ADMIN_SYNTHETIC_API";

/** D2 phase 2: the gateway's AdminUpstream entrypoint (real preview API). */
export const REAL_API_BINDING = "ADMIN_API_UPSTREAM";

/** Placeholder origin for the real binding; the gateway uses its ORIGIN_BASE. */
export const REAL_API_ORIGIN = "https://admin-api.invalid";

/** A service binding ignores the host; `.invalid` never resolves (RFC 6761). */
export const SYNTHETIC_API_ORIGIN = "https://synthetic-api.invalid";

/**
 * Where OpenNext exposes the current request's Cloudflare context: a getter
 * over its AsyncLocalStorage (@opennextjs/cloudflare 1.20.7,
 * cli/templates/init.js and api/cloudflare-context.js). Read directly so the
 * Railway build gains no runtime dependency; a test pins the symbol.
 */
export const CLOUDFLARE_CONTEXT_SYMBOL = Symbol.for("__cloudflare-context__");

type FetchLike = typeof fetch;

/** `process.env` or a test's partial stand-in. */
export type EnvLike = Readonly<Record<string, string | undefined>>;

interface ServiceBinding {
  fetch(request: Request): Promise<Response>;
}

interface AdminUpstreamBinding {
  forward(request: Request, clientIp: string): Promise<Response>;
}

export type WorkersUpstreamIssueCode =
  | "ADMIN_UPSTREAM_MISSING"
  | "ADMIN_UPSTREAM_AMBIGUOUS"
  | "ADMIN_UPSTREAM_CLIENT_IP_MISSING";

export type WorkersUpstream =
  | { onWorkers: false }
  | {
      onWorkers: true;
      ok: true;
      mode: "synthetic" | "real";
      origin: string;
      fetchImpl: FetchLike;
    }
  | {
      onWorkers: true;
      ok: false;
      code: WorkersUpstreamIssueCode;
      reason: string;
    };

function isWorkersRuntime(scope: object): boolean {
  const nav = (scope as { navigator?: { userAgent?: unknown } }).navigator;
  return nav?.userAgent === "Cloudflare-Workers";
}

function isServiceBinding(value: unknown): value is ServiceBinding {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { fetch?: unknown }).fetch === "function"
  );
}

function isAdminUpstreamBinding(value: unknown): value is AdminUpstreamBinding {
  // An RPC stub answers any property, so check the method is callable.
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { forward?: unknown }).forward === "function"
  );
}

/** One literal IP, as Cloudflare puts in cf-connecting-ip (never a list). */
function singleClientIp(value: string | null | undefined): string | null {
  const ip = typeof value === "string" ? value.trim() : "";
  return ip && !/[\s,]/.test(ip) ? ip : null;
}

/** Drops `cache`: a binding call never touches a cache, as OpenNext does. */
function withoutCache(init?: RequestInit): RequestInit {
  const { cache: _cache, ...rest } = init ?? {};
  return rest;
}

/**
 * For the real binding's RPC call, also drops `signal`. workerd cannot
 * serialize an AbortSignal into a named-entrypoint RPC call ("AbortSignal
 * serialization is not enabled"), and OpenNext hands each route handler a
 * signal of its own, so keeping it would fail every BFF data call. The cost:
 * a staff member's disconnect does not cancel the origin call in this mode.
 */
function forRpc(init?: RequestInit): RequestInit {
  return { ...withoutCache(init), signal: null };
}

/**
 * @param clientIp the staff member's IP from this request's cf-connecting-ip;
 *   required by the real binding, ignored by the synthetic one.
 */
export function resolveWorkersUpstream(
  scope: object = globalThis,
  env: EnvLike = process.env,
  clientIp?: string | null,
): WorkersUpstream {
  const context = (scope as Record<symbol, unknown>)[
    CLOUDFLARE_CONTEXT_SYMBOL
  ] as { env?: Record<string, unknown> } | undefined;
  if (!context && !isWorkersRuntime(scope)) return { onWorkers: false };

  const synthetic = context?.env?.[SYNTHETIC_API_BINDING];
  const real = context?.env?.[REAL_API_BINDING];
  const hasSynthetic = isServiceBinding(synthetic);
  const hasReal = isAdminUpstreamBinding(real);
  if (hasSynthetic && hasReal) {
    return {
      onWorkers: true,
      ok: false,
      code: "ADMIN_UPSTREAM_AMBIGUOUS",
      reason: `Both ${SYNTHETIC_API_BINDING} and ${REAL_API_BINDING} are bound. Keep exactly one.`,
    };
  }
  if (!hasSynthetic && !hasReal) {
    return {
      onWorkers: true,
      ok: false,
      code: "ADMIN_UPSTREAM_MISSING",
      reason: `On Cloudflare Workers the admin needs the ${SYNTHETIC_API_BINDING} or ${REAL_API_BINDING} service binding; URL upstreams are not used.`,
    };
  }
  const bindingName = hasReal ? REAL_API_BINDING : SYNTHETIC_API_BINDING;
  if (env.API_URL?.trim()) {
    return {
      onWorkers: true,
      ok: false,
      code: "ADMIN_UPSTREAM_AMBIGUOUS",
      reason: `API_URL is set next to the ${bindingName} binding. Remove API_URL: on Workers the binding is the only upstream.`,
    };
  }
  if (hasReal) {
    const ip = singleClientIp(clientIp);
    if (!ip) {
      return {
        onWorkers: true,
        ok: false,
        code: "ADMIN_UPSTREAM_CLIENT_IP_MISSING",
        reason: `The ${REAL_API_BINDING} upstream needs the request's cf-connecting-ip; refusing rather than sending the Worker's own address.`,
      };
    }
    const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) =>
      (real as AdminUpstreamBinding).forward(
        new Request(input, forRpc(init)),
        ip,
      )) as FetchLike;
    return {
      onWorkers: true,
      ok: true,
      mode: "real",
      origin: REAL_API_ORIGIN,
      fetchImpl,
    };
  }
  const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) =>
    (synthetic as ServiceBinding).fetch(
      new Request(input, withoutCache(init)),
    )) as FetchLike;
  return {
    onWorkers: true,
    ok: true,
    mode: "synthetic",
    origin: SYNTHETIC_API_ORIGIN,
    fetchImpl,
  };
}

/**
 * Whether the in-process mock password (`1234`) may sign someone in. Never on
 * Workers, whatever `ALLOW_MOCK_ADMIN_PASSWORD` or `NODE_ENV` say: there the
 * synthetic API's own secret is the only way in.
 */
export function inProcessMockPasswordAllowed(
  upstream: WorkersUpstream,
  policyAllows: () => boolean,
): boolean {
  return !upstream.onWorkers && policyAllows();
}

/**
 * Server sign-in through the Workers upstream. The Railway path keeps using
 * `apiClient.login` (axios); this one is a plain fetch through the binding.
 */
export async function loginThroughWorkersUpstream(
  upstream: Extract<WorkersUpstream, { onWorkers: true }>,
  credentials: LoginRequest,
): Promise<LoginResponse> {
  if (!upstream.ok) {
    // The route reports only "invalid credentials"; operators need the cause.
    console.error(`[admin sign-in] ${upstream.code}: ${upstream.reason}`);
    throw new Error(upstream.reason);
  }
  const response = await upstream.fetchImpl(`${upstream.origin}/admin/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(credentials),
    redirect: "manual",
  });
  if (!response.ok) {
    throw new Error(`Sign-in was refused (HTTP ${response.status}).`);
  }
  return (await response.json()) as LoginResponse;
}
