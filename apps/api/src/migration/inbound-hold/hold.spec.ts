import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createInboundHold,
  decryptHoldPayload,
  describeInboundHoldMode,
  encryptHoldPayload,
  holdListedRoutes,
  holdPostbacksReceived,
  inboundHoldCanary,
  memoryHoldStore,
  parseHoldKey,
  readHoldKeyFile,
  readInboundHoldMode,
} from './index';

const KEY = parseHoldKey(Buffer.alloc(32, 7).toString('hex'));

describe('inbound hold (X5)', () => {
  it('is off unless INBOUND_HOLD_ENABLED is exactly 1', () => {
    expect(readInboundHoldMode({}).enabled).toBe(false);
    expect(readInboundHoldMode({ INBOUND_HOLD_ENABLED: 'true' }).enabled).toBe(
      false,
    );
    expect(readInboundHoldMode({ INBOUND_HOLD_ENABLED: '1' }).enabled).toBe(
      true,
    );
    expect(describeInboundHoldMode({})).toContain('mode=off');
    expect(describeInboundHoldMode({ INBOUND_HOLD_ENABLED: '1' })).toContain(
      'mode=on',
    );
  });

  it('lists hold strategies from the inbound provider table', () => {
    const routes = holdListedRoutes();
    expect(routes.some((r) => r.key === 'GET /involve/postback')).toBe(true);
    expect(routes.some((r) => r.key === 'POST /webhooks/line-messaging')).toBe(
      true,
    );
    expect(
      routes.some((r) => r.key === 'POST /commerce/payments/stripe/webhook'),
    ).toBe(false);
  });

  it('encrypts byte-exact and round-trips', () => {
    const body = Buffer.from('a=1&b=2', 'utf8');
    const cipher = encryptHoldPayload(KEY, body);
    expect(Buffer.from(cipher).equals(body)).toBe(false);
    expect(Buffer.from(decryptHoldPayload(KEY, cipher)).equals(body)).toBe(
      true,
    );
  });

  it('when off, capture never holds', async () => {
    const hold = createInboundHold({
      enabled: false,
      key: KEY,
      store: memoryHoldStore(),
    });
    const result = await hold.capture({
      method: 'GET',
      path: '/involve/postback',
      rawBody: Buffer.from('x=1'),
    });
    expect(result).toEqual({ held: false });
  });

  it('when on, captures FIFO per provider and drain marks ingested', async () => {
    const store = memoryHoldStore();
    const hold = createInboundHold({
      enabled: true,
      key: KEY,
      store,
    });
    const first = await hold.capture({
      method: 'GET',
      path: '/involve/postback',
      rawBody: Buffer.from('order=1'),
      capturedAt: new Date('2026-10-08T00:00:00.000Z'),
    });
    const second = await hold.capture({
      method: 'GET',
      path: '/involve/postback',
      rawBody: Buffer.from('order=2'),
      capturedAt: new Date('2026-10-08T00:00:01.000Z'),
    });
    expect(first.held && second.held).toBe(true);
    if (!first.held || !second.held) return;

    const seen: string[] = [];
    const report = await hold.drain({
      provider: 'involve',
      handler: async ({ rawBody }) => {
        seen.push(Buffer.from(rawBody).toString('utf8'));
      },
      now: new Date('2026-10-08T00:01:00.000Z'),
    });
    expect(seen).toEqual(['order=1', 'order=2']);
    expect(report.ingested).toBe(2);
    expect(report.pending).toBe(0);
    const counts = await hold.counts();
    expect(counts).toEqual({ held: 2, ingested: 2, pending: 0 });
  });

  it('counts received in a window for the postback monitor input', async () => {
    const store = memoryHoldStore();
    const hold = createInboundHold({
      enabled: true,
      key: KEY,
      store,
    });
    await hold.capture({
      method: 'GET',
      path: '/involve/postback',
      rawBody: Buffer.from('a'),
      capturedAt: new Date('2026-10-08T12:00:00.000Z'),
    });
    await hold.capture({
      method: 'GET',
      path: '/involve/postback',
      rawBody: Buffer.from('b'),
      capturedAt: new Date('2026-10-08T12:20:00.000Z'),
    });
    const received = await holdPostbacksReceived(hold, {
      since: new Date('2026-10-08T11:55:00.000Z'),
      until: new Date('2026-10-08T12:10:00.000Z'),
    });
    expect(received).toBe(1);
    expect(
      await holdPostbacksReceived(null, {
        since: new Date('2026-10-08T11:55:00.000Z'),
        until: new Date('2026-10-08T12:10:00.000Z'),
      }),
    ).toBe(0);
  });

  it('canary answers 200 only when the hold is on', async () => {
    const store = memoryHoldStore();
    const on = createInboundHold({ enabled: true, key: KEY, store });
    const off = createInboundHold({
      enabled: false,
      key: KEY,
      store: memoryHoldStore(),
    });
    expect(
      (await inboundHoldCanary(on, { enabled: true }).probe()).status,
    ).toBe(200);
    expect(
      (await inboundHoldCanary(off, { enabled: false }).probe()).status,
    ).toBe(0);
  });

  it('refuses a world-readable key file', () => {
    const dir = join(tmpdir(), `hold-key-${randomBytes(4).toString('hex')}`);
    mkdirSync(dir, { mode: 0o700 });
    const path = join(dir, 'key');
    try {
      writeFileSync(path, Buffer.alloc(32, 1).toString('hex'), { mode: 0o644 });
      expect(() => readHoldKeyFile(path)).toThrow(/HOLD_KEY_MISSING/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
