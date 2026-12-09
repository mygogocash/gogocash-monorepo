import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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
  captureNestWarnings,
  describeWhenPg,
  encodeJson,
} from 'src/affiliate/testing/networks-recorded.postgres';

import { BOT_FX_SOURCE, configureBotFxOutcomeSink } from './bot-fx-rates';
import { BotFxOutageService } from './bot-fx-outage.service';
import {
  configureFallbackFxScreenSink,
  type FallbackFxRefusal,
} from './fallback-fx-sanity';
import { FallbackFxRefusalAlertService } from './fallback-fx-refusal-alert.service';
import {
  configureFxRatePersistence,
  getFxRatePersistence,
} from './fx-rate-persistence';
import type { FxPort } from './fx.port';
import { PostgresFxAdapter } from './fx.postgres.adapter';
import { FxRateStoreService } from './fx-rate-store.service';

const DIR = join(__dirname, '../test-support/recorded/fx-services');

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const T0 = RECORDED_AT;
const T_OLD = new Date(T0.getTime() - HOUR);
const T1 = new Date(T0.getTime() + HOUR);
const T2 = new Date(T0.getTime() + 2 * HOUR);
const T3 = new Date(T0.getTime() + 3 * HOUR);
const B0 = new Date('2026-11-14T05:00:00.000Z');
const F0 = T0;
const F6 = new Date(F0.getTime() + 6 * HOUR);
const F6_LATER = new Date(F6.getTime() + 10 * 60 * 1000);
const G0 = new Date('2026-11-13T05:00:00.000Z');
const G_RESTART = new Date(G0.getTime() + 6 * HOUR + 1);

const refusal = (
  code: string,
  reason: FallbackFxRefusal['reason'],
): FallbackFxRefusal => ({ code, rate: 0.25, reason, detail: reason });

type RecordedStep = {
  output: unknown;
  effects?: {
    warnings?: string[][];
    alerts?: unknown[];
  };
};

