import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PARTNER_CALLBACK_ROUTES,
  classifyCallbackRequest,
} from './partner-routes.mjs';
import {
  encryptHeldPayload,
  decryptHeldPayload,
  importHoldKey,
} from './crypto.mjs';
import { createCallbackHoldHandler } from './worker.mjs';
import { replayHeldCallbacks } from './replay.mjs';

function makeMemoryHoldStore() {
  let seq = 0;
  const entries = new Map();
  return {
    async nextSeq() {
      seq += 1;
      return seq;
    },
    async put(key, value) {
      entries.set(key, value);
    },
    async list() {
      return [...entries.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => ({ key, value }));
    },
    async delete(key) {
      entries.delete(key);
    },
    size() {
      return entries.size;
    },
    rawEntries() {
      return [...entries.entries()];
    },
  };
}

function makeTestKeyBase64() {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    bytes[i] = (i * 7 + 13) & 0xff;
  }
  return Buffer.from(bytes).toString('base64');
}

function makeIdempotentOrigin() {
  const seenKeys = new Map();
  const applied = [];
  return {
    applied,
    async fetch(url, init = {}) {
      const parsed = new URL(url);
      const replayId = new Headers(init.headers).get('x-gogocash-replay-id');
      const bodyText = init.body ? Buffer.from(init.body).toString('utf8') : '';
      const dedupKey = `${init.method || 'GET'}:${parsed.pathname}:${parsed.search}:${bodyText}`;

      if (!seenKeys.has(dedupKey)) {
        seenKeys.set(dedupKey, replayId);
        applied.push({
          method: init.method || 'GET',
          path: parsed.pathname + parsed.search,
          body: bodyText,
          replayId,
        });
      }
      return new Response(JSON.stringify({ ok: true, idempotent: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  };
}

test('partner-routes covers all 9 callback prefixes with explicit retry policies and unknowns', () => {
  const requiredPrefixes = [
    '/involve/*',
    '/accesstrade/*',
    '/optimise/*',
    '/impact/*',
    '/partner/v1/*',
    '/v1/partner/*',
    '/customer-billing/webhooks/*',
    '/ads/rewarded/*',
    '/webhooks/*',
  ];
  const prefixes = new Set(PARTNER_CALLBACK_ROUTES.map((r) => r.prefix));
  for (const prefix of requiredPrefixes) {
    assert.ok(prefixes.has(prefix), `Missing prefix ${prefix}`);
  }
  for (const route of PARTNER_CALLBACK_ROUTES) {
    assert.ok(['hold', 'passthrough'].includes(route.disposition));
    assert.ok(['verified', 'partial', 'unknown'].includes(route.retryPolicy.status));
    assert.ok(route.retryPolicy.summary.length > 0);
  }
  const admob = PARTNER_CALLBACK_ROUTES.find((r) => r.id === 'ads-rewarded-ssv');
  assert.equal(admob?.retryPolicy.status, 'verified');
  const involve = PARTNER_CALLBACK_ROUTES.find((r) => r.id === 'involve-postback');
  assert.equal(involve?.retryPolicy.status, 'unknown');
});

test('crypto encrypts with AES-256-GCM + AAD and fails closed on tampered ciphertext, wrong key, or wrong AAD', async () => {
  const keyBytes = Buffer.from(makeTestKeyBase64(), 'base64');
  const key = await importHoldKey(keyBytes);
  const wrongKeyBytes = new Uint8Array(32).fill(0xaa);
  const wrongKey = await importHoldKey(wrongKeyBytes);

  const plaintext = new TextEncoder().encode(JSON.stringify({ secret: 'callback-body-123' }));
  const record = await encryptHeldPayload({
    key,
    plaintextBytes: plaintext,
    seq: 1,
    route: 'involve-postback',
    receivedAt: '2026-12-08T00:00:00.000Z',
  });

  assert.equal(record.alg, 'AES-256-GCM');
  assert.ok(!record.ciphertextBase64.includes('callback-body-123'));

  const decrypted = await decryptHeldPayload({ key, record });
  assert.equal(new TextDecoder().decode(decrypted), JSON.stringify({ secret: 'callback-body-123' }));

  await assert.rejects(
    () => decryptHeldPayload({ key: wrongKey, record }),
    /decrypt|auth|operation/i,
  );

  await assert.rejects(
    () =>
      decryptHeldPayload({
        key,
        record: { ...record, route: 'impact-postback' },
      }),
    /decrypt|auth|operation/i,
  );

  const tamperedBytes = Buffer.from(record.ciphertextBase64, 'base64');
  tamperedBytes[0] ^= 0xff;
  await assert.rejects(
    () =>
      decryptHeldPayload({
        key,
        record: { ...record, ciphertextBase64: tamperedBytes.toString('base64') },
      }),
    /decrypt|auth|operation/i,
  );

  await assert.rejects(() => importHoldKey(new Uint8Array(16)), /32 bytes/i);
});

test('(a) freeze holds encrypted bodies (no plaintext in ciphertext) and delivers once in arrival order after freeze', async () => {
  const store = makeMemoryHoldStore();
  const origin = makeIdempotentOrigin();
  const keyBase64 = makeTestKeyBase64();
  const handler = createCallbackHoldHandler({ fetchImpl: origin.fetch });
  const env = {
    FREEZE_HOLD_ACTIVE: '1',
    ORIGIN_URL: 'https://api.example.invalid',
    HOLD_ENCRYPTION_KEY: keyBase64,
    HOLD_STORE: store,
  };

  const req1 = new Request('https://edge.example.invalid/involve/postback?conversion_id=c-1&status=approved', {
    method: 'GET',
  });
  const req2 = new Request('https://edge.example.invalid/v1/partner/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ idempotency_key: 'oq-2', event: 'activated', secret_token: 'tok_plain_999' }),
  });

  const res1 = await handler.fetch(req1, env);
  const res2 = await handler.fetch(req2, env);

  assert.equal(res1.status, 202);
  assert.equal(res2.status, 202);
  assert.equal(origin.applied.length, 0);
  assert.equal(store.size(), 2);

  const res2Body = await res2.json();
  assert.equal(res2Body.status, 'held');
  assert.equal(res2Body.seq, 2);
  assert.ok(!JSON.stringify(res2Body).includes('tok_plain_999'));

  for (const [, stored] of store.rawEntries()) {
    const serialized = JSON.stringify(stored);
    assert.ok(!serialized.includes('tok_plain_999'));
    assert.ok(!serialized.includes('oq-2'));
  }

  const key = await importHoldKey(Buffer.from(keyBase64, 'base64'));
  const summary = await replayHeldCallbacks({
    store,
    key,
    targetOrigin: 'https://api.example.invalid',
    fetchImpl: origin.fetch,
  });

  assert.equal(summary.replayed, 2);
  assert.equal(summary.remaining, 0);
  assert.equal(store.size(), 0);
  assert.deepEqual(
    origin.applied.map((a) => a.path),
    ['/involve/postback?conversion_id=c-1&status=approved', '/v1/partner/events'],
  );
  assert.ok(origin.applied[0].replayId?.startsWith('hold-1-'));
  assert.ok(origin.applied[1].replayId?.startsWith('hold-2-'));
});

test('(b) replaying twice has one effect across every partner callback route class', async () => {
  const sampleRequests = [
    new Request('https://edge.example.invalid/involve/postback?conversion_id=inv-1', { method: 'GET' }),
    new Request('https://edge.example.invalid/accesstrade/postback?conversion_id=at-1', { method: 'POST', body: 'id=at-1' }),
    new Request('https://edge.example.invalid/optimise/postback?conversion_id=opt-1', { method: 'GET' }),
    new Request('https://edge.example.invalid/impact/postback?EventType=CONVERSION&ActionId=imp-1', { method: 'POST', body: 'ActionId=imp-1' }),
    new Request('https://edge.example.invalid/partner/v1/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source_event_id: 'p-1' }) }),
    new Request('https://edge.example.invalid/v1/partner/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idempotency_key: 'oq-1' }) }),
    new Request('https://edge.example.invalid/customer-billing/webhooks/revenuecat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: { id: 'rc-1' } }) }),
    new Request('https://edge.example.invalid/ads/rewarded/ssv?transaction_id=tx-1', { method: 'GET' }),
    new Request('https://edge.example.invalid/webhooks/line-messaging', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events: [{ webhookEventId: 'line-1' }] }) }),
    new Request('https://edge.example.invalid/webhooks/facebook-messenger', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ entry: [{ id: 'fb-1' }] }) }),
    new Request('https://edge.example.invalid/webhooks/resend', { method: 'POST', headers: { 'svix-id': 'svix-1', 'content-type': 'application/json' }, body: JSON.stringify({ type: 'email.sent' }) }),
  ];

  const store = makeMemoryHoldStore();
  const origin = makeIdempotentOrigin();
  const keyBase64 = makeTestKeyBase64();
  const handler = createCallbackHoldHandler({ fetchImpl: origin.fetch });
  const env = {
    FREEZE_HOLD_ACTIVE: '1',
    ORIGIN_URL: 'https://api.example.invalid',
    HOLD_ENCRYPTION_KEY: keyBase64,
    HOLD_STORE: store,
  };

  for (const req of sampleRequests) {
    const classified = classifyCallbackRequest({ method: req.method, url: req.url });
    assert.equal(classified.disposition, 'hold');
    const res = await handler.fetch(req, env);
    assert.equal(res.status, 202);
  }

  const snapshotBeforeFirstReplay = store.rawEntries().map(([k, v]) => [k, structuredClone(v)]);
  const key = await importHoldKey(Buffer.from(keyBase64, 'base64'));

  const first = await replayHeldCallbacks({
    store,
    key,
    targetOrigin: 'https://api.example.invalid',
    fetchImpl: origin.fetch,
  });
  assert.equal(first.replayed, sampleRequests.length);
  assert.equal(origin.applied.length, sampleRequests.length);

  for (const [k, v] of snapshotBeforeFirstReplay) {
    await store.put(k, v);
  }
  const second = await replayHeldCallbacks({
    store,
    key,
    targetOrigin: 'https://api.example.invalid',
    fetchImpl: origin.fetch,
  });
  assert.equal(second.replayed, sampleRequests.length);
  assert.equal(origin.applied.length, sampleRequests.length);
});

