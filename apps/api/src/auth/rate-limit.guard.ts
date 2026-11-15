import { createHash } from 'crypto';
import { isIP } from 'net';

import {
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { isMaintenanceWritesFrozen } from '../common/maintenance-gate';
import { presentsAdminForwarderSecret } from './admin-forwarder.guard';
import { resolveClientIp } from './client-ip';
import {
  isThenable,
  rateLimitStoreFor,
  type RateLimitConsumeResult,
  type RateLimitHitStore,
} from './rate-limit.store';

/**
 * Per-IP rate limiter. Default storage is in-memory per Nest application
 * (isolated in tests via the Reflector identity). Production installs
 * MongoRateLimitHitStore (#2068) so API replicas share one budget.
 *
 * Applied via `@RateLimit({ windowMs, max })` on a route or on its controller
 * class; a handler-level decorator overrides a class-level one. Falls back to
 * the defaults below when neither is present.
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
  /**
   * For an unauthenticated route that names its target in the body (login:
   * `email`), budget each (client, normalized subject) pair at `max` and keep
   * a second per-client ceiling across all subjects. One client hammering an
   * account then cannot spend another client's budget for that account, and
   * rotating subjects from one client still stops at `maxPerClient`.
   *
   * A missing or non-string subject fails safe to the plain per-client `max`
   * bucket. The subject is hashed before it reaches a key or a log line.
   */
  bodySubject?: {
    field: string;
    maxPerClient: number;
  };
}

const DEFAULTS: RateLimitOptions = { windowMs: 60_000, max: 20 };

/** Client IP the admin server observed; trusted only with x-admin-forwarder. */
const ADMIN_CLIENT_IP_HEADER = 'x-admin-client-ip';
/** Longest subject value worth hashing; anything longer is not an email. */
const MAX_SUBJECT_LENGTH = 320;
/** Client keys that stand for many callers at once (see rateLimitClientKey). */
const SHARED_CLIENT_KEYS = new Set(['edge-unverified', 'forwarded-unknown']);

