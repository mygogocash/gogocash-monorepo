import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';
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
  RECORDED_NOW,
} from 'src/affiliate/testing/networks-recorded.postgres';

import { ImpactAffiliateProvider } from './impact.provider';
import { PostgresImpactAdapter } from './impact.postgres.adapter';

const DIR = join(__dirname, '../test-support/recorded/impact');
const USER = '64b000000000000000000001';
const OTHER = '64b000000000000000000002';
const BRAND = '65b000000000000000000001';
const SWITCH = 'IMPACT_CATALOGUE_REFRESH_ENABLED';
const FEE_SWITCH = 'PROGRAM_MANUAL_FEE_ENABLED';
const GATE = 'IMPACT_ACTIVE_CONTRACT_GATE';
const SID = 'IMPACT_ACCOUNT_SID';
const TOKEN = 'IMPACT_AUTH_TOKEN';
const SHOP = 'https://shop.example.test/item?a=1';
const SCHEMA = 'public';

type Contract = Record<string, unknown>;

const contract = (campaignId: string, rate: string): Contract => ({
  Id: `C-${campaignId}`,
  CampaignId: campaignId,
  Status: 'ACTIVE',
  HasCampaignTerms: false,
  Terms: {
    Currency: 'USD',
    EventPayouts: [{ EventTypeName: 'Online Sale', DefaultPayoutRate: rate }],
  },
});

const SYNC_ROWS = (): Array<Record<string, unknown>> => [
  {
    _id: new Types.ObjectId('65c000000000000000000001'),
    source: 'impact',
    offer_id: 910001,
    brand_id: BRAND,
    fee_mode: 'manual',
    commission_store: 35,
    countries_iso: ['TH'],
    sync_mode: 'managed',
    commissions: [{ Commission: '35% - 45%' }],
  },
  {
    source: 'impact',
    offer_id: 910002,
    sync_mode: 'managed',
    commissions: [{ Commission: '10%' }],
  },
  {
    source: 'impact',
    offer_id: 910003,
    sync_mode: 'manual',
    commissions: [{ Commission: '7%' }],
  },
  {
    source: 'impact',
    offer_id: 910005,
    commissions: [{ Commission: '2%' }],
  },
  {
    source: 'involve',
    offer_id: 910004,
    commissions: [{ Commission: '4%' }],
  },
];