test('(c) replay deletes encrypted entry ONLY after 2xx and halts in order on 5xx', async () => {
  const store = makeMemoryHoldStore();
  const keyBase64 = makeTestKeyBase64();
  const handler = createCallbackHoldHandler({ fetchImpl: async () => new Response('ok') });
  const env = {
    FREEZE_HOLD_ACTIVE: '1',
    ORIGIN_URL: 'https://api.example.invalid',
    HOLD_ENCRYPTION_KEY: keyBase64,
    HOLD_STORE: store,
  };

  await handler.fetch(new Request('https://edge.example.invalid/involve/postback?conversion_id=1'), env);
  await handler.fetch(new Request('https://edge.example.invalid/impact/postback?ActionId=2'), env);
  await handler.fetch(new Request('https://edge.example.invalid/optimise/postback?conversion_id=3'), env);
  assert.equal(store.size(), 3);

  let call = 0;
  const key = await importHoldKey(Buffer.from(keyBase64, 'base64'));
  const halted = await replayHeldCallbacks({
    store,
    key,
    targetOrigin: 'https://api.example.invalid',
    fetchImpl: async () => {
      call += 1;
      if (call === 2) {
        return new Response('upstream error', { status: 503 });
      }
      return new Response('ok', { status: 200 });
    },
  });

  assert.equal(halted.replayed, 1);
  assert.equal(halted.haltedAtSeq, 2);
  assert.equal(halted.status, 503);
  assert.equal(halted.remaining, 2);
  assert.equal(store.size(), 2);

  const resumed = await replayHeldCallbacks({
    store,
    key,
    targetOrigin: 'https://api.example.invalid',
    fetchImpl: async () => new Response('ok', { status: 200 }),
  });
  assert.equal(resumed.replayed, 2);
  assert.equal(resumed.remaining, 0);
  assert.equal(store.size(), 0);
});

