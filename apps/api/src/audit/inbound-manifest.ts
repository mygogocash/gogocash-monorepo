import type {
  ApiRouteClassification,
  ApiRouteInventory,
  ApiRouteInventoryRow,
} from './api-route-inventory';

/**
 * Inbound provider manifest (#3039, plan §9.1). During a migration write
 * freeze, a provider callback that is refused and never retried is lost for
 * good, so every inbound provider route gets a cutover strategy here, and
 * sweepInboundManifest fails when a public, internal or partner-scoped write
 * route, or any raw-body route, is classified nowhere.
 *
 * Route facts (classification, guards, raw_body) come from the route
 * inventory; this file adds only what the inventory cannot know. Values are
 * descriptive and value-free: no hostnames, tokens or ids.
 */
export const INBOUND_MANIFEST_SCHEMA = 'gogocash.inbound-manifest.v1' as const;

export type InboundStrategy =
  /** Return 200 and store the request byte-exact; drain FIFO after the window. */
  | 'edge-hold'
  /** Refuse with non-2xx; the provider retries with fresh signatures. */
  | 'provider-retry'
  /** Enforce the signature before the window, then hold byte-exact. */
  | 'enforce-then-hold'
  /** Hold byte-exact; drain within the provider's replay window. */
  | 'hold'
  /** Stop issuing permits before T-0; redemption stays on. */
  | 'stop-issuance'
  /** A handshake that writes nothing. */
  | 'no-write';

export interface InboundProviderRoute {
  readonly provider: string;
  readonly auth: string;
  readonly writes: readonly string[];
  readonly strategy: InboundStrategy;
  readonly preconditions: readonly string[];
  readonly unverified: readonly string[];
}

const POSTBACK: Omit<InboundProviderRoute, 'provider'> = {
  auth: 'query-token guard',
  writes: ['conversions'],
  strategy: 'edge-hold',
  preconditions: [
    'the hold runs on every ingress, the direct service host included',
  ],
  unverified: [],
};

/** Keyed "METHOD /path", as the route inventory spells it. */
const INBOUND_PROVIDER_ROUTES: Readonly<Record<string, InboundProviderRoute>> =
  {
    'GET /involve/postback': { provider: 'involve', ...POSTBACK },
    'GET /accesstrade/postback': { provider: 'accesstrade', ...POSTBACK },
    'POST /accesstrade/postback': { provider: 'accesstrade', ...POSTBACK },
    'GET /optimise/postback': { provider: 'optimise', ...POSTBACK },
    'POST /optimise/postback': { provider: 'optimise', ...POSTBACK },
    'POST /customer-billing/webhooks/revenuecat': {
      provider: 'revenuecat',
      auth: 'authorization header and signature, 300 s window',
      writes: ['revenuecat inbox'],
      strategy: 'provider-retry',
      preconditions: [
        'the window plus the drain fit inside the retry schedule',
      ],
      unverified: [
        'RevenueCat retry schedule, to confirm in the provider docs at build',
      ],
    },
    'POST /commerce/payments/stripe/webhook': {
      provider: 'stripe',
      auth: 'stripe-signature, 5 min tolerance',
      writes: ['orders', 'payments', 'carts', 'reservations'],
      strategy: 'provider-retry',
      preconditions: [],
      unverified: [],
    },
    'POST /spend/bank-link/callbacks': {
      provider: 'saltedge',
      auth: 'RSA signature',
      writes: ['spend'],
      strategy: 'enforce-then-hold',
      preconditions: [
        'the signature is enforced before the window: the callback accepts unsigned requests when its verification key is unconfigured',
      ],
      unverified: [
        'whether the signature carries a timestamp, which decides hold vs retry',
      ],
    },
    'POST /webhooks/line-messaging': {
      provider: 'line',
      auth: 'x-line-signature',
      writes: ['support'],
      strategy: 'hold',
      preconditions: ['LINE redelivery is turned on first (off by default)'],
      unverified: [],
    },
    'POST /webhooks/facebook-messenger': {
      provider: 'facebook-messenger',
      auth: 'x-hub-signature-256',
      writes: ['support'],
      strategy: 'hold',
      preconditions: [],
      unverified: ['Messenger retry behaviour'],
    },
    'GET /webhooks/facebook-messenger': {
      provider: 'facebook-messenger',
      auth: 'verify token',
      writes: [],
      strategy: 'no-write',
      preconditions: [],
      unverified: [],
    },
    'GET /ads/rewarded/ssv': {
      provider: 'admob-ssv',
      auth: 'server-side verification signature, 15 min permit TTL',
      writes: ['rewarded ad permits', 'points'],
      strategy: 'stop-issuance',
      preconditions: [
        'permit issuance stops at least 15 min before T-0 behind an issue-vs-redeem gate; disabling rewarded ads instead would drop mints',
      ],
      unverified: [],
    },
    'POST /ads/rewarded/ssv': {
      provider: 'admob-ssv',
      auth: 'server-side verification signature, 15 min permit TTL',
      writes: ['rewarded ad permits', 'points'],
      strategy: 'stop-issuance',
      preconditions: [
        'permit issuance stops at least 15 min before T-0 behind an issue-vs-redeem gate; disabling rewarded ads instead would drop mints',
      ],
      unverified: [],
    },
    'POST /partner/v1/events': {
      provider: 'partner-ingest',
      auth: 'partner credential guard, 24 h replay window',
      writes: ['partner receipts', 'quest outbox'],
      strategy: 'hold',
      preconditions: ['the hold drains within the 24 h replay window'],
      unverified: ['whether signature freshness allows a hold'],
    },
    'POST /v1/partner/events': {
      provider: 'sponsor-partner-events',
      auth: 'bearer token and HMAC signature',
      writes: ['sponsor attribution'],
      strategy: 'hold',
      preconditions: [],
      unverified: [],
    },
  };

