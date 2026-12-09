import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { HttpException, type INestApplication, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { resetSharedSecretWarningsForTests } from 'src/common/shared-secret-token';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import {
  assertReplayedAll,
  bootPgTestServer,
  describeWhenPg,
  encodeJson,
  replayPgHttpRecording,
  saveEnv,
  withBrokenPgTable,
} from 'src/affiliate/testing/networks-recorded.postgres';

import { OptimisePostbackTokenGuard } from './optimise-postback-token.guard';
import { OptimiseController } from './optimise.controller';
import { PostgresOptimiseAdapter } from './optimise.postgres.adapter';
import { OptimiseService } from './optimise.service';

const RECORDED_AT = new Date('2026-11-17T05:00:00.000Z');
const POSTBACK_SECRET = 'recorded-optimise-postback';
const USER = '6397000000000000000000b1';
const OTHER = '6397000000000000000000b2';
const TARGET = 'https://shop.example/item';
const TARGET_HASH = createHash('sha256').update(TARGET, 'utf8').digest('hex');
const MINTED = 'https://clk.omgt1.com/?pid=1001';

const HIDDEN = '6397000000000000000000a1';
const DECOY = '6397000000000000000000a2';
const LIVE = '6397000000000000000000a3';
const DRAFT = '6397000000000000000000a4';
const OLD_HIDDEN = '6397000000000000000000a5';
const LINK = '6397000000000000000000c1';
const OTHER_LINK = '6397000000000000000000c2';
const SCHEMA = 'public';

const CAMPAIGN = {
  productId: 1001,
  name: 'Hidden Campaign',
  status: 'live',
  advertiserId: '778',
};

const DO_NOT_FAKE: FakeableAPI[] = [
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
];

function thrown(error: unknown) {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    return {
      ok: false as const,
      name: error.constructor.name,
      status: error.getStatus(),
      response,
    };
  }
  return {
    ok: false as const,
    name: error instanceof Error ? error.name : 'unknown',
    message: error instanceof Error ? error.message : String(error),
  };
}

async function settleWrites() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setTimeout(resolve, 40));
}

const POSTBACK_DIR = join(
  __dirname,
  '../test-support/recorded/optimise-postback',
);
const SERVICE_DIR = join(__dirname, '../test-support/recorded/optimise');

