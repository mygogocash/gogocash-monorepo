import path from 'node:path';

import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import { BOT_FX_SOURCE, configureBotFxOutcomeSink } from './bot-fx-rates';
import { BotFxOutageService } from './bot-fx-outage.service';
import {
  configureFallbackFxScreenSink,
  type FallbackFxRefusal,
} from './fallback-fx-sanity';
import { FallbackFxRefusalAlertService } from './fallback-fx-refusal-alert.service';
import {
  configureFxRatePersistence,
  EXCHANGERATE_API_FX_SOURCE,
  getFxRatePersistence,
} from './fx-rate-persistence';
import { MongoFxAdapter } from './fx.mongo.adapter';
import { FxRateStoreService } from './fx-rate-store.service';
import {
  FxRateSnapshot,
  FxRateSnapshotSchema,
} from './schemas/fx-rate-snapshot.schema';
import {
  FxSourceHealth,
  FxSourceHealthSchema,
} from './schemas/fx-source-health.schema';

/**
 * #6396 Part 1. `fx` has no route. This records what the three services
 * return, warn, alert and write on today's code: every public method, the
 * success path and the failure path. The move behind the port must leave
 * these files unchanged.
 *
 * 12:00 on 15 Nov 2026 in Bangkok is the frozen clock. Dates passed into the
 * services are absolute instants, so the files do not depend on the process
 * timezone. Commands drop `$db`, `lsid` and `txnNumber`.
 */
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

const SNAPSHOTS = 'fx_rate_snapshots';
const HEALTH = 'fx_source_health';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const refusal = (
  code: string,
  reason: FallbackFxRefusal['reason'],
): FallbackFxRefusal => ({ code, rate: 0.25, reason, detail: reason });

function throwingSnapshot() {
  return {
    findById: () => ({
      lean: () => ({
        exec: async () => {
          throw new Error('mongo down');
        },
      }),
    }),
    updateOne: () => ({
      exec: async () => {
        throw new Error('mongo down');
      },
    }),
  };
}

function throwingHealth() {
  const fail = () => ({
    exec: async () => {
      throw new Error('mongo down');
    },
  });
  return {
    findOneAndUpdate: () => ({
      lean: () => ({
        exec: async () => {
          throw new Error('mongo down');
        },
      }),
    }),
    deleteOne: () => fail(),
    updateMany: () => fail(),
    deleteMany: () => fail(),
  };
}

