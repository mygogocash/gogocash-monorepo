import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { INVOLVE_GENERAL_DESTINATION_SENTINEL } from './involve-general-destination';
import { PostgresInvolveReadAdapter } from './involve-read.postgres.adapter';
import { InvolveService } from './involve.service';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[involve-read-b recorded pg spec] skipped: ${skipReason}`);
}

const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/involve-read-b',
);

type Row = Record<string, unknown>;

const oid = (group: string, n: number): Types.ObjectId =>
  new Types.ObjectId(`0f${group}${n.toString(16).padStart(20, '0')}`);

const MEMBER = oid('a1', 1);
const OTHER_MEMBER = oid('a1', 2);
const OFFER = 7001;
const MERCHANT = 8001;
const TARGET = 'https://shop.example.test/p/1';
const OTHER_TARGET = 'https://shop.example.test/p/2';
const STAMP = new Date('2026-11-18T05:00:00.000Z');

const sha256 = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');
const hashOf = (destination: string): string =>
  sha256(destination ? destination : INVOLVE_GENERAL_DESTINATION_SENTINEL);

const card = (fields: Row = {}): Row => ({
  _id: oid('b1', 1),
  source: 'involve',
  offer_id: OFFER,
  merchant_id: MERCHANT,
  offer_name: 'Recorded Shop',
  ...fields,
});

const exactRow = (n: number, target: string, fields: Row = {}): Row => ({
  _id: oid('d1', n),
  offer_id: OFFER,
  merchant_id: MERCHANT,
  user_id: MEMBER,
  deeplink: `https://invol.co/cached-b${n}`,
  click_date: [STAMP],
  source: 'involve',
  destination_url: target,
  destination_hash: hashOf(target),
  createdAt: STAMP,
  updatedAt: STAMP,
  ...fields,
});

const legacyRow = (n: number, fields: Row = {}): Row => {
  const stored: Row = {
    _id: oid('d2', n),
    offer_id: OFFER,
    merchant_id: MERCHANT,
    user_id: MEMBER,
    deeplink: `https://invol.co/legacy-b${n}`,
    click_date: [STAMP],
    source: 'involve',
    destination_url: '',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...fields,
  };
  return stored;
};

const request = (target = '') => ({
  offer_id: OFFER,
  merchant_id: MERCHANT,
  deeplink: target,
});