/**
 * Strategies whose Nest (or edge) path stores the request during a hold
 * window (#3011 X5). Provider-retry and stop-issuance stay on their live
 * handlers; no-write handshakes never capture.
 */
export const HELD_INBOUND_STRATEGIES: ReadonlySet<InboundStrategy> = new Set([
  'edge-hold',
  'hold',
  'enforce-then-hold',
]);

/** Provider routes the inbound hold captures when `INBOUND_HOLD_ENABLED=1`. */
export function holdListedProviderRoutes(): Readonly<
  Record<string, InboundProviderRoute>
> {
  return Object.fromEntries(
    Object.entries(INBOUND_PROVIDER_ROUTES).filter(([, route]) =>
      HELD_INBOUND_STRATEGIES.has(route.strategy),
    ),
  );
}

export type NotInboundReason =
  /** A member signs in or refreshes a session from the first-party app. */
  | 'member-auth'
  /** Staff sign in or manage an admin session. */
  | 'admin-auth'
  /** A first-party app request, not a provider callback. */
  | 'first-party-app'
  /** An internal caller with its own credential, refused during the window. */
  | 'internal-caller'
  /** The handler writes nothing. */
  | 'no-write';

/** Public, internal or partner-scoped write routes that are not inbound providers. */
const NOT_INBOUND_WRITE_ROUTES: Readonly<Record<string, NotInboundReason>> = {
  'POST /admin/accept-invite': 'admin-auth',
  'POST /admin/forgot-password': 'admin-auth',
  'POST /admin/login': 'admin-auth',
  'POST /admin/reset-password': 'admin-auth',
  'POST /admin/session/logout': 'admin-auth',
  'POST /admin/session/mcp/exchange': 'admin-auth',
  'POST /admin/session/native/login': 'admin-auth',
  'POST /admin/session/native/logout': 'admin-auth',
  'POST /admin/session/native/refresh': 'admin-auth',
  'POST /admin/session/refresh': 'admin-auth',
  'POST /auth/email/request-otp': 'member-auth',
  'POST /auth/email/verify-otp': 'member-auth',
  'POST /auth/line-login': 'member-auth',
  'POST /auth/log-in': 'member-auth',
  'POST /auth/log-in/telegram': 'member-auth',
  'POST /auth/log-in/telegram-miniapp': 'member-auth',
  'POST /auth/minipay-siwe': 'member-auth',
  'POST /auth/mobile/callback': 'member-auth',
  'POST /auth/mobile/init': 'member-auth',
  'POST /auth/refresh': 'member-auth',
  'POST /auth/register': 'member-auth',
  'DELETE /user/referral-view': 'first-party-app',
  'POST /compare/rank': 'first-party-app',
  // #2587 — public by default; member-only while GOLINK_PREVIEW_REQUIRE_SIGNIN=1.
  'POST /golink/preview': 'first-party-app',
  'POST /offer/coupons/{couponId}/events': 'first-party-app',
  'POST /pdpa/consent': 'first-party-app',
  'POST /point/quest-tasks/events': 'first-party-app',
  'POST /user/referral-link-open': 'first-party-app',
  'POST /user/referral-step': 'first-party-app',
  'POST /involve/create-affiliate-ai/{email}': 'internal-caller',
  'POST /point': 'no-write',
};