describeLocalMongo(
  'fx services, recorded output and row effects (#6396)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let snapshots: Model<FxRateSnapshot>;
    let health: Model<FxSourceHealth>;
    let store: FxRateStoreService;
    let storeFailing: FxRateStoreService;
    let bot: BotFxOutageService;
    let botFailing: BotFxOutageService;
    let fallback: FallbackFxRefusalAlertService;
    let fallbackFailing: FallbackFxRefusalAlertService;
    let fallbackDeleteFails: FallbackFxRefusalAlertService;
    const alerts: unknown[] = [];

    const alertLog = (): EffectSource => ({
      begin() {
        alerts.length = 0;
      },
      end: () => alerts.splice(0),
    });

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/fx-services'),
      {
        effects: {
          warnings: loggerWarningLog(),
          alerts: alertLog(),
          snapshots: changedRowsIn(conn, SNAPSHOTS),
          health: changedRowsIn(conn, HEALTH),
          commands: mongoCommandLog(conn, [SNAPSHOTS, HEALTH]),
        },
      },
    );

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
      const database = `recorded_fx_services_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      snapshots = connection.model(FxRateSnapshot.name, FxRateSnapshotSchema);
      health = connection.model(FxSourceHealth.name, FxSourceHealthSchema);
      await snapshots.createCollection();
      await snapshots.createIndexes();
      await health.createCollection();
      await health.createIndexes();
      if (snapshots.collection.name !== SNAPSHOTS) {
        throw new Error(`snapshot collection is ${snapshots.collection.name}`);
      }
      if (health.collection.name !== HEALTH) {
        throw new Error(`health collection is ${health.collection.name}`);
      }
      const ops = { dispatch } as never;
      const fxPort = (snapshot: unknown, sourceHealth: unknown) =>
        new MongoFxAdapter(snapshot as never, sourceHealth as never);
      store = new FxRateStoreService(fxPort(snapshots, health), ops);
      storeFailing = new FxRateStoreService(
        fxPort(throwingSnapshot(), throwingHealth()),
        ops,
      );
      bot = new BotFxOutageService(fxPort(snapshots, health), ops);
      botFailing = new BotFxOutageService(
        fxPort(throwingSnapshot(), throwingHealth()),
        ops,
      );
      fallback = new FallbackFxRefusalAlertService(
        fxPort(snapshots, health),
        ops,
      );
      fallbackFailing = new FallbackFxRefusalAlertService(
        fxPort(throwingSnapshot(), throwingHealth()),
        ops,
      );
      const flaky = {
        findOneAndUpdate: (...args: unknown[]) =>
          (health.findOneAndUpdate as (...inner: unknown[]) => unknown)(
            ...args,
          ),
        updateMany: (...args: unknown[]) =>
          (health.updateMany as (...inner: unknown[]) => unknown)(...args),
        deleteMany: () => ({
          exec: async () => {
            throw new Error('mongo down');
          },
        }),
      };
      fallbackDeleteFails = new FallbackFxRefusalAlertService(
        fxPort(snapshots, flaky),
        ops,
      );
    });

    afterAll(async () => {
      configureFxRatePersistence(null);
      configureBotFxOutcomeSink(null);
      configureFallbackFxScreenSink(null);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    const call = (
      service: string,
      method: string,
      input: Record<string, unknown>,
    ) => ({
      service,
      method,
      ...input,
    });

    const seedSnapshot = (doc: Record<string, unknown>) => async () => {
      await snapshots.collection.insertOne(doc);
    };

    it('01 load of a blank base reads nothing', () =>
      replay(
        '01-load-blank-base',
        call('FxRateStoreService', 'loadLastGood', { base: '   ' }),
        () => store.loadLastGood('   '),
      ));

    it('02 load of a missing base is null', () =>
      replay(
        '02-load-missing',
        call('FxRateStoreService', 'loadLastGood', { base: 'usd' }),
        () => store.loadLastGood('usd'),
      ));

    it('03 a blank base is not stored', () =>
      replay(
        '03-save-blank-base',
        call('FxRateStoreService', 'saveLastGood', {
          base: '',
          fetchedAt: T0.toISOString(),
        }),
        () => store.saveLastGood('', { USD: 0.25 }, T0),
      ));

    it('04 rates with no positive code are not stored', () =>
      replay(
        '04-save-bad-rates',
        call('FxRateStoreService', 'saveLastGood', {
          base: 'USD',
          rates: { BAD: -1 },
        }),
        () => store.saveLastGood('USD', { BAD: -1 }, T0),
      ));

    it('05 an invalid fetch time is not stored', () =>
      replay(
        '05-save-invalid-date',
        call('FxRateStoreService', 'saveLastGood', {
          base: 'USD',
          fetchedAt: 'invalid',
        }),
        () => store.saveLastGood('USD', { USD: 0.25 }, new Date(NaN)),
      ));

    it('06 the first table for a base is inserted', () =>
      replay(
        '06-save-insert',
        call('FxRateStoreService', 'saveLastGood', {
          base: 'usd',
          rates: { THB: 2, USD: 0.25 },
          fetchedAt: T0.toISOString(),
          source: EXCHANGERATE_API_FX_SOURCE,
          botDay: null,
        }),
        () => store.saveLastGood('usd', { THB: 2, USD: 0.25 }, T0),
      ));

    it('07 load returns the inserted table', () =>
      replay(
        '07-load-inserted',
        call('FxRateStoreService', 'loadLastGood', { base: 'USD' }),
        () => store.loadLastGood('USD'),
      ));

    it('08 an older table is refused and the stored row stays', () =>
      replay(
        '08-save-older-duplicate',
        call('FxRateStoreService', 'saveLastGood', {
          base: 'USD',
          fetchedAt: T_OLD.toISOString(),
        }),
        () => store.saveLastGood('USD', { USD: 2 }, T_OLD),
      ));

    it('09 a table fetched at the same instant is refused', () =>
      replay(
        '09-save-equal-duplicate',
        call('FxRateStoreService', 'saveLastGood', {
          base: 'USD',
          fetchedAt: T0.toISOString(),
        }),
        () => store.saveLastGood('USD', { USD: 2 }, T0),
      ));

    it('10 a newer table replaces the stored one', () =>
      replay(
        '10-save-newer',
        call('FxRateStoreService', 'saveLastGood', {
          base: 'USD',
          rates: { USD: 0.5 },
          fetchedAt: T1.toISOString(),
        }),
        () => store.saveLastGood('USD', { USD: 0.5 }, T1),
      ));

    it('11 a BOT table stores its source and publication day', () =>
      replay(
        '11-save-bot-day',
        call('FxRateStoreService', 'saveLastGood', {
          base: 'USD',
          fetchedAt: T2.toISOString(),
          source: BOT_FX_SOURCE,
          botDay: '2026-11-14',
        }),
        () =>
          store.saveLastGood(
            'USD',
            { USD: 0.5, EUR: 2 },
            T2,
            BOT_FX_SOURCE,
            '2026-11-14',
          ),
      ));

    it('12 load returns the source and the BOT day', () =>
      replay(
        '12-load-bot-day',
        call('FxRateStoreService', 'loadLastGood', { base: 'USD' }),
        () => store.loadLastGood('USD'),
      ));

    it('13 a BOT day that is not a calendar day is stored as null', () =>
      replay(
        '13-save-bad-bot-day',
        call('FxRateStoreService', 'saveLastGood', {
          base: 'USD',
          fetchedAt: T3.toISOString(),
          botDay: '2026-11-14T00:00:00Z',
        }),
        () =>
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
        call('FxRateStoreService', 'loadLastGood', { base: 'MYR' }),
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
        call('FxRateStoreService', 'loadLastGood', { base: 'EUR' }),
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
        call('FxRateStoreService', 'loadLastGood', { base: 'GBP' }),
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
        call('FxRateStoreService', 'loadLastGood', { base: 'JPY' }),
        () => store.loadLastGood('JPY'),
        seedSnapshot({
          _id: 'JPY',
          rates: { BAD: -1 },
          fetched_at: T0,
        }),
      ));

    it('18 a stored row with no fetch time is missing', () =>
      replay(
        '18-load-no-fetch-time',
        call('FxRateStoreService', 'loadLastGood', { base: 'XXX' }),
        () => store.loadLastGood('XXX'),
        seedSnapshot({
          _id: 'XXX',
          rates: { USD: 0.25 },
        }),
      ));

    it('19 a failed load warns and answers null', () =>
      replay(
        '19-load-store-throws',
        call('FxRateStoreService', 'loadLastGood', { base: 'CHF' }),
        () => storeFailing.loadLastGood('CHF'),
      ));

    it('20 a failed save warns and does not throw', () =>
      replay(
        '20-save-store-throws',
        call('FxRateStoreService', 'saveLastGood', { base: 'CHF' }),
        () => storeFailing.saveLastGood('CHF', { USD: 0.25 }, T0),
      ));

    it('21 boot registers the helper hooks, one cold-fetch alert, then clears them', () =>
      replay(
        '21-init-cold-alert-destroy',
        call('FxRateStoreService', 'onModuleInit', {}),
        async () => {
          store.onModuleInit();
          const registered = getFxRatePersistence() !== null;
          getFxRatePersistence()?.onColdFetchFailure?.('THB');
          getFxRatePersistence()?.onColdFetchFailure?.('thb');
          await new Promise((resolve) => setImmediate(resolve));
          store.onModuleDestroy();
          return { registered, cleared: getFxRatePersistence() === null };
        },
      ));

    it('22 the first BOT failure opens an outage and does not alert', () =>
      replay(
        '22-bot-failure-opens',
        call('BotFxOutageService', 'recordFailure', {
          reason: 'request_failed',
          at: B0.toISOString(),
        }),
        () => bot.recordFailure('request_failed', B0),
      ));

    it('23 a failure inside the gap keeps the outage start', () =>
      replay(
        '23-bot-failure-inside-gap',
        call('BotFxOutageService', 'recordFailure', {
          reason: 'request_failed',
          at: new Date(B0.getTime() + 5 * HOUR).toISOString(),
        }),
        () =>
          bot.recordFailure(
            'request_failed',
            new Date(B0.getTime() + 5 * HOUR),
          ),
      ));

    it('24 a failure at ten hours keeps the same outage', () =>
      replay(
        '24-bot-failure-10h',
        call('BotFxOutageService', 'recordFailure', {
          reason: 'request_failed',
          at: new Date(B0.getTime() + 10 * HOUR).toISOString(),
        }),
        () =>
          bot.recordFailure(
            'request_failed',
            new Date(B0.getTime() + 10 * HOUR),
          ),
      ));

    it('24b a failure at fifteen hours keeps the same outage', () =>
      replay(
        '24b-bot-failure-15h',
        call('BotFxOutageService', 'recordFailure', {
          reason: 'request_failed',
          at: new Date(B0.getTime() + 15 * HOUR).toISOString(),
        }),
        () =>
          bot.recordFailure(
            'request_failed',
            new Date(B0.getTime() + 15 * HOUR),
          ),
      ));

    it('24c a failure at twenty hours keeps the same outage', () =>
      replay(
        '24c-bot-failure-20h',
        call('BotFxOutageService', 'recordFailure', {
          reason: 'request_failed',
          at: new Date(B0.getTime() + 20 * HOUR).toISOString(),
        }),
        () =>
          bot.recordFailure(
            'request_failed',
            new Date(B0.getTime() + 20 * HOUR),
          ),
      ));

    it('25 a failure a full day from the start alerts once', () =>
      replay(
        '25-bot-failure-alerts',
        call('BotFxOutageService', 'recordFailure', {
          reason: 'request_failed',
          at: new Date(B0.getTime() + 24 * HOUR).toISOString(),
        }),
        () =>
          bot.recordFailure(
            'request_failed',
            new Date(B0.getTime() + 24 * HOUR),
          ),
      ));

    it('26 a later failure on the same Bangkok day does not alert again', () =>
      replay(
        '26-bot-failure-same-day',
        call('BotFxOutageService', 'recordFailure', {
          reason: 'key_missing',
          at: new Date(B0.getTime() + 25 * HOUR).toISOString(),
        }),
        () =>
          bot.recordFailure('key_missing', new Date(B0.getTime() + 25 * HOUR)),
      ));

    it('27 an answer deletes the outage', () =>
      replay(
        '27-bot-answer-clears',
        call('BotFxOutageService', 'recordAnswer', {
          at: new Date(B0.getTime() + 25 * HOUR).toISOString(),
        }),
        () => bot.recordAnswer(new Date(B0.getTime() + 25 * HOUR)),
      ));

    it('28 a failure more than the gap after the previous one starts again', () =>
      replay(
        '28-bot-failure-restarts',
        call('BotFxOutageService', 'recordFailure', {
          reason: 'stale_rate',
          at: new Date('2026-11-12T11:00:00.001Z').toISOString(),
        }),
        async () => {
          await bot.recordFailure(
            'request_failed',
            new Date('2026-11-12T05:00:00.000Z'),
          );
          return bot.recordFailure(
            'stale_rate',
            new Date('2026-11-12T11:00:00.001Z'),
          );
        },
      ));

    it('29 a failed BOT write warns and does not alert', () =>
      replay(
        '29-bot-save-throws',
        call('BotFxOutageService', 'recordFailure', {
          reason: 'request_failed',
        }),
        () => botFailing.recordFailure('request_failed', B0),
      ));

    it('30 a failed BOT clear warns and does not throw', () =>
      replay(
        '30-bot-clear-throws',
        call('BotFxOutageService', 'recordAnswer', { at: B0.toISOString() }),
        () => botFailing.recordAnswer(B0),
      ));

    it('31 boot and shutdown of the BOT sink write nothing', () =>
      replay(
        '31-bot-init-destroy',
        call('BotFxOutageService', 'onModuleInit', {}),
        async () => {
          bot.onModuleInit();
          bot.onModuleDestroy();
        },
      ));

    it('32 accepting pairs no row lists deletes nothing', () =>
      replay(
        '32-accept-when-none',
        call('FallbackFxRefusalAlertService', 'recordAcceptance', {
          base: 'USD',
          codes: ['THB'],
        }),
        () => fallback.recordAcceptance('USD', ['THB'], F0),
      ));

    it('33 an empty refusal writes nothing', () =>
      replay(
        '33-refusal-empty',
        call('FallbackFxRefusalAlertService', 'recordRefusal', {
          currency: 'VND',
        }),
        () => fallback.recordRefusal('VND', 'VND', [], F0),
      ));

    it('34 an empty acceptance writes nothing', () =>
      replay(
        '34-acceptance-empty',
        call('FallbackFxRefusalAlertService', 'recordAcceptance', {
          base: 'VND',
          codes: [],
        }),
        () => fallback.recordAcceptance('VND', [], F0),
      ));

    it('35 the first refusal of a currency opens one row and does not alert', () =>
      replay(
        '35-refusal-opens',
        call('FallbackFxRefusalAlertService', 'recordRefusal', {
          base: 'vnd',
          currency: 'VND',
          at: F0.toISOString(),
        }),
        () =>
          fallback.recordRefusal(
            'vnd',
            'VND',
            [refusal('USD', 'outside_band'), refusal('THB', 'outside_band')],
            F0,
          ),
      ));

    it('36 a refusal six hours later alerts once and keeps the pairs', () =>
      replay(
        '36-refusal-alerts',
        call('FallbackFxRefusalAlertService', 'recordRefusal', {
          base: 'USD',
          currency: 'VND',
          at: F6.toISOString(),
          reason: 'outside_band',
        }),
        () =>
          fallback.recordRefusal(
            'USD',
            'VND',
            [refusal('VND', 'outside_band')],
            F6,
          ),
      ));

    it('37 a further refusal in the same episode does not alert again', () =>
      replay(
        '37-refusal-same-episode',
        call('FallbackFxRefusalAlertService', 'recordRefusal', {
          base: 'VND',
          currency: 'VND',
          at: F6_LATER.toISOString(),
        }),
        () =>
          fallback.recordRefusal(
            'VND',
            'VND',
            [refusal('USD', 'jumped')],
            F6_LATER,
          ),
      ));

    it('38 accepting every remaining pair deletes the row', () =>
      replay(
        '38-accept-clears-row',
        call('FallbackFxRefusalAlertService', 'recordAcceptance', {
          currency: 'VND',
        }),
        async () => {
          await fallback.recordAcceptance('VND', ['USD', 'THB'], F6_LATER);
          await fallback.recordAcceptance('USD', ['VND'], F6_LATER);
        },
      ));

    it('39 a jump that lasts six hours alerts with that cause', () =>
      replay(
        '39-refusal-jumped-alerts',
        call('FallbackFxRefusalAlertService', 'recordRefusal', {
          currency: 'TWD',
          reason: 'jumped',
        }),
        async () => {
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
        },
      ));

    it('40 a silence longer than the gap starts the refused pairs again', () =>
      replay(
        '40-refusal-restarts',
        call('FallbackFxRefusalAlertService', 'recordRefusal', {
          currency: 'SGD',
          at: G_RESTART.toISOString(),
        }),
        async () => {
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
        },
      ));

    it('41 a failed delete warns and leaves the cleared row', () =>
      replay(
        '41-accept-delete-throws',
        call('FallbackFxRefusalAlertService', 'recordAcceptance', {
          base: 'SGD',
          codes: ['EUR'],
        }),
        () => fallbackDeleteFails.recordAcceptance('SGD', ['EUR'], G_RESTART),
      ));

    it('42 a failed refusal write warns and does not alert', () =>
      replay(
        '42-refusal-save-throws',
        call('FallbackFxRefusalAlertService', 'recordRefusal', {
          currency: 'VND',
        }),
        () =>
          fallbackFailing.recordRefusal(
            'VND',
            'VND',
            [refusal('USD', 'outside_band')],
            F0,
          ),
      ));

    it('43 a failed acceptance warns and does not throw', () =>
      replay(
        '43-accept-save-throws',
        call('FallbackFxRefusalAlertService', 'recordAcceptance', {
          base: 'VND',
          codes: ['USD'],
        }),
        () => fallbackFailing.recordAcceptance('VND', ['USD'], F0),
      ));

    it('44 boot and shutdown of the refusal sink write nothing', () =>
      replay(
        '44-refusal-init-destroy',
        call('FallbackFxRefusalAlertService', 'onModuleInit', {}),
        async () => {
          fallback.onModuleInit();
          fallback.onModuleDestroy();
        },
      ));
  },
);
