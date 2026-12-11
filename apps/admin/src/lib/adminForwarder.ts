import {
  isCloudflareWorkerRuntime,
  isRailwayRuntime,
} from "@/lib/adminUpstreamSafety";

/**
 * FE-1: tell the API who is signing in.
 *
 * The admin server reaches Nest over Railway's private network (or from
 * Cloudflare Workers over TLS), so the API sees no client identity and used to
 * put every admin into one shared rate-limit bucket that any script could fill.
 * The API trusts `x-admin-client-ip` only when `x-admin-forwarder` carries
 * `ADMIN_FORWARDER_SECRET` (apps/api/src/auth/rate-limit.guard.ts).
 *
 * On Railway, the IP is Railway's `X-Real-IP`: the peer its edge accepted the
 * connection from (`CF-Connecting-IP` and `X-Forwarded-For` are ignored because
 * a caller hitting Railway directly could spoof them). On Cloudflare Workers,
 * Cloudflare sets `CF-Connecting-IP` at the edge before invoking the Worker, so
 * only `CF-Connecting-IP` is forwarded there (`X-Real-IP` and `X-Forwarded-For`
 * are ignored).
 */

export const ADMIN_FORWARDER_HEADER = "x-admin-forwarder";
export const ADMIN_CLIENT_IP_HEADER = "x-admin-client-ip";

/** IPv4 or IPv6 characters only; the API re-validates with `net.isIP`. */
const IP_LITERAL = /^[0-9a-fA-F:.]{2,45}$/;

type HeaderSource =
  Headers | Record<string, string | string[] | undefined> | undefined;

function readHeader(source: HeaderSource, name: string): string | undefined {
  if (!source) return undefined;
  if (typeof (source as Headers).get === "function") {
    return (source as Headers).get(name) ?? undefined;
  }
  const value = (source as Record<string, string | string[] | undefined>)[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Headers to add to a server-side request to the API. Empty in the browser
 * and when `ADMIN_FORWARDER_SECRET` is unset, so the API keeps treating the
 * request as unverified (its fail-closed default).
 */
export function adminForwarderHeaders(
  incoming: HeaderSource,
): Record<string, string> {
  if (typeof window !== "undefined") return {};
  const secret = process.env.ADMIN_FORWARDER_SECRET?.trim();
  if (!secret) return {};

  const headers: Record<string, string> = { [ADMIN_FORWARDER_HEADER]: secret };
  const clientIpHeader = isCloudflareWorkerRuntime()
    ? "cf-connecting-ip"
    : "x-real-ip";
  const clientIp = readHeader(incoming, clientIpHeader)?.trim();
  if (clientIp && IP_LITERAL.test(clientIp)) {
    headers[ADMIN_CLIENT_IP_HEADER] = clientIp;
  }
  return headers;
}

/**
 * True on Railway or Cloudflare Workers when `ADMIN_FORWARDER_SECRET` is unset
 * or blank. The admin then sends no `x-admin-forwarder` header, so the API
 * refuses every sign-in while the admin's health check would stay green; the
 * health route reports it instead. Runtime-gated, not NODE_ENV: `next start`
 * runs in production mode locally.
 */
export function adminForwarderMisconfigured(): boolean {
  return (
    (isRailwayRuntime() || isCloudflareWorkerRuntime()) &&
    !process.env.ADMIN_FORWARDER_SECRET?.trim()
  );
}
