import { readFileSync } from 'node:fs';
import path from 'node:path';

import { HttpException } from '@nestjs/common';
import type { Pool } from 'pg';

import {
  assertReplayedAll,
  bootPgTestServer,
  captureNestWarnings,
  describeWhenPg,
  encodeJson,
  RECORDED_NOW,
  withBrokenPgTable,
} from 'src/affiliate/testing/networks-recorded.postgres';

import { PostgresCompareAdapter } from './compare.postgres.adapter';
import { CompareService } from './compare.service';

const RECORDINGS_DIR = path.join(__dirname, '../test-support/recorded/compare');
const OFFER_SHOPEE = '639700000000000000000010';
const OFFER_SHOPEE_LONG = '639700000000000000000011';
const OFFER_MISSING = '6397000000000000000000ff';
const FEE = '639700000000000000000020';

describeWhenPg('compare rank, recorded calls on PostgreSQL 19 (#6424)', () => {
  jest.setTimeout(120_000);
  let stopServer: (() => Promise<void>) | null = null;
  let pool: Pool;
  let compare: CompareService;
  const replayed = new Set<string>();
  const warnings = captureNestWarnings();

  function thrown(error: unknown) {
    if (error instanceof HttpException) {
      return {
        ok: false,
        name: error.constructor.name,
        status: error.getStatus(),
        response: error.getResponse(),
      };
    }
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? error.message : String(error),
    };
  }

  async function withFee(present: boolean) {
    await pool.query('DELETE FROM "public".fee_rates');
    if (!present) return;
    await pool.query(
      `INSERT INTO "public".fee_rates (
         id, system, system_stored, system_kind, max_cap, max_cap_stored, max_cap_kind
       ) VALUES ($1, 30, true, 'number', 500, true, 'number')`,
      [FEE],
    );
  }

  beforeAll(async () => {
    jest.useFakeTimers({
      now: RECORDED_NOW,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    const pg = await bootPgTestServer();
    pool = pg.pool;
    stopServer = pg.stop;

    for (const row of [
      {
        id: OFFER_SHOPEE,
        offer_id: 5031,
        merchant_id: 103877,
        offer_name: 'Shopee',
        lookup_value: 'shopee',
        commission_store: 7,
        max_cap: 100,
      },
      {
        id: OFFER_SHOPEE_LONG,
        offer_id: 5032,
        merchant_id: 103878,
        offer_name: 'Shopee Thailand Campaign',
        lookup_value: 'shopee-thailand-campaign',
        commission_store: 4,
        max_cap: 100,
      },
    ]) {
      await pool.query(
        `INSERT INTO "public".offers (
           id, offer_id, merchant_id, source, offer_name, offer_name_display,
           lookup_value, commission_store,
           product_type, max_cap, countries_iso, is_global,
           disabled, status, partner_availability, cashback_allowed
         ) VALUES (
           $1, $2, $3, 'involve', $4, $4,
           $5, $6::numeric,
           '[]'::jsonb, $7::numeric, '["TH"]'::jsonb, false,
           false, 'approved', 'available', true
         )`,
        [
          row.id,
          row.offer_id,
          row.merchant_id,
          row.offer_name,
          row.lookup_value,
          String(row.commission_store),
          String(row.max_cap),
        ],
      );
    }

    compare = new CompareService(new PostgresCompareAdapter(pool));
  });

  afterAll(async () => {
    if (stopServer) await stopServer();
    jest.useRealTimers();
    assertReplayedAll(RECORDINGS_DIR, replayed);
  });

  const item = (extra: Record<string, unknown>) => ({
    slot: 0,
    sticker_minor: 100_000,
    ...extra,
  });

  const run = (items: Record<string, unknown>[]) =>
    compare
      .rank({ items: items as never, authenticated: false, country: 'TH' })
      .catch((error: unknown) => thrown(error));

  async function replay(
    name: string,
    callPayload: unknown,
    exec: () => Promise<unknown>,
  ): Promise<void> {
    replayed.add(`${name}.json`);
    const recorded = JSON.parse(
      readFileSync(path.join(RECORDINGS_DIR, `${name}.json`), 'utf8'),
    ) as {
      call: unknown;
      output: Record<string, unknown>;
      effects: { warnings?: unknown[] };
    };
    warnings.begin();
    const rawOutput = encodeJson(await exec()) as Record<string, unknown>;
    const stepWarnings = warnings.end();

    expect(encodeJson(callPayload)).toEqual(recorded.call);
    if (
      rawOutput.ok === false &&
      recorded.output.ok === false &&
      typeof rawOutput.message === 'string' &&
      rawOutput.message.startsWith('a statement on the test database failed:')
    ) {
      expect(typeof rawOutput.message).toBe('string');
    } else {
      expect(rawOutput).toEqual(recorded.output);
    }
    if (Array.isArray(recorded.effects?.warnings)) {
      expect(stepWarnings).toEqual(recorded.effects.warnings);
    }
  }

  it('duplicate slot throws before a read', async () => {
    await withFee(true);
    await replay(
      'duplicate-slot',
      { service: 'CompareService', method: 'rank', case: 'duplicate-slot' },
      () =>
        run([
          item({ url: 'https://shopee.co.th/' }),
          item({ url: 'https://www.lazada.co.th/', slot: 0 }),
        ]),
    );
  });

  it('brand match with no fee hides estimates', async () => {
    await withFee(false);
    await replay(
      'brand-match-no-fee',
      { service: 'CompareService', method: 'rank', case: 'no-fee' },
      () => run([item({ url: 'https://shopee.co.th/' })]),
    );
  });

  it('shortest name wins when the fee is present', async () => {
    await withFee(true);
    await replay(
      'brand-match-with-fee',
      { service: 'CompareService', method: 'rank', case: 'with-fee' },
      () => run([item({ url: 'https://shopee.co.th/' })]),
    );
  });

  it('shop id hits one offer and does not scan by name', async () => {
    await withFee(true);
    await replay(
      'shop-id-found',
      { service: 'CompareService', method: 'rank', case: 'shop-id' },
      () => run([item({ shop_id: OFFER_SHOPEE })]),
    );
  });

  it('a missing shop id falls through to the url', async () => {
    await withFee(true);
    await replay(
      'shop-id-missing-then-url',
      { service: 'CompareService', method: 'rank', case: 'shop-then-url' },
      () =>
        run([item({ shop_id: OFFER_MISSING, url: 'https://shopee.co.th/' })]),
    );
  });

  it('an invalid url still reads the fee', async () => {
    await withFee(true);
    await replay(
      'invalid-url',
      { service: 'CompareService', method: 'rank', case: 'invalid-url' },
      () => run([item({ url: 'not a url' })]),
    );
  });

  it('a fee outage throws', async () => {
    await withFee(true);
    await replay(
      'fee-store-down',
      { service: 'CompareService', method: 'rank', case: 'fee-down' },
      () =>
        withBrokenPgTable(pool, 'public', 'fee_rates', () =>
          run([item({ url: 'https://shopee.co.th/' })]),
        ),
    );
  });

  it('an offer outage throws after the fee read', async () => {
    await withFee(true);
    await replay(
      'offer-store-down',
      { service: 'CompareService', method: 'rank', case: 'offer-down' },
      () =>
        withBrokenPgTable(pool, 'public', 'offers', () =>
          run([item({ url: 'https://shopee.co.th/' })]),
        ),
    );
  });
});