async function outcome(run: () => Promise<unknown>): Promise<Row> {
  try {
    const value = await run();
    return {
      ok: true,
      value: value === undefined ? null : value,
    };
  } catch (error) {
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
      name: error instanceof Error ? error.name : 'Error',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function servedLink(
  served: { deeplink: string; recordTap: () => void } | null,
): Row | null {
  return served
    ? { deeplink: served.deeplink, recordTap: typeof served.recordTap }
    : null;
}

const replayed = new Set<string>();

function readRecording(name: string): {
  output: Row;
} {
  replayed.add(`${name}.json`);
  return JSON.parse(
    readFileSync(path.join(RECORDINGS, `${name}.json`), 'utf8'),
  );
}

function unreplayed(): string[] {
  if (!existsSync(RECORDINGS)) return [];
  return readdirSync(RECORDINGS)
    .filter((f) => f.endsWith('.json') && !replayed.has(f))
    .sort();
}

describePostgres(
  'InvolveService cached-destination reads, recorded parity on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let offersDownSchema: string;
    let deeplinksDownSchema: string;
    const savedHosts = process.env.INVOLVE_TRACKING_HOSTS;

    beforeAll(async () => {
      delete process.env.INVOLVE_TRACKING_HOSTS;
      server = await startTestPostgres();
      schema = await server.createSchema('involvereadb');
      offersDownSchema = await server.createSchema('involvereadboffdown');
      deeplinksDownSchema = await server.createSchema('involvereadbdldown');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);

      await pool.query(`
        CREATE VIEW "${offersDownSchema}".offers AS
        SELECT (1 / 0)::text AS id,
               (1 / 0)::bigint AS offer_id,
               (1 / 0)::bigint AS provider_offer_id,
               (1 / 0)::text AS provider_offer_id_kind,
               'null'::jsonb AS provider_offer_id_raw,
               (1 / 0)::text AS source,
               (1 / 0)::text AS source_kind,
               false AS cashback_allowed,
               ARRAY[]::text[] AS stored_null_keys
        FROM (VALUES (1)) AS v(n)
        WHERE v.n / (v.n - 1) = 1
      `);
      await applyAllMigrations(pool, deeplinksDownSchema);
      await pool.query(`DROP TABLE "${deeplinksDownSchema}".deeplinks CASCADE`);
      await pool.query(`
        CREATE VIEW "${deeplinksDownSchema}".deeplinks AS
        SELECT (1 / 0)::text AS id,
               (1 / 0)::text AS user_id,
               (1 / 0)::text AS user_id_kind,
               (1 / 0)::bigint AS offer_id,
               (1 / 0)::text AS offer_id_kind,
               (1 / 0)::bigint AS merchant_id,
               (1 / 0)::text AS source,
               (1 / 0)::text AS source_kind,
               (1 / 0)::text AS deeplink,
               (1 / 0)::text AS destination_url,
               (1 / 0)::text AS destination_url_kind,
               (1 / 0)::text AS destination_hash,
               (1 / 0)::text AS destination_hash_kind,
               ARRAY[]::timestamptz[] AS click_date,
               (1 / 0)::text AS click_date_kind,
               now() AS created_at,
               now() AS updated_at
        FROM (VALUES (1)) AS v(n)
        WHERE v.n / (v.n - 1) = 1
      `);
    });

    afterAll(async () => {
      if (savedHosts === undefined) delete process.env.INVOLVE_TRACKING_HOSTS;
      else process.env.INVOLVE_TRACKING_HOSTS = savedHosts;
      try {
        expect(unreplayed()).toEqual([]);
      } finally {
        await server?.stop();
      }
    });

    async function prepare(
      offerRows: Row[],
      deeplinkRows: Row[] = [],
    ): Promise<void> {
      await pool.query(
        `TRUNCATE "${schema}".offers, "${schema}".deeplinks RESTART IDENTITY`,
      );
      for (const row of offerRows) {
        const isTextProvider = typeof row.provider_offer_id === 'string';
        const providerNum =
          typeof row.provider_offer_id === 'number'
            ? String(row.provider_offer_id)
            : null;
        const providerKind = isTextProvider
          ? 'string'
          : row.provider_offer_id !== undefined &&
              row.provider_offer_id !== null
            ? 'number'
            : null;
        const providerRaw = isTextProvider
          ? JSON.stringify(row.provider_offer_id)
          : null;
        const storedNullKeys: string[] = [];
        if (row.cashback_allowed === null)
          storedNullKeys.push('cashback_allowed');
        await pool.query(
          `INSERT INTO "${schema}".offers (
             id, source, offer_id, offer_name, provider_offer_id,
             provider_offer_id_kind, provider_offer_id_raw, cashback_allowed,
             stored_null_keys
           ) VALUES ($1, $2, $3::bigint, $4, $5::bigint, $6, $7::jsonb, $8, $9::text[])`,
          [
            (row._id as Types.ObjectId).toHexString(),
            row.source ?? null,
            String(row.offer_id),
            row.offer_name ?? null,
            providerNum,
            providerKind,
            providerRaw,
            row.cashback_allowed ?? null,
            storedNullKeys,
          ],
        );
      }

      for (const row of deeplinkRows) {
        const sourceKind =
          !('source' in row) || row.source === undefined
            ? null
            : row.source === null
              ? 'null'
              : 'string';
        const destUrlKind =
          !('destination_url' in row) || row.destination_url === undefined
            ? null
            : row.destination_url === null
              ? 'null'
              : 'string';
        const destHashKind =
          !('destination_hash' in row) || row.destination_hash === undefined
            ? null
            : row.destination_hash === null
              ? 'null'
              : 'string';
        const clickDateKind =
          !('click_date' in row) || row.click_date === undefined
            ? null
            : 'array';
        const clickDates = Array.isArray(row.click_date)
          ? (row.click_date as Date[]).map((d) => d.toISOString())
          : null;
        await pool.query(
          `INSERT INTO "${schema}".deeplinks (
             id, user_id, user_id_kind, offer_id, offer_id_kind, merchant_id,
             source, source_kind, deeplink, destination_url, destination_url_kind,
             destination_hash, destination_hash_kind, click_date, click_date_kind,
             created_at, updated_at
           ) VALUES (
             $1, $2, 'objectid', $3::bigint, 'number', $4::bigint,
             $5, $6, $7, $8, $9,
             $10, $11, $12::timestamptz[], $13,
             $14::timestamptz, $15::timestamptz
           )`,
          [
            (row._id as Types.ObjectId).toHexString(),
            (row.user_id as Types.ObjectId).toHexString(),
            String(row.offer_id),
            String(row.merchant_id),
            row.source ?? null,
            sourceKind,
            row.deeplink,
            row.destination_url ?? null,
            destUrlKind,
            row.destination_hash ?? null,
            destHashKind,
            clickDates,
            clickDateKind,
            (row.createdAt as Date).toISOString(),
            (row.updatedAt as Date).toISOString(),
          ],
        );
      }
    }

    function service(targetSchema = schema): InvolveService {
      return new InvolveService(
        { get: jest.fn(), set: jest.fn() } as never,
        {} as never,
        {} as never,
        new PostgresInvolveReadAdapter(pool, targetSchema),
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );
    }

    async function assertAffiliate(
      name: string,
      target = '',
      member = MEMBER.toHexString(),
      on = service(),
    ) {
      const got = await outcome(() =>
        on.readCachedAffiliateForUser(request(target), member),
      );
      const rec = readRecording(name);
      if (rec.output.ok) {
        expect(got.ok).toBe(true);
        const expectedVal =
          rec.output.value && typeof rec.output.value === 'object'
            ? Object.fromEntries(
                Object.entries(
                  rec.output.value as Record<string, unknown>,
                ).filter(([k]) => k !== '__v' && k !== 'legacy_note'),
              )
            : rec.output.value;
        expect(JSON.parse(JSON.stringify(got.value))).toEqual(expectedVal);
      } else {
        expect(got.ok).toBe(false);
        if (rec.output.status !== undefined) {
          expect(got.status).toBe(rec.output.status);
          expect(got.response).toEqual(rec.output.response);
        }
      }
    }

    async function assertDestination(
      name: string,
      target = '',
      member = MEMBER.toHexString(),
      on = service(),
    ) {
      const got = await outcome(async () =>
        servedLink(
          await on.readCachedDestinationForUser(request(target), member),
        ),
      );
      const rec = readRecording(name);
      if (rec.output.ok) {
        expect(got.ok).toBe(true);
        expect(got.value).toEqual(rec.output.value);
      } else {
        expect(got.ok).toBe(false);
        if (rec.output.status !== undefined) {
          expect(got.status).toBe(rec.output.status);
          expect(got.response).toEqual(rec.output.response);
        }
      }
    }

    it('01-affiliate-exact-row-found', async () => {
      await prepare(
        [card()],
        [
          exactRow(1, TARGET, {
            click_date: undefined,
            legacy_note: 'kept from an older writer',
          }),
        ],
      );
      await assertAffiliate('01-affiliate-exact-row-found', TARGET);
    });

    it('02-affiliate-general-exact-row-found', async () => {
      await prepare([card()], [exactRow(2, '')]);
      await assertAffiliate('02-affiliate-general-exact-row-found', '');
    });

    it('03-affiliate-no-row-for-the-identity', async () => {
      await prepare(
        [card()],
        [
          exactRow(31, TARGET, { user_id: OTHER_MEMBER }),
          exactRow(32, TARGET, { offer_id: OFFER + 1 }),
          exactRow(33, TARGET, { merchant_id: MERCHANT + 1 }),
          exactRow(34, OTHER_TARGET, { destination_url: TARGET }),
          exactRow(35, TARGET, { source: 'involve_xtra_click' }),
        ],
      );
      await assertAffiliate('03-affiliate-no-row-for-the-identity', TARGET);
    });

    it('04-affiliate-identity-collision', async () => {
      await prepare(
        [card()],
        [exactRow(4, TARGET, { destination_url: OTHER_TARGET })],
      );
      await assertAffiliate('04-affiliate-identity-collision', TARGET);
    });

    it('05-affiliate-untrusted-stored-link', async () => {
      await prepare(
        [card()],
        [exactRow(5, TARGET, { deeplink: 'https://evil.example/track' })],
      );
      await assertAffiliate('05-affiliate-untrusted-stored-link', TARGET);
    });

    it('06-affiliate-invalid-stored-link', async () => {
      await prepare(
        [card()],
        [exactRow(6, TARGET, { deeplink: 'not a link' })],
      );
      await assertAffiliate('06-affiliate-invalid-stored-link', TARGET);
    });

    it('07-affiliate-card-forbids-cashback', async () => {
      await prepare([card({ cashback_allowed: false })], [exactRow(7, TARGET)]);
      await assertAffiliate('07-affiliate-card-forbids-cashback', TARGET);
    });

    it('08-affiliate-wrapped-programme-forbids-number', async () => {
      await prepare(
        [
          card({ provider_offer_id: 7100 }),
          {
            _id: oid('b1', 2),
            source: 'involve',
            offer_id: 7100,
            cashback_allowed: false,
          },
        ],
        [exactRow(8, TARGET)],
      );
      await assertAffiliate(
        '08-affiliate-wrapped-programme-forbids-number',
        TARGET,
      );
    });

    it('09-affiliate-wrapped-programme-forbids-text', async () => {
      await prepare(
        [
          card({ provider_offer_id: '7200' }),
          {
            _id: oid('b1', 3),
            source: 'involve',
            offer_id: 7200,
            cashback_allowed: false,
          },
        ],
        [exactRow(9, TARGET)],
      );
      await assertAffiliate(
        '09-affiliate-wrapped-programme-forbids-text',
        TARGET,
      );
    });

    it('10-affiliate-invalid-member-id', async () => {
      await prepare([card()], [exactRow(10, TARGET)]);
      await assertAffiliate(
        '10-affiliate-invalid-member-id',
        TARGET,
        'not-a-member-id',
      );
    });

    it('11-affiliate-offers-store-down', async () => {
      await prepare([]);
      await assertAffiliate(
        '11-affiliate-offers-store-down',
        TARGET,
        MEMBER.toHexString(),
        service(offersDownSchema),
      );
    });

    it('12-affiliate-deeplinks-store-down', async () => {
      await prepare([]);
      await assertAffiliate(
        '12-affiliate-deeplinks-store-down',
        TARGET,
        MEMBER.toHexString(),
        service(deeplinksDownSchema),
      );
    });

    it('13-destination-exact-row-found', async () => {
      await prepare([card()], [exactRow(13, TARGET), legacyRow(13)]);
      await assertDestination('13-destination-exact-row-found', TARGET);
    });

    it('14-destination-legacy-general-row-reused', async () => {
      await prepare([card()], [legacyRow(14)]);
      await assertDestination('14-destination-legacy-general-row-reused', '');
    });

    it('15-destination-legacy-row-without-source-or-url-reused', async () => {
      await prepare(
        [card()],
        [
          legacyRow(15, {
            source: undefined,
            destination_url: undefined,
            click_date: undefined,
          }),
        ],
      );
      await assertDestination(
        '15-destination-legacy-row-without-source-or-url-reused',
        '',
      );
    });

    it('16-destination-legacy-untrusted-link-ignored', async () => {
      await prepare(
        [card()],
        [legacyRow(16, { deeplink: 'https://evil.example/legacy' })],
      );
      await assertDestination(
        '16-destination-legacy-untrusted-link-ignored',
        '',
      );
    });

    it('17-destination-legacy-lookalikes-not-reused', async () => {
      await prepare(
        [card()],
        [
          legacyRow(171, { user_id: OTHER_MEMBER }),
          legacyRow(172, { offer_id: OFFER + 1 }),
          legacyRow(173, { merchant_id: MERCHANT + 1 }),
          legacyRow(174, { destination_hash: hashOf(OTHER_TARGET) }),
          legacyRow(175, { source: 'involve_xtra_click' }),
          legacyRow(176, { source: null }),
          legacyRow(177, { destination_url: TARGET }),
          legacyRow(178, { destination_url: null }),
        ],
      );
      await assertDestination(
        '17-destination-legacy-lookalikes-not-reused',
        '',
      );
    });

    it('18-destination-targeted-reads-no-legacy-row', async () => {
      await prepare([card()], [legacyRow(18)]);
      await assertDestination(
        '18-destination-targeted-reads-no-legacy-row',
        TARGET,
      );
    });

    it('19-destination-identity-collision', async () => {
      await prepare(
        [card()],
        [exactRow(19, TARGET, { destination_url: OTHER_TARGET })],
      );
      await assertDestination('19-destination-identity-collision', TARGET);
    });

    it('20-destination-card-forbids-cashback', async () => {
      await prepare([card({ cashback_allowed: false })], [legacyRow(20)]);
      await assertDestination('20-destination-card-forbids-cashback', '');
    });

    it('21-destination-wrapped-programme-forbids-number', async () => {
      await prepare(
        [
          card({ provider_offer_id: 7100 }),
          {
            _id: oid('b1', 2),
            source: 'involve',
            offer_id: 7100,
            cashback_allowed: false,
          },
        ],
        [legacyRow(21)],
      );
      await assertDestination(
        '21-destination-wrapped-programme-forbids-number',
        '',
      );
    });

    it('22-destination-wrapped-programme-forbids-text', async () => {
      await prepare(
        [
          card({ provider_offer_id: '7200' }),
          {
            _id: oid('b1', 3),
            source: 'involve',
            offer_id: 7200,
            cashback_allowed: false,
          },
        ],
        [legacyRow(22)],
      );
      await assertDestination(
        '22-destination-wrapped-programme-forbids-text',
        '',
      );
    });

    it('23-destination-legacy-invalid-stored-link', async () => {
      await prepare([card()], [legacyRow(23, { deeplink: 'not a link' })]);
      await assertDestination('23-destination-legacy-invalid-stored-link', '');
    });

    it('24-destination-invalid-member-id', async () => {
      await prepare([card()], [legacyRow(24)]);
      await assertDestination(
        '24-destination-invalid-member-id',
        '',
        'not-a-member-id',
      );
    });

    it('25-destination-deeplinks-store-down', async () => {
      await prepare([]);
      await assertDestination(
        '25-destination-deeplinks-store-down',
        '',
        MEMBER.toHexString(),
        service(deeplinksDownSchema),
      );
    });
  },
);
