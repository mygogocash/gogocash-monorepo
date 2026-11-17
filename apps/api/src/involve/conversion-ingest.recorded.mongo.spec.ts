import { HttpException, Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { legacyNetworkConversionId } from 'src/affiliate/network-conversion-id';
import {
  GototrackActivationEvent,
  GototrackActivationEventSchema,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { mapAccesstradeConversionToConversionPayload } from 'src/accesstrade/accesstrade.mappers';
import { mapImpactNoticeToConversionPayload } from 'src/impact/impact.mappers';
import { mapOptimiseConversionToConversionPayload } from 'src/optimise/optimise.mappers';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  BrandTermsVersion,
  BrandTermsVersionSchema,
} from 'src/withdraw/schemas/brand-terms-version.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { lineEffectHash } from 'src/withdraw/partner-reversal-line';

import { ConversionIngestService } from './conversion-ingest.service';
import { FlaggedProgrammeHoldService } from './flagged-programme-hold.service';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';

// The exchange-rate lookup is the one call that leaves the process (an
// exchange-rate website). It is replaced by a stand-in whose calls are
// recorded; everything else in `utils/helper` is the real module.
const mockFxToUsd = jest.fn();
jest.mock('src/utils/helper', () => ({
  ...jest.requireActual('src/utils/helper'),
  convertToUSDWithSource: (...args: unknown[]) => mockFxToUsd(...args),
}));

/**
 * #6466 Part 1. The commands the conversion ingest service sends from its
 * postback entry points, recorded on the code before its database calls move
 * behind the data-access layer: `upsertFromPostback` (Involve) and
 * `upsertFromNetworkPostback` (AccessTrade, Optimise, Impact). Each step runs on
 * a real MongoDB replica set (`npm run test:mongo`; skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI) and is compared with a file under
 * `src/test-support/recorded/conversion-ingest-postback/`.
 *
 * KEPT, per step: the call; what it answered or threw; the Nest log lines; the
 * calls the stand-ins received, with their arguments; the driver commands on
 * every collection of the step's database (none is left out); and the rows
 * left behind (conversions, ledger lines, transitions, quarantines, outbox).
 *
 * REAL: the service, the conversion lifecycle (its legacy writer, the one
 * production runs today, and, for the `t` steps, its task-v2 writer, which
 * opens a MongoDB transaction), the helpers under `withdraw/` (cashback lock,
 * partner reversal line, purchase terms and upsize snapshots), the Shopee shop
 * stamp, the flagged programme hold service, and the mappers the controllers
 * call. STUBBED, with every call recorded: analytics, notifications, the
 * provisional score (its calls and its `enabledForIngestion` switch), sponsor
 * attribution, tracking taps, the partner order notice log, the rejection
 * reason queue, the task-v2 transaction gate (`durableJournalRequired`,
 * `assertReady`), the revision fence and the exchange rate lookup. The revision
 * fence records the instant and whether a session was passed (a boolean, never
 * the session). The write fence is not reachable from a postback (only a
 * scheduler run sets one), so it is not wired; Part 2 covers it.
 *
 * Transactions: the log keeps a command's `inTransaction: true` when the driver
 * sent `autocommit: false`, and keeps `commitTransaction` and
 * `abortTransaction` as rows with no collection (the shared summary drops
 * them). The task-v2 steps show the lifecycle's writes between those rows.
 *
 * Commands: what a recording sees is what `summarizeMongoCommand` keeps
 * (filter, update, limit, projection, a non-zero skip, upsert, multi). It drops
 * `maxTimeMS`, `hint`, `collation`, `arrayFilters`, concerns, session fields
 * and a generated insert `_id`. A sort is kept as ordered `[key, direction]`
 * pairs: the driver sends a Map, which the shared summary would turn into `{}`,
 * and a pair list keeps the order of a sort on two keys. A command the summary
 * does not know is kept as `{ op, collection }`. The handshake, ping and
 * session clean-up commands carry no collection and are not kept. `.lean()`
 * never reaches the driver, so it is not visible.
 *
 * Ids: a fixed id (hex starting `0f`) keeps its hex. A generated id is numbered
 * by its first appearance in the step (`generated-id-1`, `generated-id-2`), so
 * two ids that swap places change the recording. Two hashes are forced to one
 * word: the effect hash of a take-back line (it hashes a generated id) and the
 * ambiguity key of a quarantine (see `normalizeIds`). Any other hash longer
 * than an id keeps its last 16 hex digits.
 *
 * Guard configuration: production's value of CONVERSION_UPDATE_GUARD_ENABLED
 * is not known here (default off, knowledge/delivery/kill-switches.md). Both
 * settings are recorded: Involve with it off (01 to 11) and on (01a, 12a);
 * AccessTrade, Optimise and Impact with it on (every network step) and off
 * (70, 81a, 85a: the first save fails; 72a: the approval of a stored order).
 *
 * Not reachable from a postback, so not recorded: the merchant-order claim for
 * a network order (the AccessTrade, Optimise and Impact mappers do not carry
 * `adv_sub2`, the only field the claim reads for those shops), and the
 * take-back self-heal's merged-owner read (the notice's member is forwarded to
 * the kept account before it is compared with the stored row's member).
 *
 * A step's clock is 12:00 on 17 Nov 2026 in Bangkok plus its own number in
 * minutes (a letter suffix shares its number's clock). Every id is synthetic,
 * hosts end in `example.test`, and the clock and the environment variables are
 * set per step and restored in `finally`. A failed step does not stop the later
 * steps of its test: every failure is listed when the test ends.
 */
const RECORDED_NOW = new Date('2026-11-17T05:00:00.000Z');
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;
type Env = Record<string, string | null>;

/** A fixed id: the hex starts with `0f`, which no generated id does. */
const oid = (group: string, n: number) =>
  new Types.ObjectId(`0f${group}${String(n).padStart(20, '0')}`);
const USER = oid('a1', 1);
const USER2 = oid('a1', 2);
const OTHER = oid('a1', 3);
const MERGED = oid('a1', 4); // merged into USER
const CHAIN = oid('a1', 5); // merged into MERGED
const LOOP_A = oid('a1', 6); // merged into LOOP_B, which merges back
const LOOP_B = oid('a1', 7);
const ERASED = oid('a1', 8);
const DISABLED = oid('a1', 9);
const SG = oid('a1', 10);
const NO_ACCOUNT = oid('a1', 11);
const tag = (id: Types.ObjectId) => `user_id:${id.toHexString()}`;
const ACTIVATION = oid('b1', 1);
const MANUAL_ACTIVATION = oid('b1', 2);
const MISSING_ACTIVATION = oid('b1', 3);
const TAP = oid('c1', 1);

const PURCHASE = new Date('2026-11-15T05:00:00.000Z');
const MINT_AT = new Date('2026-11-01T05:00:00.000Z');
const HISTORY_FROM = '2026-11-01T00:00:00.000Z';

/** Involve sends zone-less local stamps; build one that reads back as `at`. */
const stamp = (at: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ` +
    `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
  );
};

type Query = Record<string, string | Date | undefined>;
/**
 * The query as sent: Involve's zone-less local stamp, built from the instant
 * the recording names, so the stored purchase time does not depend on TZ.
 */
const wire = (query: Query): Record<string, string | undefined> =>
  Object.fromEntries(
    Object.entries(query).map(([key, value]) => [
      key,
      value instanceof Date ? stamp(value) : value,
    ]),
  );

/** An Involve postback query, the member tagged and the offer minted. */
const q = (over: Query = {}): Query => ({
  conversion_id: '7001',
  offer_id: '10',
  offer_name: 'Synthetic Shop',
  datetime_conversion: PURCHASE,
  payout: '37.55',
  sale_amount: '1250.5',
  aff_sub: tag(USER),
  ...over,
});

