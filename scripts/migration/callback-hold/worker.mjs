import { classifyCallbackRequest, deriveRouteIdempotencyKey } from './partner-routes.mjs';
import { encryptHeldPayload, importHoldKey } from './crypto.mjs';

const textEncoder = new TextEncoder();

const SAFE_PASSTHROUGH_HEADER_ALLOWLIST = new Set([
  'accept',
  'authorization',
  'content-type',
  'svix-id',
  'svix-signature',
  'svix-timestamp',
  'user-agent',
  'x-gogo-signature',
  'x-hub-signature-256',
  'x-line-signature',
  'x-partner-credential-id',
  'x-partner-secret',
  'x-request-id',
  'x-revenuecat-webhook-signature',
  'x-signature',
  'x-timestamp',
]);

function extractSafeHeaders(headers) {
  const out = {};
  for (const [name, value] of headers.entries()) {
    const lower = name.toLowerCase();
    if (SAFE_PASSTHROUGH_HEADER_ALLOWLIST.has(lower)) {
      out[lower] = value;
    }
  }
  return out;
}

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function resolveSameOriginTarget(pathWithSearch, originUrl) {
  if (pathWithSearch.startsWith('//') || pathWithSearch.startsWith('/\\')) {
    return null;
  }
  const base = new URL(originUrl);
  const target = new URL(pathWithSearch, base);
  if (target.origin !== base.origin) {
    return null;
  }
  return target;
}

function forwardToOrigin(request, originUrl, fetchImpl) {
  if (!originUrl) {
    return new Response(JSON.stringify({ error: 'ORIGIN_URL_MISSING' }), {
      status: 502,
      headers: { 'content-type': 'application/json' },
    });
  }
  const incoming = new URL(request.url);
  const target = resolveSameOriginTarget(`${incoming.pathname}${incoming.search}`, originUrl);
  if (!target) {
    return new Response(JSON.stringify({ error: 'INVALID_ORIGIN_PATH' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }
  return fetchImpl(target.toString(), {
    method: request.method,
    headers: request.headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
  });
}

export function createCallbackHoldHandler({ fetchImpl = globalThis.fetch } = {}) {
  return {
    async fetch(request, env) {
      const classification = classifyCallbackRequest({
        method: request.method,
        url: request.url,
      });

      if (env?.FREEZE_HOLD_ACTIVE !== '1' || classification.disposition !== 'hold') {
        return forwardToOrigin(request, env?.ORIGIN_URL, fetchImpl);
      }

      if (!env?.HOLD_STORE || !env?.HOLD_ENCRYPTION_KEY) {
        return new Response(JSON.stringify({ error: 'HOLD_NOT_CONFIGURED' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }

      const key = await importHoldKey(env.HOLD_ENCRYPTION_KEY);
      const rawBody = new Uint8Array(await request.arrayBuffer());
      const parsedUrl = new URL(request.url);
      const idempotencyKey = await deriveRouteIdempotencyKey(classification.route, {
        method: request.method,
        url: parsedUrl,
        headers: request.headers,
        rawBody,
      });

      const seq = await env.HOLD_STORE.nextSeq();
      const receivedAt = new Date().toISOString();
      const envelope = {
        method: request.method,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        headers: extractSafeHeaders(request.headers),
        bodyBase64: bytesToBase64(rawBody),
        idempotencyKey,
      };

      const encrypted = await encryptHeldPayload({
        key,
        plaintextBytes: textEncoder.encode(JSON.stringify(envelope)),
        seq,
        route: classification.route.id,
        receivedAt,
      });

      const storeKey = `hold:${String(seq).padStart(12, '0')}`;
      await env.HOLD_STORE.put(storeKey, encrypted);

      return new Response(
        JSON.stringify({
          status: 'held',
          seq,
          route: classification.route.id,
        }),
        {
          status: 202,
          headers: {
            'content-type': 'application/json',
            'cache-control': 'no-store',
          },
        },
      );
    },
  };
}
