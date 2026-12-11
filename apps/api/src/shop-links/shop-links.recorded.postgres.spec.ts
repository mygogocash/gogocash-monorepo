import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  assertReplayedAll,
  bootPgTestServer,
  describeWhenPg,
  encodeJson,
  saveEnv,
  withBrokenPgTable,
} from 'src/affiliate/testing/networks-recorded.postgres';

import { PostgresShopLinksMemberAdapter } from './shop-links-member.postgres.adapter';
import { ShopLinksMemberService } from './shop-links-member.service';

const DIR = join(__dirname, '../test-support/recorded/shop-links');

type RecordedFile = {
  call: {
    source?: string;
    offer_id?: number;
    merchant_id?: number;
    switch?: string;
  };
  output: Record<string, unknown>;
};

const readRecorded = (name: string): RecordedFile =>
  JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8')) as RecordedFile;

describeWhenPg('ShopLinksMemberService recorded PG parity', () => {
  jest.setTimeout(120_000);
  const replayed = new Set<string>();
  const restoreEnv = saveEnv(['SHOP_LINKS_MEMBER_ENABLED']);
  let pool: Pool;
  let db: PgQueryExecutor;
  let stopPg: () => Promise<void>;
  let service: ShopLinksMemberService;

  const SCHEMA = 'public';
  const OFFER_ID = new Types.ObjectId('639700000000000000000030');
  const SHOP_ID = new Types.ObjectId('639700000000000000000031');

  beforeAll(async () => {
    const pg = await bootPgTestServer(SCHEMA);
    pool = pg.pool;
    db = toPgExecutor(pool);
    stopPg = pg.stop;
    service = new ShopLinksMemberService(
      new PostgresShopLinksMemberAdapter(pool, { schema: SCHEMA }),
    );
  });

  afterAll(async () => {
    restoreEnv();
    try {
      assertReplayedAll(DIR, replayed);
    } finally {
      await stopPg?.();
    }
  });

  beforeEach(async () => {
    process.env.SHOP_LINKS_MEMBER_ENABLED = '1';
    await db.execute(
      pgSql`TRUNCATE ${pgTable('offers', SCHEMA)}, ${pgTable('shop_links', SCHEMA)}`,
    );
    await db.execute(pgSql`
      INSERT INTO ${pgTable('offers', SCHEMA)} (
        id, source, source_kind, offer_id, merchant_id,
        offer_name, offer_name_display, countries, countries_iso,
        is_global, merchant_domains, disabled, status,
        partner_availability, cashback_allowed
      )
      VALUES (
        ${OFFER_ID.toHexString()},
        'involve',
        'string',
        5031::bigint,
        103877::bigint,
        'Xiaomi TH',
        'Xiaomi TH',
        'TH',
        ${JSON.stringify(['TH'])}::jsonb,
        false,
        ${['shopee.co.th']}::text[],
        false,
        'active',
        'available',
        true
      )
    `);
    await db.execute(pgSql`
      INSERT INTO ${pgTable('shop_links', SCHEMA)} (
        id, shop_name, marketplace, country, shop_url,
        logo_url, offer_id, offer_id_kind, enabled, extra
      )
      VALUES (
        ${SHOP_ID.toHexString()},
        'Xiaomi Thailand',
        'shopee',
        'TH',
        'https://shopee.co.th/xiaomi.thailand',
        null,
        ${OFFER_ID.toHexString()},
        'objectid',
        true,
        ${JSON.stringify({ __logo_url_null: true })}::jsonb
      )
    `);
  });

  it('switch-off returns empty without querying PG', async () => {
    const name = 'switch-off';
    replayed.add(`${name}.json`);
    const rec = readRecorded(name);
    process.env.SHOP_LINKS_MEMBER_ENABLED = '0';
    const out = await service.liveShopsFor({
      source: 'involve',
      offer_id: 5031,
      merchant_id: 103877,
    });
    expect(encodeJson(out)).toEqual(rec.output);
  });

  it('switch-not-literal returns empty when SHOP_LINKS_MEMBER_ENABLED is "true"', async () => {
    const name = 'switch-not-literal';
    replayed.add(`${name}.json`);
    const rec = readRecorded(name);
    process.env.SHOP_LINKS_MEMBER_ENABLED = rec.call.switch ?? 'true';
    const out = await service.liveShopsFor({
      source: 'involve',
      offer_id: 5031,
      merchant_id: 103877,
    });
    expect(encodeJson(out)).toEqual(rec.output);
  });

  it('found returns live shop links matching recorded output', async () => {
    const name = 'found';
    replayed.add(`${name}.json`);
    const rec = readRecorded(name);
    const out = await service.liveShopsFor({
      source: rec.call.source!,
      offer_id: rec.call.offer_id!,
      merchant_id: rec.call.merchant_id!,
    });
    expect(encodeJson(out)).toEqual(rec.output);
  });

  it('no-programme returns empty shops', async () => {
    const name = 'no-programme';
    replayed.add(`${name}.json`);
    const rec = readRecorded(name);
    const out = await service.liveShopsFor({
      source: rec.call.source!,
      offer_id: rec.call.offer_id!,
      merchant_id: rec.call.merchant_id!,
    });
    expect(encodeJson(out)).toEqual(rec.output);
  });

  it('unknown-source rejects with 400 BadRequestException', async () => {
    const name = 'unknown-source';
    replayed.add(`${name}.json`);
    const rec = readRecorded(name);
    await expect(
      service.liveShopsFor({
        source: rec.call.source!,
        offer_id: rec.call.offer_id!,
        merchant_id: rec.call.merchant_id!,
      }),
    ).rejects.toMatchObject({ status: rec.output.status });
  });

  it('invalid-id rejects with 400 BadRequestException', async () => {
    const name = 'invalid-id';
    replayed.add(`${name}.json`);
    const rec = readRecorded(name);
    await expect(
      service.liveShopsFor({
        source: rec.call.source!,
        offer_id: rec.call.offer_id!,
        merchant_id: rec.call.merchant_id!,
      }),
    ).rejects.toMatchObject({ status: rec.output.status });
  });

  it('offer-store-down propagates PG failure', async () => {
    const name = 'offer-store-down';
    replayed.add(`${name}.json`);
    const rec = readRecorded(name);
    await expect(
      withBrokenPgTable(pool, SCHEMA, 'offers', () =>
        service.liveShopsFor({
          source: rec.call.source!,
          offer_id: rec.call.offer_id!,
          merchant_id: rec.call.merchant_id!,
        }),
      ),
    ).rejects.toThrow();
  });

  it('shop-store-down propagates PG failure', async () => {
    const name = 'shop-store-down';
    replayed.add(`${name}.json`);
    const rec = readRecorded(name);
    await expect(
      withBrokenPgTable(pool, SCHEMA, 'shop_links', () =>
        service.liveShopsFor({
          source: rec.call.source!,
          offer_id: rec.call.offer_id!,
          merchant_id: rec.call.merchant_id!,
        }),
      ),
    ).rejects.toThrow();
  });
});
