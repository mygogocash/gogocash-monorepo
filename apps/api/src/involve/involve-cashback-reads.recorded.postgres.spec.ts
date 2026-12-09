import { readFileSync } from 'node:fs';
import path from 'node:path';
import { HttpException } from '@nestjs/common';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  assertInvolveCardAllowsCashback,
  assertInvolveProgrammeAllowsCashback,
  assertInvolveWrappedProgrammeAllowsCashback,
  involveProgrammeForbidsCashback,
} from '../offer/cashback-allowed';
import type { OfferCashbackAllowedPort } from '../offer/offer-cashback-allowed.port';
import { PostgresInvolveReadAdapter } from './involve-read.postgres.adapter';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[involve-cashback-reads recorded postgres spec] skipped: ${skipReason}`,
  );
}

const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/offer-cashback-allowed',
);

const STEPS: Array<
  [string, (reads: () => OfferCashbackAllowedPort) => Promise<unknown>]
> = [
  [
    '01-programme-missing',
    (reads) => assertInvolveProgrammeAllowsCashback(reads(), 9999),
  ],
  [
    '02-programme-flagged',
    (reads) => assertInvolveProgrammeAllowsCashback(reads(), 1001),
  ],
  [
    '03-programme-yes',
    (reads) => assertInvolveProgrammeAllowsCashback(reads(), 1002),
  ],
  [
    '04-programme-unanswered',
    (reads) => assertInvolveProgrammeAllowsCashback(reads(), 1003),
  ],
  [
    '05-programme-null',
    (reads) => assertInvolveProgrammeAllowsCashback(reads(), 1004),
  ],
  [
    '06-programme-other-networks',
    (reads) => assertInvolveProgrammeAllowsCashback(reads(), 1005),
  ],
  [
    '07-card-wraps-flagged-programme',
    (reads) => assertInvolveCardAllowsCashback(reads(), 2001),
  ],
  [
    '08-card-own-row-flagged',
    (reads) => assertInvolveCardAllowsCashback(reads(), 3001),
  ],
  [
    '09-wrapped-programme-forbids',
    (reads) => assertInvolveWrappedProgrammeAllowsCashback(reads(), 9100),
  ],
  [
    '10-programme-forbids-by-offer-id',
    (reads) => involveProgrammeForbidsCashback(reads(), 1001),
  ],
  [
    '11-programme-forbids-by-provider-id',
    (reads) => involveProgrammeForbidsCashback(reads(), 9100),
  ],
  [
    '12-text-provider-id-does-not-forbid',
    (reads) => involveProgrammeForbidsCashback(reads(), 6100),
  ],
  [
    '23-card-wraps-flagged-programme-stored-as-text',
    (reads) => assertInvolveCardAllowsCashback(reads(), 7001),
  ],
  [
    '24-card-allowed',
    (reads) => assertInvolveCardAllowsCashback(reads(), 1002),
  ],
];

type OfferSeed = {
  offer_id: number;
  source?: string | null;
  provider_offer_id?: number | string | null;
  cashback_allowed?: boolean | null;
};

const SEED_OFFERS: OfferSeed[] = [
  { offer_id: 1001, source: 'involve', cashback_allowed: false },
  { offer_id: 1001, cashback_allowed: false },
  { offer_id: 1002, source: 'involve', cashback_allowed: true },
  { offer_id: 1003, source: 'involve' },
  { offer_id: 1004, source: 'involve', cashback_allowed: null },
  { offer_id: 1005, source: 'manual', cashback_allowed: false },
  { offer_id: 1005, source: 'optimise', cashback_allowed: false },
  { offer_id: 2001, source: 'involve', provider_offer_id: 1001 },
  { offer_id: 2001, provider_offer_id: 2001, cashback_allowed: true },
  {
    offer_id: 3001,
    source: 'involve',
    provider_offer_id: 4635,
    cashback_allowed: false,
  },
  {
    offer_id: 5002,
    source: 'involve',
    provider_offer_id: 9100,
    cashback_allowed: false,
  },
  {
    offer_id: 6001,
    source: 'involve',
    provider_offer_id: '6100',
    cashback_allowed: false,
  },
  { offer_id: 1732, source: 'involve', cashback_allowed: false },
  { offer_id: 1732, source: null, cashback_allowed: false },
  { offer_id: 777, source: 'accesstrade', cashback_allowed: false },
  { offer_id: 4648, source: 'involve', cashback_allowed: true },
  {
    offer_id: 5555,
    source: 'involve',
    provider_offer_id: 4648,
    cashback_allowed: false,
  },
  { offer_id: 3337, cashback_allowed: false },
  { offer_id: 7001, source: 'involve', provider_offer_id: '7100' },
  { offer_id: 7100, source: 'involve', cashback_allowed: false },
];

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return { ok: true, value: value === undefined ? null : value };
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
      name: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

describePostgres(
  'OfferCashbackAllowedPort via PostgresInvolveReadAdapter, recorded parity on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('involvecashback');
      brokenSchema = await server.createSchema('involvecashbackbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await pool.query(`
        CREATE VIEW "${brokenSchema}".offers AS
        SELECT (1 / 0)::bigint AS offer_id,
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

      for (const [index, row] of SEED_OFFERS.entries()) {
        const id = `0f010000000000000000${String(index + 1).padStart(4, '0')}`;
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
        const sourceKind =
          row.source === undefined
            ? 'absent'
            : row.source === null
              ? 'null'
              : null;
        const storedNullKeys: string[] = [];
        if (row.source === null) storedNullKeys.push('source');
        if (row.cashback_allowed === null)
          storedNullKeys.push('cashback_allowed');

        await pool.query(
          `INSERT INTO "${schema}".offers (
            id, source, source_kind, offer_id, provider_offer_id,
            provider_offer_id_kind, provider_offer_id_raw, cashback_allowed,
            stored_null_keys
          ) VALUES ($1, $2, $3, $4::bigint, $5::bigint, $6, $7::jsonb, $8, $9::text[])`,
          [
            id,
            row.source ?? null,
            sourceKind,
            String(row.offer_id),
            providerNum,
            providerKind,
            providerRaw,
            row.cashback_allowed ?? null,
            storedNullKeys,
          ],
        );
      }
    });

    afterAll(async () => {
      await server?.stop();
    });

    const reads = (): OfferCashbackAllowedPort =>
      new PostgresInvolveReadAdapter(pool, schema).offerCashbackAllowedReads();

    it.each(STEPS)(
      'replays %s byte for byte against the saved recording',
      async (name, run) => {
        const recorded = JSON.parse(
          readFileSync(path.join(RECORDED_DIR, `${name}.json`), 'utf8'),
        ) as { output: unknown };
        const actual = await caught(() => run(reads));
        expect(actual).toEqual(recorded.output);
      },
    );

    it('18-store-down-exists rejects when the PostgreSQL view fails', async () => {
      const recorded = JSON.parse(
        readFileSync(
          path.join(RECORDED_DIR, '18-store-down-exists.json'),
          'utf8',
        ),
      ) as { output: { ok: boolean } };
      expect(recorded.output.ok).toBe(false);
      const brokenReads = new PostgresInvolveReadAdapter(
        pool,
        brokenSchema,
      ).offerCashbackAllowedReads();
      const actual = (await caught(() =>
        involveProgrammeForbidsCashback(brokenReads, 1001),
      )) as { ok: boolean };
      expect(actual.ok).toBe(false);
    });
  },
);