/** GET and HEAD only: the methods the freeze lets through without a count. */
export function isReadMethod(method: string | undefined): boolean {
  const upper = String(method).toUpperCase();
  return upper === 'GET' || upper === 'HEAD';
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly logger = new Logger(RateLimitGuard.name);

  constructor(private readonly reflector: Reflector) {}

  /**
   * Live lookup. Do not cache in the constructor: the Mongo store is
   * installed in RateLimitSharedModule.onModuleInit, after Nest has already
   * constructed every RateLimitGuard.
   */
  private store(): RateLimitHitStore {
    return rateLimitStoreFor(this.reflector);
  }

  canActivate(context: ExecutionContext): boolean | Promise<boolean> {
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
      body?: unknown;
      method?: string;
    }>();

    // #6406 decision 3A: while the write freeze is on, a read is not counted.
    // The counter is a database write, and the freeze must not write on a
    // read. This fails open for GET and HEAD only: every other method is
    // refused by the maintenance gate before a guard runs.
    if (isMaintenanceWritesFrozen() && isReadMethod(req.method)) return true;

    // Handler metadata wins over class metadata. A class-level budget still
    // buckets per route below (routeKey), unless it sets an explicit `key`.
    const opts =
      this.reflector.getAllAndOverride<RateLimitOptions>(RATE_LIMIT_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? DEFAULTS;

    // Two independent dimensions, composed: `opts.key` groups distinct Express
    // routes into one shared budget (see RateLimitOptions.key), while
    // `rateLimitClientKey` decides which client the budget belongs to.
    const routeKey = opts.key || req.route?.path || context.getHandler().name;
    const clientKey = rateLimitClientKey(req, () =>
      this.logger.warn(
        'CF_EDGE_SECRET not set: rate-limit client IP is header-derived and ' +
          'spoofable unless the origin is locked to Cloudflare. Set CF_EDGE_SECRET ' +
          'and add a Cloudflare Transform Rule injecting it.',
      ),
    );
    // A collapsed client key means every such caller shares one bucket (see
    // rateLimitClientKey). Surfaced in the 429 `bucket` so a shared-budget 429 is
    // distinguishable from a genuine per-client one.
    const sharedClient = SHARED_CLIENT_KEYS.has(clientKey);
    const clientKind = (base: string): string =>
      sharedClient ? `${base}:${clientKey}` : base;
    const now = Date.now();
    const principal = this.resolveAuthenticatedPrincipal(req);
    const configuredClientMax =
      opts.authenticatedPrincipal?.maxPerClient ?? Number.NaN;
    const principalConfigured =
      Number.isSafeInteger(configuredClientMax) && configuredClientMax > 0;
    const usesPrincipal = principal !== undefined && principalConfigured;
    const subject = usesPrincipal
      ? undefined
      : this.resolveBodySubject(req.body, opts.bodySubject);
    const buckets = usesPrincipal
      ? [
          {
            key: `${routeKey}::principal:${this.hashPrincipal(principal)}`,
            max: opts.max,
            kind: 'principal',
          },
          {
            key: `${routeKey}::client:${clientKey}`,
            max: configuredClientMax,
            kind: clientKind('client'),
          },
        ]
      : subject
        ? [
            {
              key: `${routeKey}::subject:${subject.hash}::client:${clientKey}`,
              max: opts.max,
              kind: clientKind('subject'),
            },
            {
              key: `${routeKey}::client:${clientKey}`,
              max: subject.maxPerClient,
              kind: clientKind('client'),
            },
          ]
        : [
            {
              key: `${routeKey}::${clientKey}`,
              max: opts.max,
              // A route that asked for a per-principal budget but got no principal
              // collapses all its authenticated members into this one client
              // bucket — the shared-budget failure mode. Name it `client-fallback`
              // so a 429 here says "the principal went missing", not "one client is
              // hot". Routes with no principal config keep the plain `client` kind.
              kind: clientKind(
                principalConfigured ? 'client-fallback' : 'client',
              ),
            },
          ];
    const reject = (blocked: {
      key: string;
      max: number;
      kind: string;
      recent: number[];
    }): never => {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(((blocked.recent[0] ?? now) + opts.windowMs - now) / 1000),
      );
      this.logger.warn(
        `rate-limit hit ${blocked.key} (${blocked.recent.length}/${blocked.max}) bucket=${blocked.kind}`,
      );
      throwRateLimited(context, retryAfterSeconds, blocked.kind);
    };

    // Sequential tryConsume: a principal reject must not consume the client
    // ceiling. A client-ceiling reject can spend one principal slot.
    const store = this.store();
    const consumeBucket = (
      bucket: (typeof buckets)[number],
    ): true | Promise<true> => {
      const result = store.tryConsume(
        bucket.key,
        now,
        opts.windowMs,
        bucket.max,
      );
      const apply = (consumed: RateLimitConsumeResult): true => {
        if (!consumed.allowed) {
          reject({ ...bucket, recent: consumed.recent });
        }
        return true;
      };
      if (isThenable(result)) {
        return result.then(apply);
      }
      return apply(result);
    };

    const first = consumeBucket(buckets[0]);
    if (isThenable(first)) {
      return (async () => {
        await first;
        if (buckets.length === 1) return true;
        await consumeBucket(buckets[1]);
        return true;
      })();
    }
    if (buckets.length === 1) return true;
    const second = consumeBucket(buckets[1]);
    if (isThenable(second)) {
      return second.then(() => true);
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

  /**
   * Hash of the normalized body subject (trimmed, lower-cased), or undefined
   * when the route has no valid `bodySubject` config or the body carries no
   * usable string. Guards run before validation, so the body is untrusted.
   */
  private resolveBodySubject(
    body: unknown,
    config: RateLimitOptions['bodySubject'],
  ): { hash: string; maxPerClient: number } | undefined {
    if (
      !config ||
      !Number.isSafeInteger(config.maxPerClient) ||
      config.maxPerClient <= 0 ||
      typeof body !== 'object' ||
      body === null
    ) {
      return undefined;
    }
    const value = (body as Record<string, unknown>)[config.field];
    if (typeof value !== 'string') return undefined;
    const normalized = value.trim().toLowerCase();
    if (!normalized || normalized.length > MAX_SUBJECT_LENGTH) return undefined;
    return {
      hash: this.hashPrincipal(normalized),
      maxPerClient: config.maxPerClient,
    };
  }

  private hashPrincipal(principal: string): string {
    return createHash('sha256').update(principal).digest('hex').slice(0, 24);
  }
}

/**
 * The 429 every budget in this layer answers with: `Retry-After` and the
 * `RATE_LIMITED` body, whose `bucket` says which budget refused. Shared by
 * RateLimitGuard and WebMcpBudgetGuard so the two cannot drift.
 */
export function throwRateLimited(
  context: ExecutionContext,
  retryAfterSeconds: number,
  bucket: string,
): never {
  const res = context.switchToHttp().getResponse?.<{
    setHeader?: (name: string, value: string | number) => void;
  }>();
  res?.setHeader?.('Retry-After', retryAfterSeconds);
  throw new HttpException(
    {
      code: 'RATE_LIMITED',
      message:
        "You're making requests too quickly. Please wait a moment and try again.",
      retry_after_seconds: retryAfterSeconds,
      bucket,
    },
    429,
  );
}

type ClientKeyRequest = {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
};

/**
 * SECURITY (prod-readiness F10): derive the per-client bucket key in a way an
 * attacker cannot rotate to defeat the limiter. Exported so the admin login
 * backoff (AdminLoginLockout) keys on the very same client identity.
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
 *    and call `onSpoofableConfig` in production, since the CF Transform Rule
 *    is an infra step.
 *
 * FE-1: our admin server reaches this API over Railway's private network, so
 * it never carries the edge secret. When `ADMIN_FORWARDER_SECRET` is set and
 * the request presents it, the admin server's `x-admin-client-ip` (the peer
 * Railway's edge observed) is the client, with IPv6 grouped by /64. Without a
 * valid IP it shares one `forwarded-unknown` bucket. A wrong or absent
 * forwarder secret earns no trust and falls through to the edge rules above.
 */
export function rateLimitClientKey(
  req: ClientKeyRequest | undefined,
  onSpoofableConfig?: () => void,
): string {
  const header = (name: string): string | undefined => {
    const v = req?.headers?.[name];
    return (Array.isArray(v) ? v[0] : v)?.toString();
  };

  if (presentsAdminForwarderSecret(req?.headers)) {
    const forwardedIp = header(ADMIN_CLIENT_IP_HEADER)?.trim().toLowerCase();
    return forwardedIp && isIP(forwardedIp)
      ? `fwd:${groupedClientIp(forwardedIp)}`
      : 'forwarded-unknown';
  }

  // #3478: the IP and the edge proof come from resolveClientIp, the one rule
  // the member sign-in log shares.
  const client = resolveClientIp(req);
  if (!client.edgeSecretSet) {
    // Not yet locked to the edge (infra TODO). Preserve prior behavior.
    if (process.env.NODE_ENV === 'production') onSpoofableConfig?.();
    return client.ip || 'unknown';
  }

  if (client.trusted) {
    // Proven to have transited our Cloudflare edge: the client IP is trusted.
    return client.ip || 'unknown';
  }

  // Bypassed the edge (or forged headers): cannot trust any client IP. Pin all
  // such traffic to a single per-route bucket so it can't be rotated apart.
  return 'edge-unverified';
}

/**
 * IPv4 as-is (IPv4-mapped IPv6 unwrapped). IPv6 collapses to its /64: one
 * subscriber routinely holds a whole /64, so per-address keys would let a
 * single client mint unlimited buckets. Input must already pass `isIP`.
 */
function groupedClientIp(ip: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (mapped) return mapped[1];
  if (isIP(ip) !== 6) return ip;
  const [head, tail] = ip.split('::');
  const headParts = head ? head.split(':') : [];
  let hextets = headParts;
  if (tail !== undefined) {
    const tailParts = tail ? tail.split(':') : [];
    const tailWidth = tailParts.reduce(
      (width, part) => width + (part.includes('.') ? 2 : 1),
      0,
    );
    hextets = [
      ...headParts,
      ...Array<string>(8 - headParts.length - tailWidth).fill('0'),
      ...tailParts,
    ];
  }
  const prefix = hextets
    .slice(0, 4)
    .map((hextet) => parseInt(hextet, 16).toString(16));
  return `${prefix.join(':')}::/64`;
}