describeLocalMongo(
  'conversion ingest postback routes, recorded before the layer list (#6466 Part 1)',
  () => {
    jest.setTimeout(180_000);
    let connection: Connection;
    const models: Record<string, Model<unknown>> = {};
    let legacy: ConversionIngestService;
    let v2: ConversionIngestService;
    const OLD_ENV = { ...process.env };
    const failures: string[] = [];

    // What the stand-ins were asked, per step.
    const calls: Record<string, unknown[]> = {
      analytics: [],
      notifications: [],
      provisionalScore: [],
      sponsorAttribution: [],
      trackingTaps: [],
      partnerNotices: [],
      rejectionReasons: [],
      revisionFence: [],
      durableJournalRequired: [],
      assertReady: [],
      enabledForIngestion: [],
      fx: [],
    };
    let fxRate: number | null = 0.74;
    let tapSnapshot: Row | undefined;

    const replayRaw = recordedServiceCalls(
      `${__dirname}/../test-support/recorded/conversion-ingest-postback`,
      {
        effects: {
          logs: loggerLines(),
          collaboratorCalls: {
            begin() {
              for (const list of Object.values(calls)) list.length = 0;
              mockFxToUsd.mockClear();
            },
            end() {
              return normalizeIds(JSON.parse(JSON.stringify(calls)));
            },
          },
          commands: commandLog(() => connection),
          rows: {
            begin: () => undefined,
            async end() {
              const out: Record<string, unknown> = {};
              for (const [name, target] of Object.entries(models)) {
                if (!ROW_SETS.has(name)) continue;
                out[name] = await rowsOf(target);
              }
              return out;
            },
          },
        },
      },
    );

    /**
     * One step. The clock is set from the step's own number (its name prefix),
     * then the shared replay runs. A failure is kept, not thrown.
     */
    const replay = async (
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ) => {
      jest.setSystemTime(
        new Date(RECORDED_NOW.getTime() + parseInt(name, 10) * 60_000),
      );
      generatedIds.clear();
      try {
        await replayRaw(name, call, run, prepare);
      } catch (error) {
        failures.push(
          `${name}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };

    async function withEnv(vars: Env, run: () => Promise<unknown>) {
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

    const pick = (kind: 'legacy' | 'v2') => (kind === 'v2' ? v2 : legacy);

    type Options = {
      kind?: 'legacy' | 'v2';
      env?: Env;
      /** Stored state made through the service before the step, no env. */
      stage?: () => Promise<void>;
      /** The world the step starts from. */
      world?: World;
      fx?: number | null;
      /** One store call that fails, as a one-shot rejection before the driver. */
      fail?: Fail;
    };
    type Fail = {
      collection: string;
      /** Mongoose query op (findOne, updateOne, ...) or `create`. */
      op: string;
      when?: (query: { getFilter(): Row; getUpdate(): unknown }) => boolean;
      /** Which matching call fails (1 = the first). */
      nth?: number;
    };

    /** Runs with the one store call failing; restores the store in `finally`. */
    async function withFailure(
      fail: Fail | undefined,
      run: () => Promise<unknown>,
    ): Promise<unknown> {
      if (!fail) return run();
      let seen = 0;
      const hit = () => {
        seen += 1;
        return seen === (fail.nth ?? 1);
      };
      let spy: jest.SpyInstance;
      if (fail.op === 'create') {
        const original = (
          models[fail.collection].create as (...a: unknown[]) => unknown
        ).bind(models[fail.collection]);
        spy = jest
          .spyOn(models[fail.collection], 'create')
          .mockImplementation(((...args: unknown[]) =>
            hit()
              ? Promise.reject(new Error('mongo down'))
              : original(...args)) as never);
      } else {
        const original = mongoose.Query.prototype.exec;
        spy = jest
          .spyOn(mongoose.Query.prototype, 'exec')
          .mockImplementation(function (
            this: {
              op: string;
              model: { collection: { collectionName: string } };
              getFilter(): Row;
              getUpdate(): unknown;
            },
            ...args: unknown[]
          ) {
            const matches =
              this.op === fail.op &&
              this.model.collection.collectionName ===
                models[fail.collection].collection.collectionName &&
              (!fail.when || fail.when(this));
            if (matches && hit())
              return Promise.reject(new Error('mongo down'));
            return (original as (...a: unknown[]) => unknown).apply(this, args);
          } as never);
      }
      try {
        return await run();
      } finally {
        spy.mockRestore();
      }
    }
    type World = {
      offers?: Row[];
      mints?: Row[];
      users?: Row[];
      lines?: Row[];
      activations?: Row[];
      fee?: Row | null;
      versions?: Row[];
      conversions?: Row[];
      /** Leave out the base mints (the member has no issued link). */
      dropMints?: boolean;
    };

    /** Involve: one `upsertFromPostback` step. */
    const involve = (
      name: string,
      note: string,
      query: Query,
      options: Options = {},
    ) =>
      replay(
        name,
        {
          method: 'upsertFromPostback',
          note,
          kind: options.kind ?? 'legacy',
          env: options.env ?? {},
          query,
        },
        () => {
          fxRate = options.fx === undefined ? 0.74 : options.fx;
          return caught(() =>
            withEnv(options.env ?? {}, () =>
              withFailure(options.fail, () =>
                pick(options.kind ?? 'legacy').upsertFromPostback(wire(query)),
              ),
            ),
          );
        },
        () => start(options),
      );

    type Network = 'accesstrade' | 'optimise' | 'impact';
    const MAPPERS: Record<
      Network,
      (raw: Record<string, unknown>) => Record<string, unknown> | null
    > = {
      accesstrade: mapAccesstradeConversionToConversionPayload,
      optimise: mapOptimiseConversionToConversionPayload,
      impact: mapImpactNoticeToConversionPayload,
    };

    /** A network: the controller's mapper, then `upsertFromNetworkPostback`. */
    const network = (
      name: string,
      note: string,
      source: Network,
      payload: Record<string, unknown>,
      options: Options = {},
    ) => {
      // Off, the legacy writer cannot first-save a provider-identity order on
      // MongoDB (#6501, step 70); every other network step runs with it on.
      const env = { ...GUARD, ...options.env };
      return replay(
        name,
        {
          method: 'upsertFromNetworkPostback',
          note,
          source,
          kind: options.kind ?? 'legacy',
          env,
          payload,
        },
        () => {
          fxRate = options.fx === undefined ? 0.74 : options.fx;
          return caught(() =>
            withEnv(env, () =>
              withFailure(options.fail, async () => {
                const mapped = MAPPERS[source](payload);
                if (!mapped) return 'SKIPPED';
                return pick(options.kind ?? 'legacy').upsertFromNetworkPostback(
                  mapped,
                  source,
                );
              }),
            ),
          );
        },
        () => start(options),
      );
    };

    /** Reset and seed the world, then run the stage that stores earlier state. */
    async function start(options: Options) {
      await seed(options.world ?? {});
      fxRate = 0.74;
      await options.stage?.();
    }

    /** Store a row the way production does: through the service. */
    const stageInvolve =
      (query: Query, env: Env = {}, kind: 'legacy' | 'v2' = 'legacy') =>
      async () => {
        await withEnv(env, () => pick(kind).upsertFromPostback(wire(query)));
      };
    const stageNetwork =
      (source: Network, payload: Record<string, unknown>, env: Env = {}) =>
      async () => {
        await withEnv({ ...GUARD, ...env }, async () => {
          await legacy.upsertFromNetworkPostback(
            MAPPERS[source](payload) as Row,
            source,
          );
        });
      };
    const stages =
      (...list: Array<() => Promise<void>>) =>
      async () => {
        for (const one of list) await one();
      };
    /** The pull's approval, or any other stored change, made directly. */
    const setRow = (filter: Row, set: Row) => async () => {
      await models.conversions.collection.updateOne(filter, { $set: set });
    };

    // ------------------------------------------------------------- world

    const BASE_OFFERS: Row[] = [
      {
        source: 'involve',
        offer_id: 10,
        merchant_id: 77,
        offer_name: 'Synthetic Shop',
        commission_store: 2.5,
        max_cap: 500,
        currency: 'THB',
      },
      {
        source: 'accesstrade',
        offer_id: 5101,
        merchant_id: 5101,
        offer_name: 'Synthetic AccessTrade Shop',
        commission_store: 2,
        currency: 'THB',
      },
      {
        source: 'optimise',
        offer_id: 5201,
        merchant_id: 5200,
        offer_name: 'Synthetic Optimise Shop',
        commission_store: 2,
        currency: 'THB',
      },
      {
        source: 'impact',
        offer_id: 5301,
        merchant_id: 5301,
        offer_name: 'Synthetic Impact Shop',
        commission_store: 2,
        currency: 'THB',
      },
    ];
    let mintSeq = 0;
    const mint = (
      user: Types.ObjectId,
      offer: number,
      merchant: number,
      source = 'involve',
    ): Row => ({
      _id: oid('d1', (mintSeq += 1)),
      source,
      user_id: user,
      offer_id: offer,
      merchant_id: merchant,
      createdAt: MINT_AT,
    });
    const member = (id: Types.ObjectId, extra: Row = {}): Row => ({
      _id: id,
      market: 'TH',
      ...extra,
    });
    const BASE_USERS: Row[] = [
      member(USER),
      member(USER2),
      member(OTHER),
      member(MERGED, { merged_into_user_id: USER }),
      member(CHAIN, { merged_into_user_id: MERGED }),
      member(LOOP_A, { merged_into_user_id: LOOP_B }),
      member(LOOP_B, { merged_into_user_id: LOOP_A }),
      member(ERASED, { anonymized_at: new Date('2026-11-10T05:00:00.000Z') }),
      member(DISABLED, { disabled: true }),
      member(SG, { market: 'SG' }),
    ];
    const BASE_MINTS: Row[] = [
      mint(USER, 10, 77),
      mint(USER, 5101, 5101, 'accesstrade'),
      mint(USER, 5201, 5200, 'optimise'),
      mint(USER, 5301, 5301, 'impact'),
      mint(MERGED, 10, 77),
      mint(CHAIN, 10, 77),
      mint(LOOP_A, 10, 77),
      mint(ERASED, 10, 77),
      mint(DISABLED, 10, 77),
      mint(SG, 10, 77),
      mint(NO_ACCOUNT, 10, 77),
    ];

    async function seed(world: World) {
      for (const target of Object.values(models)) {
        await target.collection.deleteMany({});
      }
      await connection
        .collection('conversion_merchant_order_claims')
        .deleteMany({});
      const put = async (name: string, rows: Row[] | undefined) => {
        if (rows && rows.length > 0) {
          await models[name].collection.insertMany(rows as never);
        }
      };
      await put('offers', world.offers ?? BASE_OFFERS);
      await put('deeplinks', world.mints ?? BASE_MINTS);
      await put('users', world.users ?? BASE_USERS);
      await put('walletadjustments', world.lines);
      await put('activations', world.activations);
      await put('brandtermsversions', world.versions);
      await put('conversions', world.conversions);
      if (world.fee !== null) {
        await put('feerates', [world.fee ?? { system: 30, max_cap: 100000 }]);
      }
    }
    /** The base world with extra offers, mints, users or lines added. */
    const plus = (extra: World): World => ({
      ...extra,
      offers: [...BASE_OFFERS, ...(extra.offers ?? [])],
      mints: [...(extra.dropMints ? [] : BASE_MINTS), ...(extra.mints ?? [])],
      users: [...BASE_USERS, ...(extra.users ?? [])],
    });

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
      const database = `recorded_ingest_postback_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      const hello = await connection.db!.admin().command({ hello: 1 });
      if (!hello.setName) {
        throw new Error('This suite needs a replica set (npm run test:mongo).');
      }
      const make = (key: string, name: string, schema: mongoose.Schema) => {
        models[key] = connection.model(name, schema) as never;
      };
      make('conversions', Conversion.name, ConversionSchema);
      make('offers', Offer.name, OfferSchema);
      make('deeplinks', Deeplink.name, DeeplinkSchema);
      make('users', User.name, UserSchema);
      make(
        'activations',
        GototrackActivationEvent.name,
        GototrackActivationEventSchema,
      );
      make('walletadjustments', WalletAdjustment.name, WalletAdjustmentSchema);
      make('feerates', FeeRate.name, FeeRateSchema);
      make(
        'brandtermsversions',
        BrandTermsVersion.name,
        BrandTermsVersionSchema,
      );
      make(
        'transitions',
        QuestConversionTransition.name,
        QuestConversionTransitionSchema,
      );
      make(
        'quarantines',
        QuestConversionQuarantine.name,
        QuestConversionQuarantineSchema,
      );
      make('outbox', QuestOutbox.name, QuestOutboxSchema);
      for (const target of Object.values(models)) {
        await target.createCollection();
      }
      await connection.createCollection('conversion_merchant_order_claims');
      // The unique keys a duplicate conversion and a duplicate line meet.
      await models.conversions.createIndexes();
      await models.walletadjustments.createIndexes();

      mockFxToUsd.mockImplementation(
        async (currency: string, amount: number) => {
          calls.fx.push({ currency, amount });
          return fxRate === null
            ? { usdAmount: null, exchangeRate: null, fxSource: null }
            : {
                usdAmount: amount * fxRate,
                exchangeRate: fxRate,
                fxSource: {
                  provider: 'synthetic',
                  botDay: null,
                  lastGood: false,
                },
              };
        },
      );

      const lifecycle = (durable: boolean) =>
        new QuestConversionLifecycleService(
          connection,
          models.conversions as never,
          models.transitions as never,
          models.quarantines as never,
          models.outbox as never,
          {
            durableJournalRequired: async (...args: unknown[]) => {
              calls.durableJournalRequired.push(args);
              return durable;
            },
            assertReady: async (...args: unknown[]) => {
              calls.assertReady.push(args);
              return undefined;
            },
          } as never,
          {
            // Whether a session was passed, never the session itself.
            freezeMatchingInSession: async (at: unknown, session?: unknown) => {
              calls.revisionFence.push({
                at,
                session: session !== undefined && session !== null,
              });
              return 0;
            },
          } as never,
        );
      const record =
        (key: string, answer?: () => unknown) =>
        (...args: unknown[]) => {
          calls[key].push(args);
          return answer ? answer() : Promise.resolve();
        };
      const build = (kind: 'legacy' | 'v2') =>
        new ConversionIngestService(
          models.conversions as never,
          models.offers as never,
          models.deeplinks as never,
          models.users as never,
          lifecycle(kind === 'v2') as never,
          { capture: record('analytics') } as never,
          { dispatch: record('notifications') } as never,
          models.activations as never,
          {
            enabledForIngestion: record('enabledForIngestion', () => true),
            enqueuePersistedConversion: record('provisionalScore', () =>
              Promise.resolve(1),
            ),
          } as never,
          { observeConversion: record('sponsorAttribution') } as never,
          {
            linkConversion: record('trackingTaps', () =>
              Promise.resolve(tapSnapshot),
            ),
            recordOrderState: record('trackingTaps'),
          } as never,
          { record: record('partnerNotices') } as never,
          { stampAndQueue: record('rejectionReasons') } as never,
          models.feerates as never,
          models.walletadjustments as never,
          models.brandtermsversions as never,
          new FlaggedProgrammeHoldService(
            models.offers as never,
            models.brandtermsversions as never,
          ),
        );
      legacy = build('legacy');
      v2 = build('v2');
    });

    beforeEach(() => {
      fxRate = 0.74;
      tapSnapshot = undefined;
      for (const key of ENV_KEYS) delete process.env[key];
    });

    afterEach(() => {
      const failed = failures.splice(0);
      if (failed.length > 0) {
        throw new Error(
          `${failed.length} recorded step(s) failed:\n\n${failed.join('\n\n')}`,
        );
      }
    });

    afterAll(async () => {
      process.env = { ...OLD_ENV };
      jest.restoreAllMocks();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      const orphans = replayRaw.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    // The approved, confirmed state a pull leaves, for the steps that start
    // from an order the partner already paid.
    const APPROVED = (id: number) =>
      setRow(
        { conversion_id: id },
        {
          conversion_status: 'approved',
          partner_approved_at: new Date('2026-11-16T05:00:00.000Z'),
        },
      );
    const PAID = (id: number) =>
      setRow(
        { conversion_id: id },
        {
          conversion_status: 'approved',
          partner_status: 'paid',
          partner_approved_at: new Date('2026-11-16T05:00:00.000Z'),
          partner_paid_at: new Date('2026-11-16T06:00:00.000Z'),
        },
      );
    const REVERSAL: Env = { PARTNER_REVERSAL_LINE_ENABLED: '1' };
    const LOCK: Env = { CASHBACK_LOCK_ENABLED: '1' };
    const GUARD: Env = { CONVERSION_UPDATE_GUARD_ENABLED: '1' };
    const BRAKE: Env = { INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED: 'false' };

    // ------------------------------------------------- Involve: statuses

    it('records Involve first, repeated and changed statuses', async () => {
      await involve(
        '01-first-pending-order-of-a-member-with-a-link',
        'matched mint, THB',
        q(),
      );
      await involve(
        '02-the-same-pending-order-again-is-one-effect',
        'duplicate outcome',
        q(),
        {
          stage: stageInvolve(q()),
        },
      );
      await involve(
        '03-stored-pending-order-then-rejected',
        'status change lands',
        q({ status: 'rejected' }),
        {
          stage: stageInvolve(q()),
        },
      );
      await involve(
        '04-approval-of-a-stored-pending-order-waits-for-the-pull',
        'D36, nothing written',
        q({ status: 'approved' }),
        {
          stage: stageInvolve(q()),
        },
      );
      await involve(
        '05-first-seen-approval-is-held-for-the-pull',
        'unconfirmed_first_approval',
        q({ conversion_id: '7002', status: 'approved' }),
      );
      await involve(
        '06-first-seen-paid-word-is-held-and-takes-no-word',
        'status paid, first seen',
        q({ conversion_id: '7003', status: 'paid' }),
      );
      const approved = stages(stageInvolve(q()), APPROVED(7001));
      await involve(
        '07-approval-on-a-stored-approved-order-writes-nothing',
        'postback_on_approved_order',
        q({ status: 'approved' }),
        { stage: approved },
      );
      await involve(
        '08-paid-word-on-a-stored-approved-order-writes-nothing',
        'postback_awaits_pull',
        q({ status: 'paid' }),
        { stage: approved },
      );
      await involve(
        '09-rejection-of-a-stored-approved-order-lands-with-the-line-off',
        'reversal switch off',
        q({ status: 'rejected' }),
        { stage: approved },
      );
      await involve(
        '10-brake-off-approves-a-stored-pending-order-and-stamps-the-time',
        'D36 brake false',
        q({ status: 'approved' }),
        { stage: stageInvolve(q()), env: BRAKE },
      );
      await involve(
        '01a-update-guard-on-first-save-of-a-pending-order',
        'guard on, Involve, nothing stored yet',
        q(),
        { env: GUARD },
      );
      const claimed = q({ adv_sub2: 'ORDER-90001' });
      await involve(
        '10a-brake-off-approval-claims-the-merchant-order',
        'adv_sub2 names the order: claim written, then the order',
        q({ status: 'approved', adv_sub2: 'ORDER-90001' }),
        { stage: stageInvolve(claimed), env: BRAKE },
      );
      await involve(
        '10b-brake-off-approval-of-an-order-another-row-holds-is-quarantined',
        'stored row of another member has the same merchant order: merchant order conflict',
        q({ status: 'approved', adv_sub2: 'ORDER-90001' }),
        {
          world: plus({
            conversions: [
              {
                // Fixed, so the seeded row sorts before the row the step saves.
                _id: oid('e1', 1),
                conversion_id: 6999,
                source: 'involve',
                offer_id: 10,
                merchant_id: 77,
                user_id: OTHER,
                aff_sub1: tag(OTHER),
                conversion_status: 'approved',
                adv_sub2: 'ORDER-90001',
                currency: 'THB',
                payout: 12,
                sale_amount: 400,
                datetime_conversion: PURCHASE,
                createdAt: PURCHASE,
                updatedAt: PURCHASE,
              },
            ],
          }),
          stage: stageInvolve(claimed),
          env: BRAKE,
        },
      );
      await involve(
        '12a-update-guard-on-repeat-of-a-pending-order',
        'guard on, Involve',
        q(),
        { stage: stageInvolve(q(), GUARD), env: GUARD },
      );
      await involve(
        '11-brake-off-paid-word-stamps-the-paid-time',
        'D36 brake false',
        q({ status: 'paid' }),
        { stage: stageInvolve(q()), env: BRAKE },
      );
    });

    // ------------------------------------------- Involve: lock and reversal

    it('records the cashback lock and the partner reversal on Involve orders', async () => {
      const approved = stages(stageInvolve(q()), APPROVED(7001));
      await involve(
        '12-lock-after-the-write-that-confirms-an-order',
        'lock on, brake false',
        q({ status: 'approved' }),
        { stage: stageInvolve(q()), env: { ...BRAKE, ...LOCK } },
      );
      await involve(
        '13-lock-before-the-write-on-a-confirmed-order',
        'lock on, rejection',
        q({ status: 'rejected' }),
        { stage: approved, env: LOCK },
      );
      await involve(
        '14-lock-skips-an-order-with-a-stored-payout-of-zero',
        'payout 0',
        q({ status: 'approved', payout: '0' }),
        {
          stage: stageInvolve(q({ payout: '0' })),
          env: { ...BRAKE, ...LOCK },
        },
      );
      await involve(
        '15-rejection-of-a-confirmed-order-writes-a-take-back-line',
        'line on',
        q({ status: 'rejected' }),
        { stage: approved, env: REVERSAL },
      );
      const cutOrder = q({ payout: '37.58' });
      await involve(
        '12b-lock-cuts-the-cashback-to-two-decimals',
        'payout 37.58, fee 30%: 26.306 is cut to 26.30, not rounded to 26.31',
        q({ status: 'approved', payout: '37.58' }),
        { stage: stageInvolve(cutOrder), env: { ...BRAKE, ...LOCK } },
      );
      await involve(
        '15a-take-back-cuts-the-amount-to-two-decimals',
        'payout 37.58, fee 30%: 26.306 is cut to 26.30, not rounded to 26.31',
        q({ status: 'rejected', payout: '37.58' }),
        {
          stage: stages(stageInvolve(cutOrder), APPROVED(7001)),
          env: REVERSAL,
        },
      );
      // No saved terms (the order was first stored before any fee existed), so
      // the take-back prices the order from the fee read now, and its own cut
      // is the one that applies.
      await involve(
        '15d-take-back-of-an-order-saved-without-terms-cuts-the-amount-to-two-decimals',
        'payout 37.58, fee 30% read at the notice: 26.306 is cut to 26.30',
        q({ status: 'rejected', payout: '37.58' }),
        {
          world: { ...plus({}), fee: null },
          stage: stages(stageInvolve(cutOrder), APPROVED(7001), async () => {
            await models.feerates.collection.insertOne({
              system: 30,
              max_cap: 100000,
            } as never);
          }),
          env: REVERSAL,
        },
      );
      // A crash between the take-back line and its marker: the line is stored,
      // the order is not marked. The merged-owner read of this self-heal (the
      // line looked up on the kept and the closed account) cannot be reached
      // from a postback: the notice's member is forwarded to the kept account
      // before the judge compares it with the stored row's member, so a row
      // that still names the closed account is `other_order` (see isNoticeOrder
      // in withdraw/partner-reversal-line.ts).
      const lineWithoutMarker = (owner: Types.ObjectId) => async () => {
        const row = (await models.conversions.collection.findOne({
          conversion_id: 7001,
        })) as Row;
        const key = `partner-reversal:${String(row._id)}:1:take_back`;
        await models.walletadjustments.collection.insertOne({
          user_id: owner,
          type: 'debit',
          amount: 26.28,
          currency: 'THB',
          reason: 'Synthetic Shop notice: The store did not confirm this order',
          partner_reversal: {
            kind: 'take_back',
            conversion_object_id: row._id,
            conversion_id: '7001',
            source: 'involve',
            episode: 1,
            partner_status: 'rejected',
            reason_type: 'other',
            brand: 'Synthetic Shop',
          },
          admin_id: 'system:partner-reversal',
          admin_name: 'Partner notice (automatic)',
          idempotency_key: key,
          idempotency_effect_hash: lineEffectHash({
            amount: 26.28,
            currency: 'THB',
            episode: 1,
            kind: 'take_back',
            conversion: String(row._id),
          }),
          createdAt: new Date('2026-11-17T04:00:00.000Z'),
          updatedAt: new Date('2026-11-17T04:00:00.000Z'),
          __v: 0,
        } as never);
      };
      await involve(
        '15b-take-back-line-without-its-marker-is-finished-by-the-next-rejection',
        'finishSplitPair: the stored line stands, the marker is written, the notice is answered as the take-back',
        q({ status: 'rejected' }),
        {
          stage: stages(approved, lineWithoutMarker(USER)),
          env: REVERSAL,
        },
      );
      await involve(
        '16-second-rejection-while-the-take-back-is-open-is-refused',
        'take_back_repeat',
        q({ status: 'rejected' }),
        {
          stage: stages(
            approved,
            stageInvolve(q({ status: 'rejected' }), REVERSAL),
          ),
          env: REVERSAL,
        },
      );
      await involve(
        '17-paid-then-reversed-order-takes-the-money-back',
        'paid word, paid-only cut-over',
        q({ status: 'rejected' }),
        {
          stage: stages(stageInvolve(q()), PAID(7001)),
          env: {
            ...REVERSAL,
            PAID_ONLY_WITHDRAW_FROM: '2026-11-01T00:00:00.000Z',
          },
        },
      );
      await involve(
        '18-take-back-is-skipped-for-a-currency-the-ledger-does-not-use',
        'stored EUR',
        q({ status: 'rejected' }),
        {
          stage: stages(
            approved,
            setRow({ conversion_id: 7001 }, { currency: 'EUR' }),
          ),
          env: REVERSAL,
        },
      );
      await involve(
        '19-take-back-line-write-fails-and-the-notice-is-not-saved',
        'create rejects',
        q({ status: 'rejected' }),
        {
          stage: approved,
          env: REVERSAL,
          fail: { collection: 'walletadjustments', op: 'create' },
        },
      );
    });

    // ------------------------------------------------- Involve: trust checks

    it('records the attribution and trust checks on Involve postbacks', async () => {
      await involve(
        '20-no-issued-link-for-the-member-and-shop-is-held',
        'member without a mint',
        q({ aff_sub: tag(USER2) }),
      );
      await involve(
        '21-offer-missing-from-the-catalogue-is-held-with-no-merchant',
        'offer 12 unknown',
        q({ offer_id: '12' }),
      );
      await involve(
        '22-no-member-tag-is-held-as-an-unattributed-link',
        'no aff_sub',
        q({ aff_sub: undefined }),
      );
      await involve(
        '23-guest-tag-is-held-as-an-unattributed-guest',
        'user_id:guest',
        q({ aff_sub: 'user_id:guest' }),
      );
      await involve(
        '24-claim-attached-order-is-matched-without-a-link',
        'member_claim row stored',
        q({ aff_sub: tag(USER2) }),
        {
          world: plus({
            conversions: [
              {
                conversion_id: 7001,
                source: 'involve',
                offer_id: 10,
                merchant_id: 77,
                user_id: USER2,
                aff_sub1: tag(USER2),
                conversion_status: 'pending',
                attribution_source: 'member_claim',
                currency: 'THB',
                payout: 37.55,
                sale_amount: 1250.5,
                datetime_conversion: PURCHASE,
                createdAt: PURCHASE,
                updatedAt: PURCHASE,
              },
            ],
          }),
        },
      );
      await involve(
        '25-a-repeat-keeps-the-reason-of-the-stored-hold',
        'stored unconfirmed_first_approval',
        q({ conversion_id: '7002', status: 'approved' }),
        {
          stage: stageInvolve(q({ conversion_id: '7002', status: 'approved' })),
        },
      );
      await involve(
        '26-purchase-dated-before-the-first-link-is-held',
        'predates_mint, ten days',
        q({ datetime_conversion: new Date('2026-10-20T05:00:00.000Z') }),
      );
      await involve(
        '27-purchase-minutes-old-skips-the-first-link-lookup',
        'inside the day of slack',
        q({ datetime_conversion: new Date('2026-11-17T04:30:00.000Z') }),
      );
      await involve(
        '28-link-issued-under-the-relinked-card-matches',
        'provider id 21, catalogue 20',
        q({ offer_id: '21' }),
        {
          world: plus({
            offers: [
              {
                source: 'involve',
                offer_id: 20,
                merchant_id: 88,
                provider_offer_id: 21,
                currency: 'THB',
              },
            ],
            mints: [mint(USER, 20, 88)],
          }),
        },
      );
      const released = stages(
        stageInvolve(q()),
        setRow(
          { conversion_id: 7001 },
          {
            hold_release: {
              at: new Date('2026-11-16T05:00:00.000Z'),
              by: 'synthetic-reviewer',
              reason: 'unmatched_attribution',
            },
          },
        ),
      );
      await involve(
        '29-approval-for-a-released-order-is-dropped',
        'released_row_postback_skipped',
        q({ status: 'approved' }),
        { stage: released },
      );
      await involve(
        '30-rejection-for-a-released-order-still-lands',
        'released order, rejected',
        q({ status: 'rejected' }),
        { stage: released },
      );
    });

    it('records the activation receipt checks on Involve postbacks', async () => {
      const activation = (over: Row = {}): Row => ({
        _id: ACTIVATION,
        user_id: USER.toHexString(),
        merchant_id: 'synthetic-merchant',
        offer_id: 10,
        network_merchant_id: 77,
        source: 'gototrack',
        deeplink: 'https://go.example.test/a',
        createdAt: MINT_AT,
        ...over,
      });
      const manualOffer: Row = {
        source: 'manual',
        offer_id: 900001,
        merchant_id: 900001,
        provider_offer_id: 10,
        provider_merchant_id: 77,
        currency: 'THB',
      };
      const manualActivation = (over: Row = {}): Row => ({
        _id: MANUAL_ACTIVATION,
        user_id: USER.toHexString(),
        merchant_id: 'synthetic-manual',
        offer_id: 900001,
        network_merchant_id: 77,
        provider_offer_id: 10,
        provider_merchant_id: 77,
        catalog_offer_id: 900001,
        catalog_offer_source: 'manual',
        catalog_max_cap: 200,
        catalog_currency: 'THB',
        catalog_policy_version: 1,
        source: 'shop_detail_manual',
        deeplink: 'https://go.example.test/m',
        expires_at: new Date('2026-12-17T05:00:00.000Z'),
        createdAt: MINT_AT,
        ...over,
      });
      await involve(
        '31-activation-of-the-same-member-stamps-the-receipt',
        'gototrack activation',
        q({ aff_sub2: ACTIVATION.toHexString() }),
        { world: plus({ activations: [activation()] }) },
      );
      await involve(
        '32-activation-of-another-member-is-held',
        'activation_user_mismatch',
        q({ aff_sub2: ACTIVATION.toHexString() }),
        {
          world: plus({
            activations: [activation({ user_id: OTHER.toHexString() })],
          }),
        },
      );
      await involve(
        '33-activation-id-that-resolves-to-nothing-is-held',
        'activation_receipt_unresolved',
        q({ aff_sub2: MISSING_ACTIVATION.toHexString() }),
        { world: plus({ activations: [activation()] }) },
      );
      await involve(
        '34-manual-offer-activation-matches-without-a-link',
        'manual receipt, live',
        q({ aff_sub2: MANUAL_ACTIVATION.toHexString() }),
        {
          world: plus({
            offers: [manualOffer],
            activations: [manualActivation()],
            dropMints: true,
          }),
        },
      );
      await involve(
        '35-manual-offer-activation-that-expired-is-held',
        'activation_expired',
        q({ aff_sub2: MANUAL_ACTIVATION.toHexString() }),
        {
          world: plus({
            offers: [manualOffer],
            activations: [
              manualActivation({
                expires_at: new Date('2026-11-16T05:00:00.000Z'),
              }),
            ],
          }),
        },
      );
      await involve(
        '36-manual-offer-without-a-receipt-is-held',
        'manual_activation_receipt_required',
        q(),
        { world: plus({ offers: [manualOffer] }) },
      );
      await involve(
        '37-manual-offer-repeat-after-expiry-recovers-the-stored-receipt',
        'stored attribution recovered',
        q({ aff_sub2: MANUAL_ACTIVATION.toHexString() }),
        {
          world: plus({
            offers: [manualOffer],
            activations: [manualActivation()],
          }),
          stage: stages(
            stageInvolve(q({ aff_sub2: MANUAL_ACTIVATION.toHexString() })),
            async () => {
              await models.activations.collection.updateOne(
                { _id: MANUAL_ACTIVATION },
                { $set: { expires_at: new Date('2026-11-16T05:00:00.000Z') } },
              );
            },
          ),
        },
      );
    });

    // ------------------------------------- Involve: a changed identity

    it('records a repeat notice that names another member or offer', async () => {
      const world = plus({
        offers: [
          {
            source: 'involve',
            offer_id: 20,
            merchant_id: 88,
            currency: 'THB',
          },
        ],
        mints: [mint(USER2, 10, 77), mint(USER, 20, 88)],
      });
      for (const [name, kind, number] of [
        ['legacy', 'legacy', '62'],
        ['task-v2', 'v2', '106'],
      ] as const) {
        const stage = stageInvolve(q(), {}, kind);
        await involve(
          `${number}-${name}-repeat-notice-of-another-member-is-quarantined`,
          'same conversion_id, aff_sub of another member: immutable_attribution_conflict',
          q({ aff_sub: tag(USER2) }),
          { kind, world, stage },
        );
        await involve(
          `${number}a-${name}-repeat-notice-of-another-offer-is-quarantined`,
          'same conversion_id, offer 20 instead of 10: immutable_attribution_conflict',
          q({ offer_id: '20' }),
          { kind, world, stage },
        );
      }
    });

    // -------------------------------------------------- Involve: members

    it('records the owner and market reads on Involve postbacks', async () => {
      await involve(
        '38-order-of-a-merged-member-lands-on-the-kept-account',
        'one hop',
        q({ aff_sub: tag(MERGED) }),
      );
      await involve(
        '38a-claim-attached-order-of-a-merged-member-is-matched',
        'sameMemberAfterMerges on the stored row',
        q({ aff_sub: tag(MERGED) }),
        {
          world: plus({
            dropMints: true,
            conversions: [
              {
                conversion_id: 7001,
                source: 'involve',
                offer_id: 10,
                merchant_id: 77,
                user_id: USER,
                aff_sub1: tag(USER),
                conversion_status: 'pending',
                attribution_source: 'member_claim',
                currency: 'THB',
                payout: 37.55,
                sale_amount: 1250.5,
                datetime_conversion: PURCHASE,
                createdAt: PURCHASE,
                updatedAt: PURCHASE,
              },
            ],
          }),
        },
      );
      await involve(
        '39-order-of-a-member-merged-twice-follows-the-chain',
        'two hops',
        q({ aff_sub: tag(CHAIN) }),
      );
      await involve(
        '40-merge-chain-that-loops-refuses-the-order',
        'conversion_owner_unresolved',
        q({ aff_sub: tag(LOOP_A) }),
      );
      await involve(
        '41-erased-member-keeps-the-order-and-its-market',
        'anonymized account',
        q({ aff_sub: tag(ERASED) }),
      );
      await involve(
        '42-member-with-no-account-row-gets-no-market',
        'no users row',
        q({ aff_sub: tag(NO_ACCOUNT) }),
      );
      await involve(
        '43-disabled-member-is-not-read-for-the-flag',
        'disabled: true',
        q({ aff_sub: tag(DISABLED) }),
      );
      await involve(
        '44-member-of-another-market-stamps-it',
        'market SG',
        q({ aff_sub: tag(SG) }),
      );
    });

    // ----------------------------------------------- Involve: price reads

    it('records the price read for a currency the ledger does not use', async () => {
      await involve(
        '45-order-in-a-currency-the-ledger-does-not-use-is-priced',
        'SGD at 0.74',
        q({ currency: 'SGD', payout: '12.345', sale_amount: '412.75' }),
      );
      await involve(
        '46-same-order-again-keeps-the-pinned-rate',
        'rate read from the row, no new quote',
        q({ currency: 'SGD', payout: '12.345', sale_amount: '412.75' }),
        {
          stage: stageInvolve(
            q({ currency: 'SGD', payout: '12.345', sale_amount: '412.75' }),
          ),
          fx: 0.5,
        },
      );
      await involve(
        '47-order-with-no-rate-is-stored-pending-in-its-currency',
        'no quote',
        q({ currency: 'SGD', payout: '12.345', sale_amount: '412.75' }),
        { fx: null },
      );
      await involve(
        '48-later-notice-prices-the-order-that-waited',
        'fx pending cleared',
        q({ currency: 'SGD', payout: '12.345', sale_amount: '412.75' }),
        {
          world: undefined,
          stage: async () => {
            fxRate = null;
            await pick('legacy').upsertFromPostback(
              wire(
                q({ currency: 'SGD', payout: '12.345', sale_amount: '412.75' }),
              ),
            );
            fxRate = 0.74;
          },
        },
      );
    });

    // ------------------------------------------- Involve: stamps and holds

    it('records the stamps, snapshots and holds written around an Involve order', async () => {
      const shopee = (over: Query = {}) =>
        q({
          offer_id: '5031',
          conversion_id: '7050',
          adv_sub5: '1234567|MALL|ORDERED_IN_SAME_SHOP',
          ...over,
        });
      const shopeeWorld = plus({
        offers: [
          {
            source: 'involve',
            offer_id: 5031,
            merchant_id: 103877,
            offer_name: 'Synthetic Marketplace',
            commission_store: 2,
            currency: 'THB',
          },
        ],
        mints: [mint(USER, 5031, 103877)],
      });
      await involve(
        '50-marketplace-order-stamps-the-provider-shop',
        'adv_sub5 read',
        shopee(),
        { world: shopeeWorld },
      );
      await involve(
        '51-marketplace-order-with-an-unreadable-shop-field-stamps-nothing',
        'adv_sub5 two parts',
        shopee({ adv_sub5: '1234567|MALL' }),
        { world: shopeeWorld },
      );
      await involve(
        '52-upsize-snapshot-is-saved-once-for-a-new-order',
        'enforce from 1 Nov',
        q(),
        {
          env: { UPSIZE_MAX_CAP_ENFORCE_FROM: HISTORY_FROM },
          world: plus({ offers: [] }),
        },
      );
      await involve(
        '53-terms-history-is-read-for-a-purchase-after-its-start',
        'BRAND_TERMS_HISTORY_FROM',
        q(),
        {
          env: { BRAND_TERMS_HISTORY_FROM: HISTORY_FROM },
          world: plus({
            versions: [
              {
                kind: 'fee_structure',
                effective_from: new Date('2026-10-01T00:00:00.000Z'),
                fee_percent: 25,
                global_max_cap: 90000,
              },
            ],
          }),
        },
      );
      await involve(
        '54-order-with-no-fee-structure-saves-no-terms',
        'fee_missing',
        q(),
        { world: { ...plus({}), fee: null } },
      );
      const compensated = plus({
        lines: [
          {
            user_id: USER,
            type: 'credit',
            reward_kind: 'compensation',
            amount: 10,
            currency: 'THB',
            compensation_order: { order_number_key: 'ORDER-11111111' },
            createdAt: new Date('2026-11-14T05:00:00.000Z'),
          },
        ],
      });
      await involve(
        '55-order-the-member-was-compensated-for-is-held',
        'adv_sub1 names the compensated order',
        q({ adv_sub1: 'ORDER-11111111' }),
        { world: compensated },
      );
      await involve(
        '56-compensation-hold-is-kept-on-a-later-write',
        'stored hold stays',
        q({ adv_sub1: 'ORDER-11111111' }),
        {
          world: compensated,
          stage: stageInvolve(q({ adv_sub1: 'ORDER-11111111' })),
        },
      );
      await involve(
        '56a-compensated-order-already-approved-is-not-moved',
        'compensated_order_already_paid',
        q({ adv_sub1: 'ORDER-11111111' }),
        {
          world: compensated,
          stage: stages(
            stageInvolve(q({ adv_sub1: 'ORDER-11111111' })),
            APPROVED(7001),
            setRow({ conversion_id: 7001 }, { flagged: false }),
          ),
        },
      );
      const flagged = plus({
        offers: [
          {
            source: 'involve',
            offer_id: 30,
            merchant_id: 99,
            cashback_allowed: false,
            currency: 'THB',
          },
        ],
        mints: [mint(USER, 30, 99)],
      });
      await involve(
        '57-new-order-on-a-programme-that-allows-no-cashback-is-held',
        'switch on',
        q({ offer_id: '30' }),
        { world: flagged, env: { PROGRAMME_NO_CASHBACK_HOLD_ENABLED: '1' } },
      );
      await involve(
        '57a-flagged-programme-hold-is-kept-on-a-later-write',
        'programme_cashback_hold_kept',
        q({ offer_id: '30' }),
        {
          world: flagged,
          env: { PROGRAMME_NO_CASHBACK_HOLD_ENABLED: '1' },
          stage: stageInvolve(q({ offer_id: '30' }), {
            PROGRAMME_NO_CASHBACK_HOLD_ENABLED: '1',
          }),
        },
      );
      await involve(
        '58-flagged-programme-switch-off-reads-nothing',
        'switch unset',
        q({ offer_id: '30' }),
        { world: flagged },
      );
      const capped = plus({
        offers: [
          {
            source: 'involve',
            offer_id: 40,
            merchant_id: 98,
            currency: 'THB',
            max_cap: 500,
          },
        ],
        mints: [mint(USER, 40, 98)],
      });
      const usd = q({
        offer_id: '40',
        currency: 'USD',
        payout: '3.25',
        sale_amount: '99.9',
      });
      await involve(
        '59-cap-currency-guard-on-holds-a-purchase-in-another-currency',
        'guard 1',
        usd,
        { world: capped, env: { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' } },
      );
      await involve(
        '59a-cap-currency-hold-is-kept-on-a-later-write',
        'cap_currency_purchase_hold_kept',
        usd,
        {
          world: capped,
          env: { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' },
          stage: stageInvolve(usd, { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' }),
        },
      );
      await involve(
        '59b-cap-currency-read-fails-with-the-guard-on',
        'offers read rejects, guard 1',
        usd,
        {
          world: capped,
          env: { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' },
          fail: {
            collection: 'offers',
            op: 'find',
            when: (query) =>
              JSON.stringify(query.getFilter()).includes(
                '"offer_id":40,"source":{"$in":["involve",null]}',
              ),
          },
        },
      );
      await involve(
        '60-cap-currency-guard-dry-run-only-logs',
        'guard dry-run',
        usd,
        {
          world: capped,
          env: { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: 'dry-run' },
        },
      );
      await involve(
        '61-tap-snapshot-is-copied-onto-the-order',
        'aff_sub3 names a tap',
        q({ aff_sub3: `t_${TAP.toHexString()}` }),
        {
          stage: async () => {
            tapSnapshot = {
              tap_id: TAP,
              tap_partner: 'involve',
              tap_flow: 'synthetic',
            };
          },
        },
      );
    });

    // ---------------------------------------------------------- AccessTrade

    const at = (over: Record<string, unknown> = {}) => ({
      conversionId: 'AT-synthetic-1',
      campaignId: 5101,
      campaignName: 'Synthetic AccessTrade Shop',
      uid: USER.toHexString(),
      conversionTime: '2026-11-15T05:00:00.000Z',
      status: 'pending',
      totalAmount: 980.25,
      reward: 24.5,
      ...over,
    });
    it('records AccessTrade postbacks', async () => {
      await network(
        '70-accesstrade-first-order-cannot-be-saved-with-the-update-guard-off',
        'legacy writer, guard unset: the first save of a provider-identity order fails (#6501)',
        'accesstrade',
        at(),
        { env: { CONVERSION_UPDATE_GUARD_ENABLED: null } },
      );
      await network(
        '69-accesstrade-first-pending-order',
        'matched link, guard on',
        'accesstrade',
        at(),
      );
      await network(
        '72a-accesstrade-approval-of-a-stored-order-with-the-update-guard-off',
        'order stored with the guard on; the guard is unset for the approval',
        'accesstrade',
        at({ status: 'success' }),
        {
          stage: stageNetwork('accesstrade', at()),
          env: { CONVERSION_UPDATE_GUARD_ENABLED: null },
        },
      );
      await network(
        '71-accesstrade-same-order-again',
        'duplicate',
        'accesstrade',
        at(),
        { stage: stageNetwork('accesstrade', at()) },
      );
      await network(
        '72-accesstrade-approval-is-stored-and-stamped',
        'networks may approve by postback',
        'accesstrade',
        at({ status: 'success' }),
        { stage: stageNetwork('accesstrade', at()) },
      );
      await network(
        '73-accesstrade-first-seen-approval-is-stored',
        'no pull to confirm, not held',
        'accesstrade',
        at({ status: 'approved' }),
      );
      await network(
        '74-accesstrade-rejection',
        'status change',
        'accesstrade',
        at({ status: 'cancel' }),
        { stage: stageNetwork('accesstrade', at()) },
      );
      await network(
        '75-accesstrade-order-with-no-link-is-held',
        'other member',
        'accesstrade',
        at({ uid: USER2.toHexString() }),
      );
      await network(
        '76-accesstrade-order-stored-under-the-old-id-keeps-it',
        'legacy 31-bit id',
        'accesstrade',
        at(),
        {
          stage: async () => {
            const legacyId = legacyNetworkConversionId(
              'accesstrade',
              'AT-synthetic-1',
            );
            await withEnv(GUARD, () =>
              legacy.upsertFromNetworkPostback(
                {
                  ...(MAPPERS.accesstrade(at()) as Row),
                  conversion_id: legacyId,
                },
                'accesstrade',
              ),
            );
          },
        },
      );
      await network(
        '77-accesstrade-approval-locks-the-confirmed-order',
        'lock on',
        'accesstrade',
        at({ status: 'success' }),
        { stage: stageNetwork('accesstrade', at()), env: LOCK },
      );
      const approvedAt = stages(
        stageNetwork('accesstrade', at({ status: 'success' })),
      );
      await network(
        '78-accesstrade-rejection-of-a-confirmed-order-writes-a-take-back',
        'line on',
        'accesstrade',
        at({ status: 'cancel' }),
        { stage: approvedAt, env: REVERSAL },
      );
      await network(
        '79-accesstrade-approval-while-a-take-back-is-open-is-not-restored',
        'restore_skipped: not authoritative',
        'accesstrade',
        at({ status: 'success' }),
        {
          stage: stages(
            approvedAt,
            stageNetwork('accesstrade', at({ status: 'cancel' }), REVERSAL),
          ),
          env: REVERSAL,
        },
      );
      await network(
        '80-accesstrade-store-read-fails-and-the-notice-is-not-saved',
        'predecessor read rejects',
        'accesstrade',
        at(),
        {
          fail: { collection: 'conversions', op: 'findOne', nth: 2 },
        },
      );
    });

    // -------------------------------------------------------------- Optimise

    const op = (over: Record<string, unknown> = {}) => ({
      conversionId: 'OP-synthetic-1',
      productId: 5201,
      advertiserId: 5200,
      campaignName: 'Synthetic Optimise Shop',
      uid: USER.toHexString(),
      conversionDate: '2026-11-15T05:00:00.000Z',
      status: 'pending',
      orderValue: 640.4,
      commission: 16.01,
      ...over,
    });
    it('records Optimise postbacks', async () => {
      await network(
        '81-optimise-first-pending-order',
        'matched link',
        'optimise',
        op(),
      );
      await network(
        '81a-optimise-first-order-with-the-update-guard-off',
        'legacy writer, guard unset: the first save of a provider-identity order',
        'optimise',
        op(),
        { env: { CONVERSION_UPDATE_GUARD_ENABLED: null } },
      );
      await network(
        '82-optimise-validated-order-is-stored-and-stamped',
        'validated',
        'optimise',
        op({ status: 'validated' }),
        { stage: stageNetwork('optimise', op()) },
      );
      await network(
        '83-optimise-rejection-passes-its-note-to-the-reason-queue',
        'rejectionReason',
        'optimise',
        op({ status: 'rejected', rejectionReason: 'synthetic: returned item' }),
        { stage: stageNetwork('optimise', op()) },
      );
    });

    // ---------------------------------------------------------------- Impact

    const im = (over: Record<string, unknown> = {}) => ({
      Id: 'IM-synthetic-1',
      CampaignId: 5301,
      CampaignName: 'Synthetic Impact Shop',
      State: 'PENDING',
      Payout: 8.75,
      Amount: 310.5,
      Currency: 'THB',
      EventDate: '2026-11-15T05:00:00.000Z',
      SubId1: USER.toHexString(),
      ...over,
    });
    it('records Impact notices', async () => {
      await network(
        '84-impact-notice-without-a-link-is-dropped',
        'no mint, nothing stored',
        'impact',
        im({ SubId1: USER2.toHexString() }),
      );
      await network(
        '85-impact-notice-with-a-link-is-stored-pending',
        'matched',
        'impact',
        im(),
      );
      await network(
        '85a-impact-first-notice-with-the-update-guard-off',
        'legacy writer, guard unset: the first save of a provider-identity order',
        'impact',
        im(),
        { env: { CONVERSION_UPDATE_GUARD_ENABLED: null } },
      );
      await network(
        '86-impact-approved-notice-is-stored-as-pending',
        'D36',
        'impact',
        im({ State: 'APPROVED' }),
      );
      await network(
        '87-impact-reversed-notice-rejects',
        'status change',
        'impact',
        im({ State: 'REVERSED' }),
        { stage: stageNetwork('impact', im()) },
      );
      await network(
        '88-impact-notice-for-a-released-order-is-dropped',
        'released row',
        'impact',
        im({ State: 'PENDING' }),
        {
          stage: stages(
            stageNetwork('impact', im()),
            setRow(
              { source: 'impact' },
              {
                hold_release: {
                  at: new Date('2026-11-16T05:00:00.000Z'),
                  by: 'synthetic-reviewer',
                  reason: 'unmatched_attribution',
                },
              },
            ),
          ),
        },
      );
    });

    // ------------------------------------------------------------- failures

    it('records the failures the service handles', async () => {
      await involve(
        '90-store-read-for-the-stored-order-fails',
        'predecessor read rejects, lookup phase',
        q(),
        { fail: { collection: 'conversions', op: 'findOne', nth: 1 } },
      );
      await involve(
        '91-store-read-for-the-link-fails',
        'deeplinks read rejects',
        q(),
        { fail: { collection: 'deeplinks', op: 'findOne' } },
      );
      await involve(
        '92-store-read-for-the-owner-fails',
        'users read rejects',
        q(),
        { fail: { collection: 'users', op: 'findOne' } },
      );
      await involve(
        '93-store-read-for-compensations-fails',
        'walletadjustments read rejects',
        q({ adv_sub1: 'ORDER-11111111' }),
        { fail: { collection: 'walletadjustments', op: 'findOne' } },
      );
      await involve('94-order-write-fails', 'lifecycle write rejects', q(), {
        fail: { collection: 'conversions', op: 'findOneAndUpdate' },
      });
      await involve(
        '95-partner-word-write-fails-after-the-order-was-saved',
        'partner_status update rejects',
        q({ status: 'pending' }),
        {
          fail: {
            collection: 'conversions',
            op: 'updateOne',
            when: (query) =>
              JSON.stringify(query.getUpdate()).includes('partner_status'),
          },
        },
      );
      await involve(
        '96-lock-write-fails-and-is-swallowed',
        'locked_cashback update rejects',
        q({ status: 'approved' }),
        {
          stage: stageInvolve(q()),
          env: { ...BRAKE, ...LOCK },
          fail: {
            collection: 'conversions',
            op: 'updateOne',
            when: (query) =>
              JSON.stringify(query.getUpdate()).includes('locked_cashback'),
          },
        },
      );
      await involve(
        '97-purchase-terms-write-fails-and-is-swallowed',
        'terms update rejects',
        q(),
        {
          fail: {
            collection: 'conversions',
            op: 'updateOne',
            when: (query) =>
              JSON.stringify(query.getUpdate()).includes('terms_fee_percent'),
          },
        },
      );
    });

    // ---------------------------------------------------------- transactions

    it('records the task-v2 writer, which opens a transaction', async () => {
      await involve('100-v2-first-pending-order', 'transaction', q(), {
        kind: 'v2',
      });
      await involve(
        '101-v2-same-order-again',
        'duplicate in a transaction',
        q(),
        { kind: 'v2', stage: stageInvolve(q(), {}, 'v2') },
      );
      await involve(
        '102-v2-first-seen-approval-is-held',
        'quarantine rows',
        q({ conversion_id: '7002', status: 'approved' }),
        { kind: 'v2' },
      );
      await involve(
        '103-v2-rejection-of-a-stored-pending-order',
        'order stored by the legacy writer (no task-v2 version yet): the status change is applied, in a transaction',
        q({ status: 'rejected' }),
        { kind: 'v2', stage: stageInvolve(q()) },
      );
      await involve(
        '103a-v2-postback-on-an-order-task-v2-stored-is-quarantined-as-ambiguous',
        'order stored by task-v2, a postback carries no update time: provider_order_ambiguous',
        q({ status: 'rejected' }),
        { kind: 'v2', stage: stageInvolve(q(), {}, 'v2') },
      );
      await network(
        '104-v2-accesstrade-first-pending-order',
        'transaction',
        'accesstrade',
        at(),
        { kind: 'v2' },
      );
      await involve(
        '105-v2-write-fails-inside-the-transaction-and-it-aborts',
        'insert rejects inside',
        q(),
        {
          kind: 'v2',
          fail: { collection: 'transitions', op: 'create' },
        },
      );
    });
  },
);

// ------------------------------------------------------------------ support

const ENV_KEYS = [
  'CASHBACK_LOCK_ENABLED',
  'PARTNER_REVERSAL_LINE_ENABLED',
  'PAID_ONLY_WITHDRAW_FROM',
  'INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED',
  'PROGRAMME_NO_CASHBACK_HOLD_ENABLED',
  'PROGRAM_CAP_CURRENCY_GUARD_ENABLED',
  'UPSIZE_MAX_CAP_ENFORCE_FROM',
  'BRAND_TERMS_HISTORY_FROM',
  'PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED',
  'CONVERSION_UPDATE_GUARD_ENABLED',
];
const ROW_SETS = new Set([
  'conversions',
  'walletadjustments',
  'transitions',
  'quarantines',
  'outbox',
]);

/**
 * Generated ids met in the current step, in order of first appearance. The
 * map is cleared when a step starts, and the effects of a step are read in a
 * fixed order, so the same id gets the same number on every run.
 */
const generatedIds = new Map<string, number>();
const generatedId = (hex: string) => {
  const key = hex.toLowerCase();
  let n = generatedIds.get(key);
  if (n === undefined) {
    n = generatedIds.size + 1;
    generatedIds.set(key, n);
  }
  return `generated-id-${n}`;
};

/**
 * A fixed id keeps its hex; a generated one is numbered by its first
 * appearance in the step (`generated-id-1`, `generated-id-2`), in an
 * ObjectId, in a summarized `{ $oid }` and inside a string such as an
 * idempotency key, so two ids that swap places change the recording.
 */
function normalizeIds(value: unknown): unknown {
  if (typeof value === 'string') {
    // Involve's zone-less local stamp kept in `raw`: shown as its instant, so
    // the recording does not depend on the time zone of the run.
    const local = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(
      value,
    );
    if (local) {
      const [, y, mo, d, h, mi, sec] = local.map(Number);
      return `local-stamp:${new Date(y, mo - 1, d, h, mi, sec).toISOString()}`;
    }
    // A run of exactly 24 hex digits is an id. A longer run is a hash: each
    // 24-digit part is blanked (the hash differs per run) and the rest kept, so
    // a change to a hash recipe still shows in its tail.
    return value.replace(/[0-9a-f]+/g, (run) =>
      run.length === 24
        ? run.startsWith('0f')
          ? run
          : generatedId(run)
        : run.replace(/[0-9a-f]{24}/g, (hex) =>
            hex.startsWith('0f') ? hex : 'generated-id',
          ),
    );
  }
  if (Array.isArray(value)) return Array.from(value as unknown[], normalizeIds);
  if (value instanceof Date) return value;
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (bson._bsontype === 'ObjectId' && bson.toHexString) {
      const hex = bson.toHexString();
      return hex.startsWith('0f') ? `fixed:${hex}` : generatedId(hex);
    }
    if (bson._bsontype) return value;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      // Two hashes are shown as one word. The effect hash of a take-back line
      // hashes the order's generated id, so it differs on every run. The
      // ambiguity key of a quarantine hashes only synthetic values, and two full
      // runs with it unforced kept its value, but the recordings were not
      // byte-identical (the key order of the quarantine's payload moves from run
      // to run), and a 64-digit hash under a key named `key` is flagged by the
      // secret scan at commit. So it stays forced; the word is used only for a
      // 64-digit hex value, so a change to its shape still shows.
      const hashed =
        typeof inner === 'string' &&
        (key === 'idempotency_effect_hash' ||
          (key === 'ambiguity_key' && /^[0-9a-f]{64}$/.test(inner)));
      out[key] = hashed ? 'hash-of-generated-id' : normalizeIds(inner);
    }
    return out;
  }
  return value;
}

async function rowsOf(target: Model<unknown>): Promise<unknown[]> {
  const rows = (await target.find().sort({ _id: 1 }).lean().exec()) as Row[];
  return rows.map((row) => normalizeIds(row));
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return {
      ok: true,
      value: normalizeIds(value === undefined ? null : value),
    };
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      message:
        typeof code === 'number'
          ? '(driver message left out)'
          : error instanceof Error
            ? error.message
            : String(error),
      ...(typeof code === 'number' ? { code } : {}),
      ...(error instanceof HttpException
        ? { status: error.getStatus(), response: error.getResponse() }
        : {}),
    };
  }
}

function loggerLines(): EffectSource {
  const lines: unknown[] = [];
  const spies: jest.SpyInstance[] = [];
  return {
    begin() {
      lines.length = 0;
      for (const spy of spies.splice(0)) spy.mockRestore();
      for (const level of ['log', 'warn', 'error'] as const) {
        spies.push(
          jest
            .spyOn(Logger.prototype, level)
            .mockImplementation((message: unknown) => {
              lines.push({ level, message: String(message) });
            }),
        );
      }
    },
    end() {
      for (const spy of spies.splice(0)) spy.mockRestore();
      return lines.splice(0);
    },
  };
}

/** A command with each Mongoose document array copied into a plain array. */
function plainCommand(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value as unknown[], plainCommand);
  if (value instanceof Date) return value;
  // The driver keeps a sort as a Map: kept as ordered [key, direction] pairs,
  // so a sort on two keys records which one comes first.
  if (value instanceof Map) {
    return Array.from(value.entries(), ([key, inner]) => [
      key,
      plainCommand(inner),
    ]);
  }
  if (value && typeof value === 'object') {
    if ((value as { _bsontype?: string })._bsontype) return value;
    const owned = value as { toObject?: () => unknown };
    if (typeof owned.toObject === 'function') {
      return plainCommand(owned.toObject());
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = plainCommand(inner);
    }
    return out;
  }
  return value;
}

/**
 * Driver commands the connection sends that carry no collection data of
 * their own: the handshake, health checks, authentication and session
 * clean-up. Every other command on the step's database is recorded.
 */
const NO_COLLECTION_COMMANDS = new Set([
  'hello',
  'isMaster',
  'ismaster',
  'ping',
  'endSessions',
  'saslStart',
  'saslContinue',
  'buildInfo',
  'buildinfo',
  'connectionStatus',
  'getParameter',
  'listDatabases',
]);

/**
 * Driver commands on every collection of the step's database during one
 * step, summarized as the shared log does, plus what it drops:
 * `inTransaction: true` on a command sent with `autocommit: false`, and
 * `commitTransaction` and `abortTransaction` as rows with no collection. A
 * command the shared summary does not know (a `distinct`, a `getMore`) is
 * kept as `{ op, collection }`, so a move that starts to send one shows up.
 * No collection is left out: a command on a collection no step seeds or reads
 * is recorded all the same.
 */
function commandLog(connection: () => Connection): EffectSource {
  const seen: unknown[] = [];
  type Started = { commandName: string; command: Record<string, unknown> };
  let listener: ((event: Started) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        if (
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction'
        ) {
          seen.push({ op: event.commandName });
          return;
        }
        if (NO_COLLECTION_COMMANDS.has(event.commandName)) return;
        const command = plainCommand(event.command) as Record<string, unknown>;
        if (command.$db !== connection().db?.databaseName) return;
        let rows = summarizeMongoCommand(event.commandName, command);
        if (rows.length === 0) {
          const named =
            event.commandName === 'getMore'
              ? command.collection
              : command[event.commandName];
          if (typeof named === 'string') {
            rows = [{ op: event.commandName, collection: named }];
          }
        }
        for (const row of rows) {
          seen.push(
            command.autocommit === false
              ? { ...(row as object), inTransaction: true }
              : row,
          );
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return normalizeIds(seen.splice(0));
    },
  };
}