const MINT_ROWS = (): Array<Record<string, unknown>> => [
  {
    source: 'impact',
    offer_id: 920001,
    tracking_link: 'https://impact.example.test/c/920001',
    allows_deep_linking: true,
    commissions: [{ Commission: '5%' }],
  },
  {
    source: 'impact',
    offer_id: 920002,
    tracking_link: 'https://impact.example.test/c/920002',
    allows_deep_linking: false,
  },
  { source: 'impact', offer_id: 920003, commissions: [{ Commission: '6%' }] },
  { source: 'involve', offer_id: 920004, tracking_link: 'not-impact' },
];

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return { ok: true, value: value === undefined ? null : value };
  } catch (error) {
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

describeWhenPg('impact provider recorded PG parity (#6398 Part 2)', () => {
  jest.setTimeout(120_000);
  const replayed = new Set<string>();
  const OLD_ENV = { ...process.env };
  let pool: Pool;
  let db: PgQueryExecutor;
  let stopPg: () => Promise<void>;
  let adapter: PostgresImpactAdapter;
  let brokenFeeSchema: string;
  let contracts: () => Promise<Contract[]> = () => Promise.resolve([]);
  const activityCalls: unknown[] = [];

  const build = (useAdapter: PostgresImpactAdapter = adapter) =>
    new ImpactAffiliateProvider(
      useAdapter,
      { getActiveContracts: () => contracts() } as never,
      {
        append: (entry: unknown) => {
          activityCalls.push(entry);
          return Promise.resolve();
        },
      } as never,
    );

  async function withEnv(
    vars: Record<string, string | null>,
    run: () => Promise<unknown>,
  ): Promise<unknown> {
    const before = { ...process.env };
    for (const [key, value] of Object.entries(vars)) {
      if (value === null) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      return await run();
    } finally {
      process.env = before;
    }
  }

  async function reseed(rows: Array<Record<string, unknown>>): Promise<void> {
    await db.execute(pgSql`TRUNCATE ${pgTable('offers', SCHEMA)}`);
    for (const doc of rows) {
      const id =
        doc._id instanceof Types.ObjectId
          ? doc._id.toHexString()
          : new Types.ObjectId().toHexString();
      await pool.query(
        `INSERT INTO "${SCHEMA}".offers (
           id, source, offer_id, brand_id, sync_mode, fee_mode,
           commission_store, commissions, countries_iso,
           tracking_link, allows_deep_linking
         ) VALUES (
           $1, $2, $3::bigint, $4, $5, $6, $7::numeric, $8::jsonb, $9::jsonb, $10, $11::boolean
         )`,
        [
          id,
          doc.source ?? null,
          doc.offer_id ?? null,
          doc.brand_id ?? null,
          doc.sync_mode ?? null,
          doc.fee_mode ?? null,
          doc.commission_store ?? null,
          doc.commissions === undefined
            ? null
            : JSON.stringify(doc.commissions),
          doc.countries_iso === undefined
            ? null
            : JSON.stringify(doc.countries_iso),
          doc.tracking_link ?? null,
          doc.allows_deep_linking ?? null,
        ],
      );
    }
  }

  async function replay(
    name: string,
    run: () => Promise<unknown>,
    setup?: () => Promise<void>,
  ): Promise<void> {
    replayed.add(`${name}.json`);
    if (setup) await setup();
    activityCalls.length = 0;
    const lines: Array<{ level: string; message: string }> = [];
    const spies = (['log', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation((msg: unknown) => {
        lines.push({ level, message: String(msg) });
      }),
    );
    let out: unknown;
    try {
      out = await run();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    const recordedActivity = activityCalls.splice(0);
    const rec = JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8')) as {
      output: unknown;
      effects?: {
        logs?: Array<{ level: string; message: string }>;
        activityCalls?: unknown[];
      };
    };
    expect(encodeJson(out)).toEqual(rec.output);
    expect(lines).toEqual(rec.effects?.logs ?? []);
    expect(encodeJson(recordedActivity)).toEqual(
      rec.effects?.activityCalls ?? [],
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
    process.env[SID] = 'IR-SYNTHETIC-SID';
    process.env[TOKEN] = 'synthetic-token';
    process.env[GATE] = '1';
    delete process.env[SWITCH];
    delete process.env[FEE_SWITCH];

    const pg = await bootPgTestServer(SCHEMA);
    pool = pg.pool;
    db = toPgExecutor(pool);
    stopPg = pg.stop;
    adapter = new PostgresImpactAdapter(pool, { schema: SCHEMA });

    await pool.query(
      `INSERT INTO "${SCHEMA}".fee_rates (id, system_stored, system, system_kind) VALUES ($1, true, 30, 'number')`,
      [new Types.ObjectId().toHexString()],
    );

    brokenFeeSchema = await pg.server.createSchema('impactfeebroken');
    await pool.query(`
      CREATE VIEW "${brokenFeeSchema}".fee_rates AS
      SELECT 1::bigint AS row_id,
             (1 / 0)::numeric AS system,
             ''::text AS system_kind,
             ''::text AS system_raw
      WHERE (1 / 0) = 0
    `);
  });

  afterAll(async () => {
    process.env = { ...OLD_ENV };
    jest.useRealTimers();
    try {
      assertReplayedAll(DIR, replayed);
    } finally {
      await stopPg?.();
    }
  });

  it('records the catalogue refresh: reads, the Manual fee flag, writes and their failures', async () => {
    contracts = () =>
      Promise.resolve([
        contract('910001', '40.00'),
        contract('910002', '10'),
        contract('910003', '99'),
        contract('910004', '8'),
      ]);
    const sync = (vars: Record<string, string | null>, provider = build()) =>
      caught(() => withEnv(vars, () => provider.syncOffers()));
    const fresh = () => reseed(SYNC_ROWS());

    await replay('01-sync-off', () => sync({ [SWITCH]: null }), fresh);
    await replay('02-sync-dry-run', () => sync({ [SWITCH]: 'dry-run' }), fresh);
    await replay(
      '03-sync-apply-fee-flag-off',
      () => sync({ [SWITCH]: '1', [FEE_SWITCH]: null }),
      fresh,
    );
    await replay(
      '04-sync-apply-fee-flag-on',
      () => sync({ [SWITCH]: '1', [FEE_SWITCH]: '1' }),
      fresh,
    );
    await replay(
      '05-sync-apply-fee-read-fails',
      () => {
        const downFeeAdapter = new PostgresImpactAdapter(pool, {
          schema: SCHEMA,
          feeRatePool: {
            query: () => Promise.reject(new Error('pg down')),
          } as never,
        });
        return sync(
          { [SWITCH]: '1', [FEE_SWITCH]: '1' },
          build(downFeeAdapter),
        );
      },
      fresh,
    );
    await replay(
      '06-sync-apply-row-turns-manual-after-the-read',
      () => {
        const real = contracts;
        contracts = async () => {
          await pool.query(
            `UPDATE "${SCHEMA}".offers SET sync_mode = 'manual' WHERE offer_id = 910001`,
          );
          return real();
        };
        return sync({ [SWITCH]: '1' }).finally(() => {
          contracts = real;
        });
      },
      fresh,
    );
    await replay(
      '07-sync-apply-first-write-fails',
      async () => {
        const spy = jest
          .spyOn(adapter, 'refreshProgramme')
          .mockRejectedValueOnce(new Error('pg down'));
        try {
          return await sync({ [SWITCH]: '1' });
        } finally {
          spy.mockRestore();
        }
      },
      fresh,
    );
    await replay(
      '08-sync-apply-contracts-read-fails',
      () => {
        const real = contracts;
        contracts = () => Promise.reject(new Error('partner down'));
        return sync({ [SWITCH]: '1' }).finally(() => {
          contracts = real;
        });
      },
      fresh,
    );
    await replay(
      '09-sync-gate-closed',
      () => sync({ [SWITCH]: '1', [GATE]: null }),
      fresh,
    );
  });

  it('records the mint: the offer read, the receipt upsert and its failure', async () => {
    await reseed(MINT_ROWS());
    await db.execute(pgSql`TRUNCATE ${pgTable('deeplinks', SCHEMA)}`);
    const mint = (
      req: { userId: string; offerId: number; merchantId: number },
      extra: { targetUrl?: string } = {},
      vars: Record<string, string | null> = {},
    ) =>
      caught(() =>
        withEnv(vars, () => build().mintTrackingLink({ ...req, ...extra })),
      );
    const base = { userId: USER, offerId: 920001, merchantId: 11 };

    await replay('10-mint-base-link', () => mint(base));
    await replay('11-mint-same-member-again-pushes-a-tap', () => mint(base));
    await replay('12-mint-deep-link-target', () =>
      mint(base, { targetUrl: SHOP }),
    );
    await replay('13-mint-deep-link-target-again', () =>
      mint(base, { targetUrl: SHOP }),
    );
    await replay('14-mint-target-ignored-when-deep-linking-is-off', () =>
      mint(
        { userId: USER, offerId: 920002, merchantId: 12 },
        { targetUrl: SHOP },
      ),
    );
    await replay('15-mint-other-member', () =>
      mint({ ...base, userId: OTHER }),
    );
    await replay('16-mint-other-merchant-same-member', () =>
      mint({ ...base, merchantId: 99 }),
    );
    await replay('17-mint-offer-without-tracking-link', () =>
      mint({ ...base, offerId: 920003 }),
    );
    await replay('18-mint-offer-not-stored-for-impact', () =>
      mint({ ...base, offerId: 920004 }),
    );
    await replay('19-mint-member-id-not-a-user-id', () =>
      mint({ ...base, userId: 'not-an-object-id' }),
    );
    await replay('20-mint-gate-closed', () => mint(base, {}, { [GATE]: null }));
    await replay('21-mint-receipt-write-fails', async () => {
      const spy = jest
        .spyOn(adapter, 'recordMintReceipt')
        .mockRejectedValueOnce(new Error('mongo down'));
      try {
        return await mint({ ...base, merchantId: 55 });
      } finally {
        spy.mockRestore();
      }
    });
  });

  it('records refreshOffer: the one read and the patch it builds', async () => {
    await reseed([
      ...MINT_ROWS(),
      {
        source: 'impact',
        offer_id: 920005,
        tracking_link: 'https://impact.example.test/c/920005',
      },
    ]);
    const refresh = (
      offer: Record<string, unknown>,
      vars: Record<string, string | null> = {},
    ) => caught(() => withEnv(vars, () => build().refreshOffer(offer)));

    await replay('22-refresh-offer-patch-link-and-terms', () =>
      refresh({ offer_id: 920001 }),
    );
    await replay('23-refresh-offer-has-link-patch-terms-only', () =>
      refresh({
        offer_id: 920001,
        tracking_link: 'https://held.example.test/',
      }),
    );
    await replay('24-refresh-offer-link-only-no-terms', () =>
      refresh({ offer_id: 920005 }),
    );
    await replay('25-refresh-offer-nothing-to-patch', () =>
      refresh({
        offer_id: 920005,
        tracking_link: 'https://held.example.test/',
      }),
    );
    await replay('26-refresh-offer-not-stored', () =>
      refresh({ offer_id: 920004 }),
    );
    await replay('27-refresh-offer-without-an-offer-id', () =>
      refresh({ offer_id: 'x' }),
    );
    await replay('28-refresh-offer-gate-closed', () =>
      refresh({ offer_id: 920001 }, { [GATE]: null }),
    );
  });
});
