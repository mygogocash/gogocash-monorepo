/**
 * Canonical inventory of GoGoCash external partner callback/webhook routes
 * for #6428 (Stage 3 callback hold during database cutover freeze).
 *
 * All retry policies explicitly distinguish verified behavior (from GoGoCash
 * docs/code) vs `unknown` (partner external schedule not verified in repo).
 */

const textEncoder = new TextEncoder();

async function sha256Hex(input) {
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    typeof input === 'string' ? textEncoder.encode(input) : input,
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function tryParseJson(rawBody) {
  if (!rawBody || rawBody.length === 0) {
    return null;
  }
  try {
    const text = new TextDecoder().decode(rawBody);
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function firstQueryParam(searchParams, keys) {
  for (const key of keys) {
    const val = searchParams.get(key);
    if (val && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

export const PARTNER_CALLBACK_ROUTES = Object.freeze([
  {
    id: 'involve-postback',
    partner: 'Involve Asia',
    prefix: '/involve/*',
    methods: ['GET'],
    disposition: 'hold',
    matchPath: (pathname) => pathname === '/involve/postback',
    retryPolicy: {
      status: 'unknown',
      summary:
        'Unknown in repo docs/code; partner postback retry count and backoff must be treated as unverified, so hold is required.',
    },
    idempotencyKeyStrategy: 'query conversion_id / click_id / sha256 fallback',
    extractKey: (url) => firstQueryParam(url.searchParams, ['conversion_id', 'click_id']),
  },
  {
    id: 'involve-non-callback',
    partner: 'Involve Asia (interactive/admin)',
    prefix: '/involve/*',
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    disposition: 'passthrough',
    matchPath: (pathname) => pathname.startsWith('/involve/') && pathname !== '/involve/postback',
    retryPolicy: {
      status: 'verified',
      summary: 'Interactive/admin API routes; handled by origin maintenance gate, not external callback hold.',
    },
    idempotencyKeyStrategy: 'n/a (passthrough)',
    extractKey: () => null,
  },
  {
    id: 'accesstrade-postback',
    partner: 'Accesstrade',
    prefix: '/accesstrade/*',
    methods: ['GET', 'POST'],
    disposition: 'hold',
    matchPath: (pathname) => pathname === '/accesstrade/postback',
    retryPolicy: {
      status: 'unknown',
      summary:
        'Unknown in repo docs/code; partner postback retry behavior is unverified, so hold is required.',
    },
    idempotencyKeyStrategy: 'query/body conversion_id / sha256 fallback',
    extractKey: (url, json) =>
      firstQueryParam(url.searchParams, ['conversion_id', 'result_id']) ||
      (typeof json?.conversion_id === 'string' ? json.conversion_id : null),
  },
  {
    id: 'optimise-postback',
    partner: 'Optimise',
    prefix: '/optimise/*',
    methods: ['GET', 'POST'],
    disposition: 'hold',
    matchPath: (pathname) => pathname === '/optimise/postback',
    retryPolicy: {
      status: 'unknown',
      summary:
        'Unknown in repo docs/code; partner postback retry behavior is unverified, so hold is required.',
    },
    idempotencyKeyStrategy: 'query/body conversion_id / sha256 fallback',
    extractKey: (url, json) =>
      firstQueryParam(url.searchParams, ['conversion_id', 'ConversionID']) ||
      (typeof json?.conversion_id === 'string' ? json.conversion_id : null),
  },
  {
    id: 'impact-postback',
    partner: 'Impact',
    prefix: '/impact/*',
    methods: ['GET', 'POST'],
    disposition: 'hold',
    matchPath: (pathname) => pathname === '/impact/postback',
    retryPolicy: {
      status: 'unknown',
      summary:
        'Unknown in repo docs/code; partner postback retry behavior is unverified, so hold is required.',
    },
    idempotencyKeyStrategy: 'query/body ActionId / EventId / sha256 fallback',
    extractKey: (url, json) =>
      firstQueryParam(url.searchParams, ['ActionId', 'EventId', 'conversion_id']) ||
      (typeof json?.ActionId === 'string' ? json.ActionId : null),
  },
  {
    id: 'partner-v1-events',
    partner: 'Partner Ingest v1 (e.g. MiniPay)',
    prefix: '/partner/v1/*',
    methods: ['POST'],
    disposition: 'hold',
    matchPath: (pathname) => pathname === '/partner/v1/events',
    retryPolicy: {
      status: 'unknown',
      summary:
        'Caller-dependent retry policy (unknown schedule); server enforces idempotency via uniq_quest_outbox_source_event.',
    },
    idempotencyKeyStrategy: 'body.source_event_id / body.event_id / sha256 fallback',
    extractKey: (_url, json) =>
      (typeof json?.source_event_id === 'string' && json.source_event_id) ||
      (typeof json?.event_id === 'string' && json.event_id) ||
      null,
  },
  {
    id: 'sponsor-v1-partner-events',
    partner: 'Sponsor SaaS Webhook (OpenQuok)',
    prefix: '/v1/partner/*',
    methods: ['POST'],
    disposition: 'hold',
    matchPath: (pathname) => pathname === '/v1/partner/events',
    retryPolicy: {
      status: 'unknown',
      summary:
        'Partner retry schedule unknown in repo; server enforces idempotency via uniq_attribution_saas_idempotency (200 replay, 409 conflict).',
    },
    idempotencyKeyStrategy: 'body.idempotency_key / sha256 fallback',
    extractKey: (_url, json) =>
      typeof json?.idempotency_key === 'string' && json.idempotency_key ? json.idempotency_key : null,
  },
  {
    id: 'customer-billing-revenuecat',
    partner: 'RevenueCat',
    prefix: '/customer-billing/webhooks/*',
    methods: ['POST'],
    disposition: 'hold',
    matchPath: (pathname) => pathname === '/customer-billing/webhooks/revenuecat',
    retryPolicy: {
      status: 'unknown',
      summary:
        'Exact RevenueCat retry backoff unknown in repo docs; server deduplicates by event.id + body hash.',
    },
    idempotencyKeyStrategy: 'body.event.id / sha256 fallback',
    extractKey: (_url, json) =>
      typeof json?.event?.id === 'string' && json.event.id ? json.event.id : null,
  },
  {
    id: 'ads-rewarded-ssv',
    partner: 'Google AdMob SSV',
    prefix: '/ads/rewarded/*',
    methods: ['GET', 'POST'],
    disposition: 'hold',
    matchPath: (pathname) => pathname === '/ads/rewarded/ssv',
    retryPolicy: {
      status: 'verified',
      summary:
        'Verified in knowledge/rewards/rewarded-ads.md: 5 retries at 1-second intervals (~5s total), far shorter than a 15-30m freeze; hold is mandatory.',
    },
    idempotencyKeyStrategy: 'query/body transaction_id -> ssv:<transaction_id>',
    extractKey: (url, json) =>
      firstQueryParam(url.searchParams, ['transaction_id']) ||
      (typeof json?.transaction_id === 'string' ? json.transaction_id : null),
  },
  {
    id: 'ads-rewarded-interactive',
    partner: 'Google AdMob client permit/status',
    prefix: '/ads/rewarded/*',
    methods: ['GET', 'POST'],
    disposition: 'passthrough',
    matchPath: (pathname) =>
      pathname === '/ads/rewarded/permit' || pathname === '/ads/rewarded/status',
    retryPolicy: {
      status: 'verified',
      summary: 'Authenticated member endpoints, not external callbacks; handled by maintenance gate.',
    },
    idempotencyKeyStrategy: 'n/a (passthrough)',
    extractKey: () => null,
  },
  {
    id: 'webhooks-line-messaging',
    partner: 'LINE Messaging API',
    prefix: '/webhooks/*',
    methods: ['POST'],
    disposition: 'hold',
    matchPath: (pathname) => pathname === '/webhooks/line-messaging',
    retryPolicy: {
      status: 'unknown',
      summary: 'Exact LINE webhook retry schedule unknown in repo docs; hold protects inbound events.',
    },
    idempotencyKeyStrategy: 'events[0].webhookEventId / x-line-signature / sha256 fallback',
    extractKey: (_url, json, headers) =>
      (typeof json?.events?.[0]?.webhookEventId === 'string' && json.events[0].webhookEventId) ||
      headers.get('x-line-signature') ||
      null,
  },
  {
    id: 'webhooks-facebook-messenger-post',
    partner: 'Facebook Messenger',
    prefix: '/webhooks/*',
    methods: ['POST'],
    disposition: 'hold',
    matchPath: (pathname) => pathname === '/webhooks/facebook-messenger',
    retryPolicy: {
      status: 'unknown',
      summary: 'Exact Meta webhook retry schedule unknown in repo docs; hold protects inbound events.',
    },
    idempotencyKeyStrategy: 'entry[0].id / x-hub-signature-256 / sha256 fallback',
    extractKey: (_url, json, headers) =>
      (typeof json?.entry?.[0]?.id === 'string' && json.entry[0].id) ||
      headers.get('x-hub-signature-256') ||
      null,
  },
  {
    id: 'webhooks-facebook-messenger-verify',
    partner: 'Facebook Messenger verification challenge',
    prefix: '/webhooks/*',
    methods: ['GET'],
    disposition: 'passthrough',
    matchPath: (pathname) => pathname === '/webhooks/facebook-messenger',
    retryPolicy: {
      status: 'verified',
      summary: 'Read-only hub.challenge verification handshake; passthrough.',
    },
    idempotencyKeyStrategy: 'n/a (passthrough)',
    extractKey: () => null,
  },
  {
    id: 'webhooks-resend',
    partner: 'Resend / Svix',
    prefix: '/webhooks/*',
    methods: ['POST'],
    disposition: 'hold',
    matchPath: (pathname) => pathname === '/webhooks/resend',
    retryPolicy: {
      status: 'partial',
      summary:
        'Partial in resend-webhook.service.ts (EARLY_UNMATCHED_RETRY_MS=10m); full Svix backoff schedule unknown.',
    },
    idempotencyKeyStrategy: 'svix-id header / sha256 fallback',
    extractKey: (_url, _json, headers) => headers.get('svix-id') || null,
  },
]);

export function classifyCallbackRequest({ method, url }) {
  const upperMethod = String(method || 'GET').toUpperCase();
  const parsed = typeof url === 'string' ? new URL(url, 'https://placeholder.invalid') : url;
  const pathname = parsed.pathname;

  for (const route of PARTNER_CALLBACK_ROUTES) {
    if (route.methods.includes(upperMethod) && route.matchPath(pathname)) {
      return {
        matched: true,
        route,
        disposition: route.disposition,
      };
    }
  }

  return {
    matched: false,
    route: undefined,
    disposition: 'passthrough',
  };
}

export async function deriveRouteIdempotencyKey(route, { method, url, headers, rawBody }) {
  const parsed = typeof url === 'string' ? new URL(url, 'https://placeholder.invalid') : url;
  const normalizedHeaders = headers instanceof Headers ? headers : new Headers(headers || {});
  const json = tryParseJson(rawBody);
  const extracted = route?.extractKey ? route.extractKey(parsed, json, normalizedHeaders) : null;
  if (extracted) {
    return `${route.id}:${extracted}`;
  }

  const bodyDigest = await sha256Hex(rawBody || new Uint8Array(0));
  const fallbackDigest = await sha256Hex(
    `${String(method || 'GET').toUpperCase()}:${parsed.pathname}:${parsed.search}:${bodyDigest}`,
  );
  return `${route?.id || 'unknown'}:sha256:${fallbackDigest.slice(0, 32)}`;
}