test('(e) passthrough when FREEZE_HOLD_ACTIVE !== "1" or route is passthrough', async () => {
  const store = makeMemoryHoldStore();
  const seen = [];
  const handler = createCallbackHoldHandler({
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), method: init?.method });
      return new Response('origin-ok', { status: 200 });
    },
  });

  const resOff = await handler.fetch(
    new Request('https://edge.example.invalid/involve/postback?conversion_id=1', { method: 'GET' }),
    {
      FREEZE_HOLD_ACTIVE: '0',
      ORIGIN_URL: 'https://api.example.invalid',
      HOLD_STORE: store,
    },
  );
  assert.equal(resOff.status, 200);
  assert.equal(store.size(), 0);
  assert.equal(seen.length, 1);

  const resChallenge = await handler.fetch(
    new Request('https://edge.example.invalid/webhooks/facebook-messenger?hub.mode=subscribe', { method: 'GET' }),
    {
      FREEZE_HOLD_ACTIVE: '1',
      ORIGIN_URL: 'https://api.example.invalid',
      HOLD_ENCRYPTION_KEY: makeTestKeyBase64(),
      HOLD_STORE: store,
    },
  );
  assert.equal(resChallenge.status, 200);
  assert.equal(store.size(), 0);
  assert.equal(seen.length, 2);
});