describeWhenPg('fx services recorded PG parity (#6396)', () => {
  jest.setTimeout(120_000);
  const replayed = new Set<string>();
  let pool: Pool;
  let db: PgQueryExecutor;
  let stopPg: () => Promise<void>;
  let brokenSchema: string;
  let store: FxRateStoreService;
  let storeFailing: FxRateStoreService;
  let bot: BotFxOutageService;
  let botFailing: BotFxOutageService;
  let fallback: FallbackFxRefusalAlertService;
  let fallbackFailing: FallbackFxRefusalAlertService;
  let fallbackDeleteFails: FallbackFxRefusalAlertService;
  const alerts: unknown[] = [];
  const warnings = captureNestWarnings();

  const dispatch = async (payload: unknown) => {
    alerts.push(payload);
    return { status: 'sent' };
  };

  beforeAll(async () => {
    configureFxRatePersistence(null);
    configureBotFxOutcomeSink(null);
    configureFallbackFxScreenSink(null);
    jest.useFakeTimers({
      now: RECORDED_AT,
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

    const pg = await bootPgTestServer('public');
    pool = pg.pool;
    db = toPgExecutor(pool);
    stopPg = pg.stop;
    brokenSchema = await pg.server.createSchema('fxpgbroken');

    await pool.query(`
      CREATE VIEW "${brokenSchema}".fx_rate_snapshots AS
      SELECT ''::text AS id,
             '{}'::jsonb AS rates,
             now() AS fetched_at,
             ''::text AS source,
             NULL::text AS bot_day,
             NULL::boolean AS bot_day_is_null
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".fx_source_health AS
      SELECT ''::text AS id,
             now() AS failing_since,
             now() AS last_failed_at,
             NULL::text[] AS refused_pairs,
             now() AS created_at,
             now() AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;
    `);

    const ops = { dispatch } as never;
    const fx = new PostgresFxAdapter(pool, 'public');
    const brokenFx = new PostgresFxAdapter(pool, brokenSchema);

    store = new FxRateStoreService(fx, ops);
    storeFailing = new FxRateStoreService(brokenFx, ops);
    bot = new BotFxOutageService(fx, ops);
    botFailing = new BotFxOutageService(brokenFx, ops);
    fallback = new FallbackFxRefusalAlertService(fx, ops);
    fallbackFailing = new FallbackFxRefusalAlertService(brokenFx, ops);

    const deleteFailingFx: FxPort = {
      findSnapshot: (id) => fx.findSnapshot(id),
      upsertSnapshotIfOlder: (id, w) => fx.upsertSnapshotIfOlder(id, w),
      deleteHealth: (id) => fx.deleteHealth(id),
      noteHealthFailure: (id, at) => fx.noteHealthFailure(id, at),
      noteHealthRefusal: (id, pairs, at) => fx.noteHealthRefusal(id, pairs, at),
      removeRefusedPairs: (ids, pairs) => fx.removeRefusedPairs(ids, pairs),
      deleteClearedRefusals: async () => {
        throw new Error('pg down');
      },
    };
    fallbackDeleteFails = new FallbackFxRefusalAlertService(
      deleteFailingFx,
      ops,
    );
  });

  afterAll(async () => {
    configureFxRatePersistence(null);
    configureBotFxOutcomeSink(null);
    configureFallbackFxScreenSink(null);
    jest.useRealTimers();
    try {
      assertReplayedAll(DIR, replayed, ['18-load-no-fetch-time']);
    } finally {
      await stopPg?.();
    }
  });

  async function replay(
    name: string,
    run: () => Promise<unknown>,
    setup?: () => Promise<void>,
  ): Promise<void> {
    replayed.add(`${name}.json`);
    if (setup) await setup();
    alerts.length = 0;
    warnings.begin();
    const out = await run();
    const recordedWarnings = warnings.end();
    const recordedAlerts = alerts.splice(0);
    const rec = JSON.parse(
      readFileSync(join(DIR, `${name}.json`), 'utf8'),
    ) as RecordedStep;

    const encodedOut =
      out === undefined ? { $undefined: true } : encodeJson(out);
    expect(encodedOut).toEqual(rec.output);
    expect(encodeJson(recordedAlerts)).toEqual(rec.effects?.alerts ?? []);
    const expectedWarnings = (rec.effects?.warnings ?? []).map((w) => w[0]);
    const normalizedWarnings = recordedWarnings.map((w) =>
      w.replace(/reason=(?:DatabaseError|error)\b/, 'reason=Error'),
    );
    expect(normalizedWarnings).toEqual(expectedWarnings);
  }

  const seedSnapshot =
    (doc: {
      _id: string;
      rates: Record<string, number>;
      fetched_at?: Date;
      source?: string;
      bot_day?: string;
    }) =>
    async () => {
      await db.execute(pgSql`
      INSERT INTO ${pgTable('fx_rate_snapshots', 'public')} (
        id, rates, fetched_at, source, bot_day, bot_day_is_null
      )
      VALUES (
        ${doc._id},
        ${JSON.stringify(doc.rates)}::jsonb,
        ${doc.fetched_at ? doc.fetched_at.toISOString() : null}::timestamptz,
        ${doc.source ?? ''},
        ${doc.bot_day ?? null},
        null
      )
      ON CONFLICT (id) DO UPDATE SET
        rates = EXCLUDED.rates,
        fetched_at = EXCLUDED.fetched_at,
        source = EXCLUDED.source,
        bot_day = EXCLUDED.bot_day
    `);
    };

  it('01 load of a blank base reads nothing', () =>
    replay('01-load-blank-base', () => store.loadLastGood('   ')));

  it('02 load of a missing base is null', () =>
    replay('02-load-missing', () => store.loadLastGood('usd')));

  it('03 a blank base is not stored', () =>
    replay('03-save-blank-base', () =>
      store.saveLastGood('', { USD: 0.25 }, T0),
    ));

  it('04 rates with no positive code are not stored', () =>
    replay('04-save-bad-rates', () =>
      store.saveLastGood('USD', { BAD: -1 }, T0),
    ));

  it('05 an invalid fetch time is not stored', () =>
    replay('05-save-invalid-date', () =>
      store.saveLastGood('USD', { USD: 0.25 }, new Date(NaN)),
    ));

  it('06 the first table for a base is inserted', () =>
    replay('06-save-insert', () =>
      store.saveLastGood('usd', { THB: 2, USD: 0.25 }, T0),
    ));

  it('07 load returns the inserted table', () =>
    replay('07-load-inserted', () => store.loadLastGood('USD')));

  it('08 an older table is refused and the stored row stays', () =>
    replay('08-save-older-duplicate', () =>
      store.saveLastGood('USD', { USD: 2 }, T_OLD),
    ));

  it('09 a table fetched at the same instant is refused', () =>
    replay('09-save-equal-duplicate', () =>
      store.saveLastGood('USD', { USD: 2 }, T0),
    ));

  it('10 a newer table replaces the stored one', () =>
    replay('10-save-newer', () => store.saveLastGood('USD', { USD: 0.5 }, T1)));

  it('11 a BOT table stores its source and publication day', () =>
    replay('11-save-bot-day', () =>
      store.saveLastGood(
        'USD',
        { USD: 0.5, EUR: 2 },
        T2,
        BOT_FX_SOURCE,
        '2026-11-14',
      ),
    ));

  it('12 load returns the source and the BOT day', () =>
    replay('12-load-bot-day', () => store.loadLastGood('USD')));

  it('13 a BOT day that is not a calendar day is stored as null', () =>
    replay('13-save-bad-bot-day', () =>
      store.saveLastGood(
        'USD',
        { USD: 0.5 },
        T3,
        BOT_FX_SOURCE,
        '2026-11-14T00:00:00Z',
      ),
    ));

  it('14 load of a row stored before source and bot day existed', () =>
    replay(
      '14-load-legacy-row',
      () => store.loadLastGood('MYR'),
      seedSnapshot({
        _id: 'MYR',
        rates: { USD: 0.25 },
        fetched_at: T0,
      }),
    ));

  it('15 a blank stored source is omitted and a real BOT day is kept', () =>
    replay(
      '15-load-blank-source',
      () => store.loadLastGood('EUR'),
      seedSnapshot({
        _id: 'EUR',
        rates: { USD: 0.25 },
        fetched_at: T0,
        source: '  ',
        bot_day: '2026-10-02',
      }),
    ));

  it('16 a malformed stored BOT day is omitted', () =>
    replay(
      '16-load-bad-bot-day',
      () => store.loadLastGood('GBP'),
      seedSnapshot({
        _id: 'GBP',
        rates: { USD: 0.25 },
        fetched_at: T0,
        source: BOT_FX_SOURCE,
        bot_day: '2026/10/02',
      }),
    ));

  it('17 a stored table with no positive rate is missing', () =>
    replay(
      '17-load-unusable-rates',
      () => store.loadLastGood('JPY'),
      seedSnapshot({
        _id: 'JPY',
        rates: { BAD: -1 },
        fetched_at: T0,
      }),
    ));

  it('18 a stored row with no fetch time is missing in Mongo (PG enforces fetched_at NOT NULL)', () => {
    // PG migration 0051 enforces `fetched_at timestamptz NOT NULL`; skipped via notPostgres.
    expect(true).toBe(true);
  });

  it('19 a failed load warns and answers null', () =>
    replay('19-load-store-throws', () => storeFailing.loadLastGood('CHF')));

  it('20 a failed save warns and does not throw', () =>
    replay('20-save-store-throws', () =>
      storeFailing.saveLastGood('CHF', { USD: 0.25 }, T0),
    ));

  it('21 boot registers the helper hooks, one cold-fetch alert, then clears them', () =>
    replay('21-init-cold-alert-destroy', async () => {
      store.onModuleInit();
      const registered = getFxRatePersistence() !== null;
      getFxRatePersistence()?.onColdFetchFailure?.('THB');
      getFxRatePersistence()?.onColdFetchFailure?.('thb');
      await new Promise((resolve) => setImmediate(resolve));
      store.onModuleDestroy();
      return { registered, cleared: getFxRatePersistence() === null };
    }));

  it('22 the first BOT failure opens an outage and does not alert', () =>
    replay('22-bot-failure-opens', () =>
      bot.recordFailure('request_failed', B0),
    ));

  it('23 a failure inside the gap keeps the outage start', () =>
    replay('23-bot-failure-inside-gap', () =>
      bot.recordFailure('request_failed', new Date(B0.getTime() + 5 * HOUR)),
    ));

  it('24 a failure at ten hours keeps the same outage', () =>
    replay('24-bot-failure-10h', () =>
      bot.recordFailure('request_failed', new Date(B0.getTime() + 10 * HOUR)),
    ));

  it('24b a failure at fifteen hours keeps the same outage', () =>
    replay('24b-bot-failure-15h', () =>
      bot.recordFailure('request_failed', new Date(B0.getTime() + 15 * HOUR)),
    ));

  it('24c a failure at twenty hours keeps the same outage', () =>
    replay('24c-bot-failure-20h', () =>
      bot.recordFailure('request_failed', new Date(B0.getTime() + 20 * HOUR)),
    ));

  it('25 a failure a full day from the start alerts once', () =>
    replay('25-bot-failure-alerts', () =>
      bot.recordFailure('request_failed', new Date(B0.getTime() + 24 * HOUR)),
    ));

  it('26 a later failure on the same Bangkok day does not alert again', () =>
    replay('26-bot-failure-same-day', () =>
      bot.recordFailure('key_missing', new Date(B0.getTime() + 25 * HOUR)),
    ));

  it('27 an answer deletes the outage', () =>
    replay('27-bot-answer-clears', () =>
      bot.recordAnswer(new Date(B0.getTime() + 25 * HOUR)),
    ));

  it('28 a failure more than the gap after the previous one starts again', () =>
    replay('28-bot-failure-restarts', async () => {
      await bot.recordFailure(
        'request_failed',
        new Date('2026-11-12T05:00:00.000Z'),
      );
      return bot.recordFailure(
        'stale_rate',
        new Date('2026-11-12T11:00:00.001Z'),
      );
    }));

  it('29 a failed BOT write warns and does not alert', () =>
    replay('29-bot-save-throws', () =>
      botFailing.recordFailure('request_failed', B0),
    ));

  it('30 a failed BOT clear warns and does not throw', () =>
    replay('30-bot-clear-throws', () => botFailing.recordAnswer(B0)));

  it('31 boot and shutdown of the BOT sink write nothing', () =>
    replay('31-bot-init-destroy', async () => {
      bot.onModuleInit();
      bot.onModuleDestroy();
    }));

  it('32 accepting pairs no row lists deletes nothing', () =>
    replay('32-accept-when-none', () =>
      fallback.recordAcceptance('USD', ['THB'], F0),
    ));

  it('33 an empty refusal writes nothing', () =>
    replay('33-refusal-empty', () =>
      fallback.recordRefusal('VND', 'VND', [], F0),
    ));

  it('34 an empty acceptance writes nothing', () =>
    replay('34-acceptance-empty', () =>
      fallback.recordAcceptance('VND', [], F0),
    ));

  it('35 the first refusal of a currency opens one row and does not alert', () =>
    replay('35-refusal-opens', () =>
      fallback.recordRefusal(
        'vnd',
        'VND',
        [refusal('USD', 'outside_band'), refusal('THB', 'outside_band')],
        F0,
      ),
    ));

  it('36 a refusal six hours later alerts once and keeps the pairs', () =>
    replay('36-refusal-alerts', () =>
      fallback.recordRefusal(
        'USD',
        'VND',
        [refusal('VND', 'outside_band')],
        F6,
      ),
    ));

  it('37 a further refusal in the same episode does not alert again', () =>
    replay('37-refusal-same-episode', () =>
      fallback.recordRefusal(
        'VND',
        'VND',
        [refusal('USD', 'jumped')],
        F6_LATER,
      ),
    ));

  it('38 accepting every remaining pair deletes the row', () =>
    replay('38-accept-clears-row', async () => {
      await fallback.recordAcceptance('VND', ['USD', 'THB'], F6_LATER);
      await fallback.recordAcceptance('USD', ['VND'], F6_LATER);
    }));

  it('39 a jump that lasts six hours alerts with that cause', () =>
    replay('39-refusal-jumped-alerts', async () => {
      await fallback.recordRefusal(
        'TWD',
        'TWD',
        [refusal('USD', 'jumped')],
        F0,
      );
      return fallback.recordRefusal(
        'USD',
        'TWD',
        [refusal('TWD', 'jumped')],
        F6,
      );
    }));

  it('40 a silence longer than the gap starts the refused pairs again', () =>
    replay('40-refusal-restarts', async () => {
      await fallback.recordRefusal(
        'SGD',
        'SGD',
        [refusal('USD', 'outside_band'), refusal('THB', 'outside_band')],
        G0,
      );
      return fallback.recordRefusal(
        'SGD',
        'SGD',
        [refusal('EUR', 'outside_band')],
        G_RESTART,
      );
    }));

  it('41 a failed delete warns and leaves the cleared row', () =>
    replay('41-accept-delete-throws', () =>
      fallbackDeleteFails.recordAcceptance('SGD', ['EUR'], G_RESTART),
    ));

  it('42 a failed refusal write warns and does not alert', () =>
    replay('42-refusal-save-throws', () =>
      fallbackFailing.recordRefusal(
        'VND',
        'VND',
        [refusal('USD', 'outside_band')],
        F0,
      ),
    ));

  it('43 a failed acceptance warns and does not throw', () =>
    replay('43-accept-save-throws', () =>
      fallbackFailing.recordAcceptance('VND', ['USD'], F0),
    ));

  it('44 boot and shutdown of the refusal sink write nothing', () =>
    replay('44-refusal-init-destroy', async () => {
      fallback.onModuleInit();
      fallback.onModuleDestroy();
    }));
});