export interface InboundManifestRow extends InboundProviderRoute {
  readonly key: string;
  readonly method: string;
  readonly path: string;
  readonly classification: ApiRouteClassification;
  readonly guards: readonly string[];
  readonly raw_body: boolean;
}

export interface InboundManifest {
  readonly schema: typeof INBOUND_MANIFEST_SCHEMA;
  readonly routes: readonly InboundManifestRow[];
}

export type InboundFindingCode =
  | 'UNCLASSIFIED_WRITE_ROUTE'
  | 'STALE_ROW'
  | 'ROUTE_FACT_DRIFT'
  /** The maintenance guard would refuse a held callback, or pass a retried one. */
  | 'MAINTENANCE_MISMATCH';

/** Strategies whose callback must reach its handler during the window. */
const OPEN_DURING_WINDOW: ReadonlySet<InboundStrategy> = new Set([
  'edge-hold',
  'hold',
  'enforce-then-hold',
  'stop-issuance',
]);

export interface InboundFinding {
  readonly code: InboundFindingCode;
  readonly key: string;
}

const routeKey = (route: Pick<ApiRouteInventoryRow, 'method' | 'path'>) =>
  `${route.method} ${route.path}`;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const NON_MEMBER: ReadonlySet<ApiRouteClassification> = new Set([
  'public',
  'internal',
  'partner-scoped',
]);

/** A route the sweep requires a classification for. */
function needsClassification(route: ApiRouteInventoryRow): boolean {
  if (route.raw_body) return true;
  return (
    !SAFE_METHODS.has(route.method) && NON_MEMBER.has(route.classification)
  );
}

/**
 * The manifest for this inventory: one row per provider route the inventory
 * still has, with the inventory's facts. No source revision, so the
 * committed file changes only when a route or its strategy does.
 */
export function buildInboundManifest(
  inventory: ApiRouteInventory,
  providers: Readonly<
    Record<string, InboundProviderRoute>
  > = INBOUND_PROVIDER_ROUTES,
): InboundManifest {
  const byKey = new Map(
    inventory.routes.map((route) => [routeKey(route), route]),
  );
  const routes = Object.keys(providers)
    .filter((key) => byKey.has(key))
    .sort()
    .map((key) => {
      const route = byKey.get(key)!;
      return {
        key,
        method: route.method,
        path: route.path,
        classification: route.classification,
        guards: [...route.guards],
        raw_body: route.raw_body,
        ...providers[key]!,
      };
    });
  return { schema: INBOUND_MANIFEST_SCHEMA, routes };
}

/** Findings by code and route key only; never a value. */
export function sweepInboundManifest(
  inventory: ApiRouteInventory,
  manifest: InboundManifest,
  notInbound: Readonly<
    Record<string, NotInboundReason>
  > = NOT_INBOUND_WRITE_ROUTES,
): InboundFinding[] {
  const findings: InboundFinding[] = [];
  const byKey = new Map(
    inventory.routes.map((route) => [routeKey(route), route]),
  );
  const classified = new Set([
    ...manifest.routes.map((row) => row.key),
    ...Object.keys(notInbound),
  ]);

  for (const route of inventory.routes) {
    if (needsClassification(route) && !classified.has(routeKey(route))) {
      findings.push({ code: 'UNCLASSIFIED_WRITE_ROUTE', key: routeKey(route) });
    }
  }
  for (const row of manifest.routes) {
    const route = byKey.get(row.key);
    if (route === undefined) {
      findings.push({ code: 'STALE_ROW', key: row.key });
    } else if (
      route.classification !== row.classification ||
      route.raw_body !== row.raw_body ||
      route.guards.join('\n') !== row.guards.join('\n')
    ) {
      findings.push({ code: 'ROUTE_FACT_DRIFT', key: row.key });
    } else if (
      (OPEN_DURING_WINDOW.has(row.strategy) &&
        route.maintenance !== 'exempt') ||
      (row.strategy === 'provider-retry' && route.maintenance !== 'refuse')
    ) {
      findings.push({ code: 'MAINTENANCE_MISMATCH', key: row.key });
    }
  }
  for (const key of Object.keys(notInbound)) {
    if (!byKey.has(key)) findings.push({ code: 'STALE_ROW', key });
  }
  return findings.sort((a, b) =>
    a.key === b.key ? a.code.localeCompare(b.code) : a.key.localeCompare(b.key),
  );
}