test('preserves partner auth and HMAC headers encrypted across hold and replay', async () => {
  const store = makeMemoryHoldStore();
  const replayedHeaders = [];
  const keyBase64 = makeTestKeyBase64();
  const handler = createCallbackHoldHandler({ fetchImpl: async () => new Response('ok') });
  const env = {
    FREEZE_HOLD_ACTIVE: '1',
    ORIGIN_URL: 'https://api.example.invalid',
    HOLD_ENCRYPTION_KEY: keyBase64,
    HOLD_STORE: store,
  };

  const resPartner = await handler.fetch(
    new Request('https://edge.example.invalid/partner/v1/events', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer partner-secret-jwt',
        'x-partner-credential-id': 'cred-123',
        'x-partner-secret': 'sec-456',
      },
      body: JSON.stringify({ source_event_id: 'evt-hdr-1' }),
    }),
    env,
  );
  const resSponsor = await handler.fetch(
    new Request('https://edge.example.invalid/v1/partner/events', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer sponsor-jwt',
        'x-gogo-signature': 'hmac-gogo-789',
      },
      body: JSON.stringify({ idempotency_key: 'oq-hdr-1' }),
    }),
    env,
  );
  const resRc = await handler.fetch(
    new Request('https://edge.example.invalid/customer-billing/webhooks/revenuecat', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer rc-bearer-000',
        'x-revenuecat-webhook-signature': 'rc-sig-abc',
      },
      body: JSON.stringify({ event: { id: 'rc-hdr-1' } }),
    }),
    env,
  );

  for (const res of [resPartner, resSponsor, resRc]) {
    assert.equal(res.status, 202);
    const bodyText = await res.text();
    assert.ok(!bodyText.includes('partner-secret-jwt'));
    assert.ok(!bodyText.includes('sec-456'));
    assert.ok(!bodyText.includes('hmac-gogo-789'));
    assert.ok(!bodyText.includes('rc-sig-abc'));
  }

  for (const [, stored] of store.rawEntries()) {
    const serialized = JSON.stringify(stored);
    assert.ok(!serialized.includes('partner-secret-jwt'));
    assert.ok(!serialized.includes('sec-456'));
    assert.ok(!serialized.includes('hmac-gogo-789'));
    assert.ok(!serialized.includes('rc-sig-abc'));
  }

  const key = await importHoldKey(Buffer.from(keyBase64, 'base64'));
  await replayHeldCallbacks({
    store,
    key,
    targetOrigin: 'https://api.example.invalid',
    fetchImpl: async (_url, init) => {
      replayedHeaders.push(Object.fromEntries(new Headers(init.headers).entries()));
      return new Response('ok', { status: 200 });
    },
  });

  assert.equal(replayedHeaders[0]['x-partner-credential-id'], 'cred-123');
  assert.equal(replayedHeaders[0]['x-partner-secret'], 'sec-456');
  assert.equal(replayedHeaders[0].authorization, 'Bearer partner-secret-jwt');
  assert.equal(replayedHeaders[1]['x-gogo-signature'], 'hmac-gogo-789');
  assert.equal(replayedHeaders[1].authorization, 'Bearer sponsor-jwt');
  assert.equal(replayedHeaders[2]['x-revenuecat-webhook-signature'], 'rc-sig-abc');
  assert.equal(replayedHeaders[2].authorization, 'Bearer rc-bearer-000');
});

test('rejects protocol-relative //host SSRF override in worker forward and replay', async () => {
  const store = makeMemoryHoldStore();
  let called = false;
  const handler = createCallbackHoldHandler({
    fetchImpl: async () => {
      called = true;
      return new Response('ok');
    },
  });

  const resSsrf = await handler.fetch(
    new Request('https://edge.example.invalid//attacker.invalid/steal', { method: 'GET' }),
    {
      FREEZE_HOLD_ACTIVE: '0',
      ORIGIN_URL: 'https://api.example.invalid',
      HOLD_STORE: store,
    },
  );
  assert.equal(resSsrf.status, 400);
  assert.equal(called, false);

  const keyBytes = Buffer.from(makeTestKeyBase64(), 'base64');
  const key = await importHoldKey(keyBytes);
  const badRecord = await encryptHeldPayload({
    key,
    plaintextBytes: new TextEncoder().encode(
      JSON.stringify({
        method: 'GET',
        path: '//attacker.invalid/steal',
        headers: {},
        bodyBase64: '',
        idempotencyKey: 'bad-1',
      }),
    ),
    seq: 1,
    route: 'involve-postback',
    receivedAt: '2026-12-08T00:00:00.000Z',
  });
  await store.put('hold:000000000001', badRecord);

  await assert.rejects(
    () =>
      replayHeldCallbacks({
        store,
        key,
        targetOrigin: 'https://api.example.invalid',
        fetchImpl: async () => {
          called = true;
          return new Response('ok');
        },
      }),
    /non-relative replay path/i,
  );
  assert.equal(called, false);
});
