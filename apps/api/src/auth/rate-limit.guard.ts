import { createHash, timingSafeEqual } from 'crypto';

import {
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

/**
 * Minimal per-IP rate limiter for MVP use. In-memory, so per-instance only —
 * if the API is horizontally scaled, swap to a Redis-backed implementation
 * before this becomes the primary abuse defense.
 *
 * Applied via `@RateLimit({ windowMs, max })` on a route; falls back to the
 * defaults below when the decorator is omitted.
 */

export const RATE_LIMIT_KEY = 'rate-limit:config';

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  /**
   * Optional explicit bucket key. When set, the guard keys the per-IP hit
   * map on this string instead of `req.route.path` — this is what lets two
   * distinct Express routes that both reach the same downstream resource
   * (e.g. two HTTP endpoints delegating to one paid external mint call)
   * share a single combined budget instead of each getting its own
   * independent bucket. Omit to keep the default per-route behavior; every
   * existing `@RateLimit({ windowMs, max })` caller is unaffected.
   */
  key?: string;
  /**
   * For a route whose preceding guard has authenticated `req.user.sub`, use
   * that stable principal for the normal budget while retaining a second
   * per-client ceiling. This prevents unrelated signed-in members behind one
   * edge/NAT from sharing the small principal budget without turning direct
   * origin access into an unbounded paid-API bypass.
   *
   * If the principal is unexpectedly absent, the guard fails safe to the
   * existing per-client `max` bucket.
   */
  authenticatedPrincipal?: {
    maxPerClient: number;
  };
}

const DEFAULTS: RateLimitOptions = { windowMs: 60_000, max: 20 };

/**
 * Longest window this guard is expected to enforce across any route. Used
 * only for the opportunistic Map-cleanup threshold — not for rate-limit
 * decisions themselves. Entries older than this can safely be pruned even
 * for routes we haven't seen yet, because no live window could still be
 * referencing them.
 */