describeWhenPg(
  'optimise postback routes recorded PG parity (#6397 Part 3)',
  () => {
    jest.setTimeout(120_000);
    const replayed = new Set<string>();
    const restoreEnv = saveEnv(['OPTIMISE_POSTBACK_SECRET']);
    let app: INestApplication;
    const ingest = callLog();
    let failIngest = false;

    beforeAll(async () => {
      jest.useFakeTimers({ now: RECORDED_AT, doNotFake: DO_NOT_FAKE });
      const moduleRef = await Test.createTestingModule({
        controllers: [OptimiseController],
        providers: [
          OptimisePostbackTokenGuard,
          RateLimitGuard,
          Reflector,
          {
            provide: ConversionIngestService,
            useValue: {
              upsertFromNetworkPostback: async (...args: unknown[]) => {
                ingest.record(...args);
                if (failIngest) throw new Error('ingest down');
              },
            },
          },
        ],
      }).compile();
      app = moduleRef.createNestApplication({ logger: false });
      await app.init();
    });

    afterAll(async () => {
      await app?.close();
      restoreEnv();
      jest.useRealTimers();
      assertReplayedAll(POSTBACK_DIR, replayed);
    });

    beforeEach(() => {
      failIngest = false;
      process.env.OPTIMISE_POSTBACK_SECRET = POSTBACK_SECRET;
    });

    async function replayRoute(name: string, req: RecordedRequest) {
      ingest.source.begin();
      const warnCalls: string[][] = [];
      const spy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation((...args: unknown[]) => {
          warnCalls.push(args.map((a) => String(a)));
        });
      try {
        await replayPgHttpRecording({
          app,
          dir: POSTBACK_DIR,
          name,
          req,
          replayed,
        });
      } finally {
        spy.mockRestore();
      }
      const recordedIngest = ingest.source.end();
      const rec = JSON.parse(
        readFileSync(join(POSTBACK_DIR, `${name}.json`), 'utf8'),
      ) as {
        effects?: { warnings?: string[][]; ingest?: unknown[] };
      };
      expect(encodeJson(recordedIngest)).toEqual(rec.effects?.ingest ?? []);
      expect(warnCalls).toEqual(rec.effects?.warnings ?? []);
    }

    const get = (query: string): RecordedRequest => ({
      method: 'GET',
      path: `/optimise/postback?${query}`,
    });

    it('GET with a conversion id asks ingest to store it and answers OK', () =>
      replayRoute(
        'get-ok',
        get(
          `token=${POSTBACK_SECRET}&conversionId=OPT-100&productId=42&status=validated&commission=5&uid=66a1b2c3d4e5f67890123456&conversionDate=2026-11-17T05:00:00.000Z`,
        ),
      ));

    it('GET without a conversion id answers SKIPPED and does not call ingest', () =>
      replayRoute('get-skipped', get(`token=${POSTBACK_SECRET}`)));

    it('GET with the wrong token is refused', () =>
      replayRoute(
        'get-invalid-token',
        get('token=wrong-token&conversionId=OPT-100'),
      ));

    it('GET with no configured secret is refused', () => {
      delete process.env.OPTIMISE_POSTBACK_SECRET;
      resetSharedSecretWarningsForTests();
      return replayRoute(
        'get-secret-unset',
        get('token=anything&conversionId=OPT-100'),
      );
    });

    it('POST with a conversion id asks ingest to store it and answers OK', () =>
      replayRoute('post-ok', {
        method: 'POST',
        path: `/optimise/postback?token=${POSTBACK_SECRET}`,
        body: {
          conversionId: 'OPT-200',
          productId: 50,
          status: 'pending',
          orderValue: 200,
          commission: 10,
          conversionDate: '2026-11-17T05:00:00.000Z',
          uniqueIds: { uid: '66a1b2c3d4e5f67890123456' },
        },
      }));

    it('POST without a conversion id answers SKIPPED', () =>
      replayRoute('post-skipped', {
        method: 'POST',
        path: `/optimise/postback?token=${POSTBACK_SECRET}`,
        body: { status: 'pending' },
      }));

    it('POST with the wrong token is refused', () =>
      replayRoute('post-invalid-token', {
        method: 'POST',
        path: '/optimise/postback?token=wrong-token',
        body: { conversionId: 'OPT-200' },
      }));

    it('GET when ingest fails returns the failure and still names the conversion', () => {
      failIngest = true;
      return replayRoute(
        'get-ingest-down',
        get(
          `token=${POSTBACK_SECRET}&conversionId=OPT-100&productId=42&status=validated&conversionDate=2026-11-17T05:00:00.000Z`,
        ),
      );
    });
  },
);

