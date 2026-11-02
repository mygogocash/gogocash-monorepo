import { timingSafeEqual } from 'crypto';

/** The parts of a request the client IP is read from. */
export type ClientIpRequest = {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
};

export type ClientIp = {
  /**
   * `cf-connecting-ip`, else the first `x-forwarded-for` hop, else the
   * request IP, else the socket peer. Undefined when there is none.
   */
  ip: string | undefined;
  /** False while CF_EDGE_SECRET is not set (the origin is not edge-locked). */
  edgeSecretSet: boolean;
  /**
   * True only when CF_EDGE_SECRET is set and the request presented it in
   * CF_EDGE_HEADER (default `x-edge-auth`): it came through our Cloudflare
   * edge. Then `cf-connecting-ip` is Cloudflare's own; an `x-forwarded-for`
   * hop is not, because Cloudflare appends to what the caller sent. The rate
   * limiter trusts `ip` on this alone; the sign-in log also needs
   * `fromCfConnectingIp`.
   */
  trusted: boolean;
  /** True when `ip` is the `cf-connecting-ip` value (#3478 review L3). */
  fromCfConnectingIp: boolean;
};

/**
 * #3478: the one rule for which client sent a request and whether our edge
 * vouches for its IP. `rateLimitClientKey` buckets on it, and the member
 * sign-in log stores `ip`, marked verified only when `trusted` and
 * `fromCfConnectingIp` are both true.
 *
 * The origin is directly reachable, so a caller who bypasses Cloudflare can
 * forge `cf-connecting-ip` and `x-forwarded-for` (prod-readiness F10). Only
 * the shared secret that a Cloudflare Transform Rule adds at the edge proves
 * the request came through it. Without that proof the IP is best effort and
 * never trusted.
 */
export function resolveClientIp(req: ClientIpRequest | undefined): ClientIp {
  const header = (name: string): string | undefined => {
    const v = req?.headers?.[name];
    return (Array.isArray(v) ? v[0] : v)?.toString();
  };

  const cfIp = header('cf-connecting-ip')?.trim();
  const fwd = header('x-forwarded-for')?.split(',')[0]?.trim();
  const ip = cfIp || fwd || req?.ip || req?.socket?.remoteAddress;
  const fromCfConnectingIp = Boolean(cfIp);

  const edgeSecret = process.env.CF_EDGE_SECRET?.trim();
  if (!edgeSecret) {
    return { ip, edgeSecretSet: false, trusted: false, fromCfConnectingIp };
  }

  const headerName = process.env.CF_EDGE_HEADER?.trim() || 'x-edge-auth';
  const presented = header(headerName)?.trim();
  return {
    ip,
    edgeSecretSet: true,
    trusted: Boolean(presented) && secretsMatch(presented, edgeSecret),
    fromCfConnectingIp,
  };
}

function secretsMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}