const MAX_TRACKED_WINDOW_MS = 60 * 60_000; // 1 h

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly logger = new Logger(RateLimitGuard.name);
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    // Local E2E only — never honor this bypass in production even if mis-set.
    if (
      process.env.NODE_ENV !== 'production' &&
      process.env.E2E_DISABLE_RATE_LIMIT === '1'
    ) {
      return true;
    }

    const req = context.switchToHttp().getRequest<{
      ip?: string;
      route?: { path?: string };
      headers?: Record<string, string | string[] | undefined>;
      socket?: { remoteAddress?: string };
      user?: { sub?: unknown };
    }>();

    const opts =
      this.reflector.get<RateLimitOptions>(
        RATE_LIMIT_KEY,
        context.getHandler(),
      ) ?? DEFAULTS;

    const header = (name: string): string | undefined => {
      const v = req.headers?.[name];
      return (Array.isArray(v) ? v[0] : v)?.toString();
    };
    // Two independent dimensions, composed: `opts.key` groups distinct Express
    // routes into one shared budget (see RateLimitOptions.key), while
    // `resolveClientKey` decides which client the budget belongs to.
    const routeKey = opts.key || req.route?.path || context.getHandler().name;
    const clientKey = this.resolveClientKey(req, header);
    const now = Date.now();
    const windowCutoff = now - opts.windowMs;
    const principal = this.resolveAuthenticatedPrincipal(req);
    const configuredClientMax =
      opts.authenticatedPrincipal?.maxPerClient ?? Number.NaN;
    const usesPrincipal =
      principal !== undefined &&
      Number.isSafeInteger(configuredClientMax) &&
      configuredClientMax > 0;
    const buckets = usesPrincipal
      ? [
          {
            key: `${routeKey}::principal:${this.hashPrincipal(principal)}`,
            max: opts.max,
            scope: 'principal' as const,
          },
          {
            key: `${routeKey}::client:${clientKey}`,
            max: configuredClientMax,
            scope: 'client' as const,
          },
        ]
      : [
          {
            key: `${routeKey}::${clientKey}`,
            max: opts.max,
            scope: 'client' as const,
          },
        ];
    const states = buckets.map((bucket) => ({
      ...bucket,
      recent: (this.hits.get(bucket.key) ?? []).filter(
        (ts) => ts > windowCutoff,
      ),
    }));
    const blocked = states.find((state) => state.recent.length >= state.max);

    if (blocked) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(((blocked.recent[0] ?? now) + opts.windowMs - now) / 1000),
      );
      this.logger.warn(
        `rate-limit hit ${blocked.key} (${blocked.recent.length}/${blocked.max})`,
      );
      throw new HttpException(
        {
          code: 'RATE_LIMITED',
          message:
            "You're making requests too quickly. Please wait a moment and try again.",
          retry_after_seconds: retryAfterSeconds,
          // WHICH dimension refused, not which bucket instance (#1284). The two
          // have opposite remedies and are indistinguishable from the client
          // today: `principal` means this member out-paced their own budget,
          // while `client` means the shared per-client ceiling refused them —
          // and when CF_EDGE_SECRET is set without the matching edge header,
          // every caller collapses into one `edge-unverified` client bucket, so
          // `client` can refuse a member who did nothing wrong.
          //
          // Deliberately coarse: no key, no hash, no IP, no counts. It reveals
          // no other member's activity and nothing an authenticated caller
          // cannot already infer from being throttled, but it is the difference
          // between "raise the member budget" and "fix the edge header", which
          // otherwise only the server `rate-limit hit` warn can settle.
          scope: blocked.scope,
        },
        429,
      );
    }

    // Commit both counters only after every dimension passes. A request rejected
    // by the principal budget must not consume the wider client/edge ceiling.
    for (const state of states) {
      state.recent.push(now);
      this.hits.set(state.key, state.recent);
    }

    // Opportunistic cleanup so the Map does not grow unbounded. Uses the
    // global MAX_TRACKED_WINDOW_MS (not `opts.windowMs`) as the cutoff so a
    // short-window route can't evict entries belonging to a longer-window
    // route that is still enforcing its limit.
    if (this.hits.size > 10_000) {
      const pruneCutoff = now - MAX_TRACKED_WINDOW_MS;
      for (const [k, arr] of this.hits.entries()) {
        const lastHit = arr[arr.length - 1];
        if (lastHit !== undefined && lastHit < pruneCutoff) {
          this.hits.delete(k);
        }
      }
    }

    return true;
  }

  private resolveAuthenticatedPrincipal(req: {
    user?: { sub?: unknown };
  }): string | undefined {
    const sub = req.user?.sub;
    if (typeof sub !== 'string') return undefined;
    const trimmed = sub.trim();
    return trimmed || undefined;
  }

  private hashPrincipal(principal: string): string {
    return createHash('sha256').update(principal).digest('hex').slice(0, 24);
  }

  /**
   * SECURITY (prod-readiness F10): derive the per-client bucket key in a way an
   * attacker cannot rotate to defeat the limiter.
   *
   * The origin is directly reachable (e.g. Railway `*.up.railway.app`), so a
   * caller who bypasses Cloudflare can forge `CF-Connecting-IP` / `X-Forwarded-For`
   * per request and land each guess in a distinct bucket — unbounded brute force
   * against `/admin/login`, OTP-send, etc. The socket peer is our own edge, not
   * the client, so it can't distinguish real client IPs either.
   *
   * Fix: only trust the client-IP headers when the request carries a shared
   * secret that Cloudflare injects at the edge (a CF Transform Rule adds
   * `<CF_EDGE_HEADER>: <CF_EDGE_SECRET>`; direct-to-origin callers can't know it):
   *  - secret present + valid  -> trust `cf-connecting-ip` (real client, per-IP bucket)
   *  - secret set but missing/wrong -> request bypassed the edge: pin ALL such
   *    traffic to ONE shared bucket per route so it can't be spread out.
   *  - secret NOT configured -> preserve the prior behavior (backward compatible)
   *    and warn in production, since the CF Transform Rule is an infra step.
   */
  private resolveClientKey(
    req: {
      ip?: string;
      headers?: Record<string, string | string[] | undefined>;
      socket?: { remoteAddress?: string };
    },
    header: (name: string) => string | undefined,
  ): string {
    const cfIp = header('cf-connecting-ip')?.trim();
    const fwd = header('x-forwarded-for')?.split(',')[0]?.trim();
    const clientIp = cfIp || fwd || req.ip || req.socket?.remoteAddress;

    const edgeSecret = process.env.CF_EDGE_SECRET?.trim();
    if (!edgeSecret) {
      // Not yet locked to the edge (infra TODO). Preserve prior behavior.
      if (process.env.NODE_ENV === 'production') {
        this.logger.warn(
          'CF_EDGE_SECRET not set: rate-limit client IP is header-derived and ' +
            'spoofable unless the origin is locked to Cloudflare. Set CF_EDGE_SECRET ' +
            'and add a Cloudflare Transform Rule injecting it.',
        );
      }
      return clientIp || 'unknown';
    }

    const headerName = process.env.CF_EDGE_HEADER?.trim() || 'x-edge-auth';
    const presented = header(headerName)?.trim();
    if (presented && this.secretsMatch(presented, edgeSecret)) {
      // Proven to have transited our Cloudflare edge: the client IP is trusted.
      return clientIp || 'unknown';
    }

    // Bypassed the edge (or forged headers): cannot trust any client IP. Pin all
    // such traffic to a single per-route bucket so it can't be rotated apart.
    return 'edge-unverified';
  }

  private secretsMatch(a: string, b: string): boolean {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) {
      return false;
    }
    return timingSafeEqual(bufA, bufB);
  }
}