describeWhenPg('optimise service recorded PG parity (#6397 Part 3)', () => {
  jest.setTimeout(180_000);
  const replayed = new Set<string>();
  const restoreEnv = saveEnv([
    'PROGRAM_MANUAL_FEE_ENABLED',
    'PROGRAM_CAP_CURRENCY_GUARD_ENABLED',
  ]);
  let pool: Pool;
  let db: PgQueryExecutor;
  let stopPg: () => Promise<void>;
  let adapter: PostgresOptimiseAdapter;
  let service: OptimiseService;

  beforeAll(async () => {
    jest.useFakeTimers({ now: RECORDED_AT, doNotFake: DO_NOT_FAKE });
    delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
    delete process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED;
    const pg = await bootPgTestServer(SCHEMA);
    pool = pg.pool;
    db = toPgExecutor(pool);
    stopPg = pg.stop;
    adapter = new PostgresOptimiseAdapter(pool, { schema: SCHEMA });
    service = new OptimiseService(adapter);
  });

  afterAll(async () => {
    restoreEnv();
    jest.useRealTimers();
    try {
      assertReplayedAll(SERVICE_DIR, replayed);
    } finally {
      await stopPg?.();
    }
  });

  beforeEach(() => {
    delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
    delete process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED;
  });

  async function resetOffers(rows: Record<string, unknown>[]) {
    await db.execute(pgSql`TRUNCATE ${pgTable('offers', SCHEMA)}`);
    for (const doc of rows) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".offers (
           id, source, offer_id, merchant_id, offer_name, status, disabled,
           partner_availability, cashback_allowed, partner_hidden_reason,
           partner_hidden_at, partner_hidden_by_type, partner_hidden_by_id,
           partner_hidden_by_label, partner_hidden_was_live
         ) VALUES (
           $1, $2, $3::bigint, $4::bigint, $5, $6, $7::boolean,
           $8, $9::boolean, $10, $11::timestamptz, $12, $13, $14, $15::boolean
         )`,
        [
          String(doc._id),
          doc.source ?? null,
          doc.offer_id ?? null,
          doc.merchant_id ?? null,
          doc.offer_name ?? null,
          doc.status ?? null,
          doc.disabled ?? null,
          doc.partner_availability ?? null,
          doc.cashback_allowed ?? null,
          doc.partner_hidden_reason ?? null,
          doc.partner_hidden_at instanceof Date
            ? doc.partner_hidden_at.toISOString()
            : null,
          doc.partner_hidden_by_type ?? null,
          doc.partner_hidden_by_id ?? null,
          doc.partner_hidden_by_label ?? null,
          doc.partner_hidden_was_live ?? null,
        ],
      );
    }
  }

  async function resetBaselines(row: Record<string, unknown> | null) {
    await db.execute(
      pgSql`TRUNCATE ${pgTable('partner_feed_baselines', SCHEMA)}`,
    );
    if (row) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".partner_feed_baselines (
           id, last_good_count, last_good_at
         ) VALUES ($1, $2, $3::timestamptz)`,
        [
          String(row._id),
          row.last_good_count ?? null,
          row.last_good_at instanceof Date
            ? row.last_good_at.toISOString()
            : null,
        ],
      );
    }
  }

  async function resetDeeplinks(rows: Record<string, unknown>[]) {
    await db.execute(pgSql`TRUNCATE ${pgTable('deeplinks', SCHEMA)}`);
    for (const doc of rows) {
      const clickDates = Array.isArray(doc.click_date)
        ? (doc.click_date as Date[]).map((d) => d.toISOString())
        : null;
      await pool.query(
        `INSERT INTO "${SCHEMA}".deeplinks (
           id, source, source_kind, user_id, user_id_kind,
           offer_id, offer_id_kind, merchant_id,
           destination_hash, destination_hash_kind,
           destination_url, destination_url_kind,
           deeplink, click_date, click_date_kind
         ) VALUES (
           $1, $2, 'string', $3, 'objectid',
           $4::bigint, 'number', $5::bigint,
           $6, 'string', $7, 'string', $8, $9::timestamptz[], 'array'
         )`,
        [
          String(doc._id),
          doc.source ?? null,
          doc.user_id ?? null,
          doc.offer_id ?? null,
          doc.merchant_id ?? null,
          doc.destination_hash ?? null,
          doc.destination_url ?? null,
          doc.deeplink ?? null,
          clickDates,
        ],
      );
    }
  }

  const hiddenCatalogue = () => [
    {
      _id: HIDDEN,
      source: 'optimise',
      offer_id: 1001,
      merchant_id: 778,
      offer_name: 'Hidden Campaign',
      status: 'approved',
      disabled: false,
      partner_availability: 'unavailable',
    },
    {
      _id: DECOY,
      source: 'involve',
      offer_id: 1001,
      offer_name: 'Involve Twin',
      status: 'approved',
      disabled: false,
      partner_availability: 'available',
    },
    {
      _id: LIVE,
      source: 'optimise',
      offer_id: 2002,
      offer_name: 'Live Shop',
      status: 'approved',
      disabled: false,
      partner_availability: 'available',
      cashback_allowed: true,
    },
    {
      _id: DRAFT,
      source: 'optimise',
      offer_id: 2003,
      offer_name: 'Draft Shop',
      status: 'pending_review',
      disabled: true,
      partner_availability: 'available',
    },
    {
      _id: OLD_HIDDEN,
      source: 'optimise',
      offer_id: 2004,
      offer_name: 'Old Hidden',
      status: 'approved',
      disabled: false,
      partner_availability: 'unavailable',
      partner_hidden_reason: 'link_paused',
      partner_hidden_at: new Date('2026-10-01T00:00:00.000Z'),
      partner_hidden_by_type: 'system',
      partner_hidden_by_id: 'earlier-sync',
      partner_hidden_by_label: 'Earlier sync',
      partner_hidden_was_live: true,
    },
  ];

  async function replayService(
    name: string,
    run: () => Promise<unknown>,
    setup: () => Promise<void>,
    opts?: { allowDriverFailure?: boolean },
  ) {
    replayed.add(`${name}.json`);
    await setup();
    const warnCalls: string[][] = [];
    const spy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation((...args: unknown[]) => {
        warnCalls.push(args.map((a) => String(a)));
      });
    let out: unknown;
    try {
      out = await run();
    } finally {
      spy.mockRestore();
    }
    const rec = JSON.parse(
      readFileSync(join(SERVICE_DIR, `${name}.json`), 'utf8'),
    ) as {
      output: unknown;
      effects?: { warnings?: string[][] };
    };
    if (opts?.allowDriverFailure) {
      expect((out as { ok: boolean }).ok).toBe(false);
    } else {
      expect(encodeJson(out)).toEqual(rec.output);
    }
    expect(warnCalls).toEqual(rec.effects?.warnings ?? []);
  }

  async function runSync(
    target: OptimiseService,
    campaigns: Record<string, unknown>[],
    complete = true,
  ) {
    jest
      .spyOn(target, 'fetchCampaignFeed')
      .mockResolvedValue({ campaigns, complete });
    try {
      return await target.syncOffers();
    } catch (error) {
      return thrown(error);
    }
  }

  it('an upsert of a listed hidden campaign leaves it hidden and hides the ones the list dropped', () =>
    replayService(
      'sync-hidden-stays-hidden',
      () => runSync(service, [CAMPAIGN], true),
      async () => {
        await resetOffers(hiddenCatalogue());
        await resetBaselines({
          _id: 'optimise',
          last_good_count: 1,
          last_good_at: new Date('2026-11-01T00:00:00.000Z'),
        });
      },
    ));

  it('an empty complete list writes nothing and hides nothing', () =>
    replayService(
      'sync-empty-list',
      () => runSync(service, [], true),
      async () => {
        await resetOffers(hiddenCatalogue());
        await resetBaselines(null);
      },
    ));

  it('an incomplete list upserts and refuses to hide', () =>
    replayService(
      'sync-incomplete',
      () => runSync(service, [CAMPAIGN], false),
      async () => {
        await resetOffers(hiddenCatalogue());
        await resetBaselines({
          _id: 'optimise',
          last_good_count: 4,
          last_good_at: new Date('2026-11-01T00:00:00.000Z'),
        });
      },
    ));

  it('a baseline store that cannot be read upserts and hides nothing', () =>
    replayService(
      'sync-baseline-down',
      () =>
        withBrokenPgTable(pool, SCHEMA, 'partner_feed_baselines', () =>
          runSync(service, [CAMPAIGN], true),
        ),
      async () => {
        await resetOffers([hiddenCatalogue()[0]]);
        await resetBaselines(null);
      },
    ));

  it('an offer store that cannot be read throws', () =>
    replayService(
      'sync-offer-down',
      () =>
        withBrokenPgTable(pool, SCHEMA, 'offers', () =>
          runSync(service, [CAMPAIGN], true),
        ),
      async () => {
        await resetOffers([]);
        await resetBaselines(null);
      },
      { allowDriverFailure: true },
    ));

  it('a fee store that cannot be read still upserts', () =>
    replayService(
      'sync-fee-down',
      async () => {
        process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
        return withBrokenPgTable(pool, SCHEMA, 'fee_rates', () =>
          runSync(service, [CAMPAIGN], true),
        );
      },
      async () => {
        await resetOffers([hiddenCatalogue()[0]]);
        await resetBaselines({
          _id: 'optimise',
          last_good_count: 1,
          last_good_at: new Date('2026-11-01T00:00:00.000Z'),
        });
      },
    ));

  it('a cached deeplink is the one for that member, and the tap is appended', () =>
    replayService(
      'deeplink-cached',
      async () => {
        const value = await service.readCachedDestinationLink({
          userId: USER,
          offerId: 1001,
          merchantId: 778,
          targetUrl: TARGET,
        });
        value?.recordTap?.();
        await settleWrites();
        return {
          deeplink: value?.deeplink ?? null,
          tapped: Boolean(value?.recordTap),
        };
      },
      () =>
        resetDeeplinks([
          {
            _id: LINK,
            source: 'optimise',
            user_id: USER,
            offer_id: 1001,
            merchant_id: 778,
            destination_hash: TARGET_HASH,
            destination_url: TARGET,
            deeplink: `${MINTED}&uid=${USER}`,
            click_date: [new Date('2026-11-01T00:00:00.000Z')],
          },
          {
            _id: OTHER_LINK,
            source: 'optimise',
            user_id: OTHER,
            offer_id: 1001,
            merchant_id: 778,
            destination_hash: TARGET_HASH,
            destination_url: TARGET,
            deeplink: `${MINTED}&uid=${OTHER}`,
            click_date: [new Date('2026-11-01T00:00:00.000Z')],
          },
        ]),
    ));

  it('a missing deeplink reads nothing back', () =>
    replayService(
      'deeplink-missing',
      () =>
        service.readCachedDestinationLink({
          userId: USER,
          offerId: 1001,
          merchantId: 778,
          targetUrl: TARGET,
        }),
      () => resetDeeplinks([]),
    ));

  it('a mint inserts one deeplink for that member', () =>
    replayService(
      'deeplink-mint',
      async () => {
        jest
          .spyOn(
            service as unknown as {
              generateDeeplink: (
                offerId: number,
                url: string,
              ) => Promise<string>;
            },
            'generateDeeplink',
          )
          .mockResolvedValue(MINTED);
        try {
          return await service.createTrackingLink({
            userId: USER,
            offerId: 1001,
            merchantId: 778,
            targetUrl: TARGET,
          });
        } catch (error) {
          return thrown(error);
        }
      },
      () => resetDeeplinks([]),
    ));

  it('an empty mint answers a gateway error and inserts nothing', () =>
    replayService(
      'deeplink-empty-mint',
      async () => {
        jest
          .spyOn(
            service as unknown as {
              generateDeeplink: (
                offerId: number,
                url: string,
              ) => Promise<string>;
            },
            'generateDeeplink',
          )
          .mockResolvedValue('');
        try {
          return await service.createTrackingLink({
            userId: USER,
            offerId: 1001,
            merchantId: 778,
            targetUrl: TARGET,
          });
        } catch (error) {
          return thrown(error);
        }
      },
      () => resetDeeplinks([]),
    ));

  it('an invalid member id throws before a deeplink read', () =>
    replayService(
      'deeplink-invalid-user',
      async () => {
        try {
          return await service.readCachedDestinationLink({
            userId: 'not-a-user',
            offerId: 1001,
            merchantId: 778,
            targetUrl: TARGET,
          });
        } catch (error) {
          return thrown(error);
        }
      },
      () => resetDeeplinks([]),
      { allowDriverFailure: true },
    ));

  it('a deeplink store that cannot be read throws', () =>
    replayService(
      'deeplink-store-down',
      async () => {
        try {
          return await withBrokenPgTable(pool, SCHEMA, 'deeplinks', () =>
            service.readCachedDestinationLink({
              userId: USER,
              offerId: 1001,
              merchantId: 778,
              targetUrl: TARGET,
            }),
          );
        } catch (error) {
          return thrown(error);
        }
      },
      () => resetDeeplinks([]),
      { allowDriverFailure: true },
    ));

  it('a tap that cannot be written still returns the cached link', () =>
    replayService(
      'deeplink-tap-down',
      async () => {
        const spy = jest
          .spyOn(adapter, 'appendTap')
          .mockRejectedValueOnce(new Error('tap store down'));
        try {
          const value = await service.readCachedDestinationLink({
            userId: USER,
            offerId: 1001,
            merchantId: 778,
            targetUrl: TARGET,
          });
          value?.recordTap?.();
          await settleWrites();
          return { deeplink: value?.deeplink ?? null };
        } finally {
          spy.mockRestore();
        }
      },
      () =>
        resetDeeplinks([
          {
            _id: LINK,
            source: 'optimise',
            user_id: USER,
            offer_id: 1001,
            merchant_id: 778,
            destination_hash: TARGET_HASH,
            destination_url: TARGET,
            deeplink: `${MINTED}&uid=${USER}`,
            click_date: [new Date('2026-11-01T00:00:00.000Z')],
          },
        ]),
    ));
});
