import type { LoginRequest, LoginResponse } from "@/types/api";

/**
 * The admin's API upstream on Cloudflare Workers (preview runbook D2,
 * approved 2026-10-10).
 *
 * On Workers the admin reaches its API only through the ADMIN_SYNTHETIC_API
 * service binding: a Worker that serves synthetic fixtures and has no route to
 * real data. URL upstreams are never used there, so a public `API_URL` or
 * `NEXT_PUBLIC_API_URL` cannot connect the preview to live data
 * (`NEXT_PUBLIC_API_URL` stays the browser's BFF-mode signal only). An
 * Access-authenticated upstream (D2 phase 2) will be its own reviewed change.
 *
 * Outside Workers (Railway, local Node, tests) this reports `onWorkers: false`
 * and `resolveAdminUpstream` applies unchanged.
 */

export const SYNTHETIC_API_BINDING = "ADMIN_SYNTHETIC_API";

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

export type WorkersUpstreamIssueCode =
  "ADMIN_UPSTREAM_MISSING" | "ADMIN_UPSTREAM_AMBIGUOUS";

export type WorkersUpstream =
  | { onWorkers: false }
  | { onWorkers: true; ok: true; origin: string; fetchImpl: FetchLike }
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

export function resolveWorkersUpstream(
  scope: object = globalThis,
  env: EnvLike = process.env,
): WorkersUpstream {
  const context = (scope as Record<symbol, unknown>)[
    CLOUDFLARE_CONTEXT_SYMBOL
  ] as { env?: Record<string, unknown> } | undefined;
  if (!context && !isWorkersRuntime(scope)) return { onWorkers: false };

  const binding = context?.env?.[SYNTHETIC_API_BINDING];
  if (!isServiceBinding(binding)) {
    return {
      onWorkers: true,
      ok: false,
      code: "ADMIN_UPSTREAM_MISSING",
      reason: `On Cloudflare Workers the admin needs the ${SYNTHETIC_API_BINDING} service binding; URL upstreams are not used.`,
    };
  }
  if (env.API_URL?.trim()) {
    return {
      onWorkers: true,
      ok: false,
      code: "ADMIN_UPSTREAM_AMBIGUOUS",
      reason: `API_URL is set next to the ${SYNTHETIC_API_BINDING} binding. Remove API_URL: on Workers the binding is the only upstream.`,
    };
  }
  const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => {
    // A binding call never touches a cache; OpenNext's fetch wrapper drops
    // `cache` on Workers for the same reason.
    const { cache: _cache, ...rest } = init ?? {};
    return binding.fetch(new Request(input, rest));
  }) as FetchLike;
  return { onWorkers: true, ok: true, origin: SYNTHETIC_API_ORIGIN, fetchImpl };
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
