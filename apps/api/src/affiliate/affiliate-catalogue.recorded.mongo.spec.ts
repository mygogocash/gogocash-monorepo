import { Logger } from '@nestjs/common';
import mongoose, {
  Types,
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';

import { unavailableAffiliateSyncPatch } from 'src/affiliate/affiliate-commercial-sync';
import {
  PartnerFeedBaseline,
  PartnerFeedBaselineSchema,
} from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { BrandTermsVersionReader } from 'src/withdraw/brand-terms-versions';
import {
  BrandTermsVersion,
  BrandTermsVersionSchema,
} from 'src/withdraw/schemas/brand-terms-version.schema';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';

import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import type { AffiliateCataloguePort } from './affiliate-catalogue.port';
import {
  type CapCurrencyPlan,
  type HeldCapCurrency,
  capCurrencyGuardMode,
  capCurrencyMismatchFor,
  planCapCurrencyWrite,
  reportHeldCapCurrencies,
  settleCapCurrency,
  withCapCurrencyPlan,
} from './cap-currency-guard';
import {
  auditCatalogueVisibility,
  auditPartnerSyncCommercialChange,
  catalogueSyncActor,
  hideProgrammesMissingFromFeed,
  readFeedBaseline,
  recordFeedVerdict,
  type CatalogueActor,
  type CatalogueVisibilityRow,
} from './catalogue-visibility';

/**
 * #6398 Part 7a. The commands `catalogue-visibility` and `cap-currency-guard`
 * send at their store entry points, recorded before they move behind the
 * data-access layer. Each exported function that reaches MongoDB is replayed on
 * a real MongoDB (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI) and compared with a file under
 * `src/test-support/recorded/affiliate-p7a/`: the call, what it answered, the
 * Nest log lines, the driver commands on `offers` and `partner_feed_baselines`,
 * and the rows left behind.
 *
 * Each step sets the clock from its two-digit prefix before seeding, restores
 * `process.env` after any env-touching step, and seeds decoys so predicates and
 * gates are visible in row effects — not only the command log (accesstrade
 * #6711/#6723 shape). Steps 39–43 pin the cap-in-force history read, the
 * purchase-before-history guard, the held-mark entry and email skips, and the
 * alert-status release; steps 44–55 pin the remaining session writes, baseline
 * count guards, audit writers, upsize-only dry-run hold/alert, duplicate-program
 * deduplication, lost-claim skip, and empty-hide session path. Session steps
 * record `inSession: true` per driver command inside a transaction
 * (`autocommit === false`). Steps 72 to 75 pin the missing-field class: each
 * stores, with `collection.insertOne`, a row that lacks the one field a
 * predicate or an update target names (the hide's four liveness fields, both
 * caps of the compare-and-set, the held-record write's currency, and the
 * upsert's `$setOnInsert` currency). `create` and `insertMany` fill the schema
 * defaults, so a row they make never lacks one. Run one step alone with
 * `QA_LOCAL_MONGO_URI=... NODE_OPTIONS=--experimental-vm-modules npx jest --runTestsByPath src/affiliate/affiliate-catalogue.recorded.mongo.spec.ts -t '01-read-baseline-no-row$'`.
 */
const BASE_CLOCK = new Date('2026-11-17T05:00:00.000Z');
const RECORDINGS_DIR = `${__dirname}/../test-support/recorded/affiliate-p7a`;

function clockOf(stepName: string): Date {
  const n = Number.parseInt(stepName.slice(0, 2), 10);
  return new Date(BASE_CLOCK.getTime() + n * 60_000);
}
const OLD_AT = new Date('2026-10-01T00:00:00.000Z');

const INVOLVE = '65e100000000000000000001';
const OPT_LIVE = '65e100000000000000000002';
const OPT_DRAFT = '65e100000000000000000003';
const OPT_OLD = '65e100000000000000000004';
const OPT_INFEED = '65e100000000000000000005';
const INVOLVE_TWIN = '65e100000000000000000006';
const CAPPED = '65e100000000000000000007';
const PLAIN = '65e100000000000000000008';
const UNCAPPED = '65e100000000000000000009';
const DRYRUN = '65e10000000000000000000a';
const HELD_ROW = '65e10000000000000000000b';
const RACE_ROW = '65e10000000000000000000c';
const UPSERT_CAP = '65e10000000000000000000d';
const UPSERT_NEW = '65e10000000000000000000e';
const OPT_DISPLAY = '65e100000000000000000014';
const OPT_NOCB = '65e100000000000000000015';
const OPT_PENDING = '65e100000000000000000016';
const MISMATCH_ROW = '65e100000000000000000017';
const MISMATCH_OPT = '65e100000000000000000018';
const OPT_REJECTED = '65e100000000000000000019';
const HISTORY_LIVE = '65e10000000000000000001a';
const HISTORY_EARLY = '65e10000000000000000001b';
const ENTRY_DONE_ROW = '65e10000000000000000001c';
const EMAIL_DONE_ROW = '65e10000000000000000001d';
const ALERT_FAIL_ROW = '65e10000000000000000001e';
const OPT_DISABLED = '65e10000000000000000001f';
const MISMATCH_DECOY = '65e100000000000000000020';
const MISMATCH_INVOLVE_OTHER = '65e100000000000000000021';
const MISMATCH_MANUAL = '65e100000000000000000022';
const DECOY_CAS = '65e100000000000000000023';
const DECOY_RECORD_CAP = '65e100000000000000000024';
const DECOY_HELD_WRITE = '65e100000000000000000025';
const DECOY_CLEAR_HELD = '65e100000000000000000026';
const DECOY_HELD_MARK = '65e100000000000000000027';
const INVOLVE_FLIP = '65e100000000000000000028';
const INVOLVE_DRAFT_ABORT = '65e100000000000000000029';
const INVOLVE_UNAVAIL_ABORT = '65e10000000000000000002a';
const MISMATCH_UPSIZE = '65e10000000000000000002b';
const MISMATCH_BAD_ID = '65e10000000000000000002c';
// Steps 72 to 75: rows stored without the field their name says is absent.
const OPT_NO_AVAILABILITY = '65e10000000000000000002d';
const OPT_NO_AVAILABILITY_OFF = '65e10000000000000000002e';
const OPT_NO_DISABLED = '65e10000000000000000002f';
const OPT_NO_STATUS = '65e100000000000000000030';
const OPT_NO_CASHBACK = '65e100000000000000000031';
const UNCAPPED_NO_CAPS = '65e100000000000000000032';
const DECOY_CAS_NO_CAPS = '65e100000000000000000033';
const CAPPED_NO_CURRENCY = '65e100000000000000000034';
const DECOY_HELD_NO_CURRENCY = '65e100000000000000000035';
const UPSERT_NO_CURRENCY = '65e100000000000000000036';
const BRAND_LIVE = '65e200000000000000000099';
const HISTORY_FROM = new Date('2026-01-01T00:00:00.000Z');
const BOUGHT_IN_HISTORY = new Date('2026-11-04T03:00:00.000Z');
const BOUGHT_BEFORE_HISTORY = new Date('2025-12-31T00:00:00.000Z');

const FIXED_OFFERS = new Set([
  INVOLVE,
  OPT_LIVE,
  OPT_DRAFT,
  OPT_OLD,
  OPT_INFEED,
  INVOLVE_TWIN,
  CAPPED,
  PLAIN,
  UNCAPPED,
  DRYRUN,
  HELD_ROW,
  RACE_ROW,
  UPSERT_CAP,
  UPSERT_NEW,
  OPT_DISPLAY,
  OPT_NOCB,
  OPT_PENDING,
  MISMATCH_ROW,
  MISMATCH_OPT,
  OPT_REJECTED,
  HISTORY_LIVE,
  HISTORY_EARLY,
  ENTRY_DONE_ROW,
  EMAIL_DONE_ROW,
  ALERT_FAIL_ROW,
  OPT_DISABLED,
  MISMATCH_DECOY,
  MISMATCH_INVOLVE_OTHER,
  MISMATCH_MANUAL,
  DECOY_CAS,
  DECOY_RECORD_CAP,
  DECOY_HELD_WRITE,
  DECOY_CLEAR_HELD,
  DECOY_HELD_MARK,
  INVOLVE_FLIP,
  INVOLVE_DRAFT_ABORT,
  INVOLVE_UNAVAIL_ABORT,
  MISMATCH_UPSIZE,
  MISMATCH_BAD_ID,
  OPT_NO_AVAILABILITY,
  OPT_NO_AVAILABILITY_OFF,
  OPT_NO_DISABLED,
  OPT_NO_STATUS,
  OPT_NO_CASHBACK,
  UNCAPPED_NO_CAPS,
  DECOY_CAS_NO_CAPS,
  CAPPED_NO_CURRENCY,
  DECOY_HELD_NO_CURRENCY,
  UPSERT_NO_CURRENCY,
]);

const ACTOR: CatalogueActor = {
  type: 'system',
  id: `catalogue-sync:optimise:${'n'.repeat(180)}`,
  label: `Optimise catalogue sync ${'L'.repeat(400)}`,
};
const INVOLVE_ACTOR = catalogueSyncActor('involve');

const GOOD_VERDICT = { hide: true as const, feedCount: 2, baselineCount: 4 };
const REFUSED_VERDICT = {
  hide: false as const,
  why: 'short_list' as const,
  feedCount: 1,
  baselineCount: 4,
  minimumCount: 4,
};
const BASELINE_DOWN = {
  hide: false as const,
  why: 'baseline_unavailable' as const,
  feedCount: 1,
  baselineCount: null,
  minimumCount: null,
};
const FEED_INCOMPLETE = {
  hide: false as const,
  why: 'feed_incomplete' as const,
  feedCount: 3,
  baselineCount: 4,
  minimumCount: null,
};

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const WATCHED = ['offers', 'partner_feed_baselines', 'brand_terms_versions'];

const oid = (hex: string) => new Types.ObjectId(hex);

function heldPlan(clearHeld: boolean): CapCurrencyPlan {
  return {
    $set: { currency: 'SGD' },
    guarded: clearHeld
      ? null
      : {
          partnerCurrency: 'SGD',
          from: 'THB',
          to: 'SGD',
          capCurrency: 'THB',
          partnerCapCurrency: 'USD',
        },
    wouldHold: null,
    clearHeld,
  };
}

describeLocalMongo(
  'affiliate catalogue store entry points, recorded before the port (#6398 Part 7a)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let offers: Model<Offer>;
    let terms: Model<BrandTermsVersion>;
    let baselines: Model<PartnerFeedBaseline>;
    let brokenBaselines: Model<PartnerFeedBaseline>;
    // #6398 Part 7a: the helpers take the catalogue port, built on these
    // models in beforeAll, so the commands it sends are the ones recorded.
    let catalogue: AffiliateCataloguePort;
    let brokenCatalogue: AffiliateCataloguePort;
    let transactions = false;
    let reader: Connection;
    const activityCalls: unknown[] = [];
    const alertCalls: unknown[] = [];
    let updateManySpies: jest.SpyInstance[] = [];
    let offerUpdateMany: (
      ...args: Parameters<Model<Offer>['updateMany']>
    ) => ReturnType<Model<Offer>['updateMany']>;
    const OLD_ENV = snapshotEnvMap();

    function snapshotEnvMap(): Map<string, string> {
      const map = new Map<string, string>();
      for (const [key, value] of Object.entries(process.env)) {
        if (value !== undefined) map.set(key, value);
      }
      return map;
    }

    function restoreEnvMap(snapshot: Map<string, string>): void {
      for (const key of Object.keys(process.env)) {
        if (!snapshot.has(key)) delete process.env[key];
      }
      for (const [key, value] of snapshot) {
        if (process.env[key] !== value) process.env[key] = value;
      }
    }

    const replay = recordedServiceCalls(RECORDINGS_DIR, {
      effects: {
        logs: loggerLines(),
        commands: commandLog(() => connection, WATCHED),
        activityCalls: collected(activityCalls),
        alertCalls: collected(alertCalls),
        offerChanges: changedRowsIn(() => reader, 'offers'),
        baselineChanges: changedRowsIn(() => reader, 'partner_feed_baselines'),
        offerRows: {
          async begin() {
            return undefined;
          },
          async end() {
            return rowsOf(
              offers as unknown as Model<unknown>,
              { offer_id: 1, source: 1 },
              FIXED_OFFERS,
            );
          },
        },
        baselineRows: {
          async begin() {
            return undefined;
          },
          async end() {
            return connection
              .collection('partner_feed_baselines')
              .find()
              .sort({ _id: 1 })
              .toArray();
          },
        },
      },
    });

    const recordStep = (
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ) => {
      it(name, async () => {
        await replay(
          name,
          call,
          () => caught(run),
          async () => {
            restoreEnvMap(OLD_ENV);
            jest.setSystemTime(clockOf(name));
            for (const spy of updateManySpies.splice(0)) spy.mockRestore();
            activityCalls.length = 0;
            alertCalls.length = 0;
            await offers.deleteMany({});
            await baselines.deleteMany({});
            await terms.deleteMany({});
            if (prepare) await prepare();
          },
        );
      });
    };

    beforeAll(async () => {
      jest.useFakeTimers({
        now: BASE_CLOCK,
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
      const database = `recorded_affiliate_p7a_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      const hello = await connection.db!.admin().command({ hello: 1 });
      transactions = Boolean(hello.setName);
      offers = connection.model(Offer.name, OfferSchema);
      offerUpdateMany = offers.updateMany.bind(offers);
      terms = connection.model(BrandTermsVersion.name, BrandTermsVersionSchema);
      baselines = connection.model(
        PartnerFeedBaseline.name,
        PartnerFeedBaselineSchema,
      );
      await offers.createCollection();
      await terms.createCollection();
      await baselines.createCollection();
      await createFailingView(
        connection,
        baselines.collection.name,
        'partner_feed_baselines_failing',
      );
      brokenBaselines = connection.model(
        `${PartnerFeedBaseline.name}Failing`,
        PartnerFeedBaselineSchema,
        'partner_feed_baselines_failing',
      );
      catalogue = new MongoAffiliateCatalogueAdapter(offers, baselines);
      brokenCatalogue = new MongoAffiliateCatalogueAdapter(
        offers,
        brokenBaselines,
      );
      const databaseName = connection.db!.databaseName;
      reader = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
        .asPromise();
    });

    afterAll(async () => {
      for (const spy of updateManySpies.splice(0)) spy.mockRestore();
      restoreEnvMap(OLD_ENV);
      await reader?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      checkEveryStepReplayed(
        replay.unreplayed(),
        RECORDINGS_DIR,
        jestRunFilter(),
      );
    });

    function pinnedHiddenRows(rows: CatalogueVisibilityRow[]) {
      return [...rows]
        .sort((a, b) => String(a._id).localeCompare(String(b._id)))
        .map((row) => ({
          _id: String(row._id),
          offer_id: row.offer_id,
          source: row.source ?? null,
          brand_id: row.brand_id ?? null,
          name: row.name,
          live: row.live,
          ...(row.unreviewed === true ? { unreviewed: true as const } : {}),
        }));
    }

    async function withEnv(
      vars: Record<string, string | null>,
      run: () => Promise<unknown>,
    ) {
      const before = snapshotEnvMap();
      for (const [key, value] of Object.entries(vars)) {
        if (value === null) delete process.env[key];
        else process.env[key] = value;
      }
      try {
        return await run();
      } finally {
        restoreEnvMap(before);
      }
    }

    async function seedHideWorld() {
      for (const spy of updateManySpies.splice(0)) spy.mockRestore();
      await offers.deleteMany({});
      await offers.insertMany([
        {
          _id: oid(INVOLVE_TWIN),
          source: 'involve',
          offer_id: 2002,
          merchant_id: 20020,
          offer_name: 'Involve Twin',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: oid(OPT_LIVE),
          source: 'optimise',
          offer_id: 2002,
          merchant_id: 20021,
          offer_name: 'Live Shop',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
          brand_id: oid(BRAND_LIVE),
        },
        {
          _id: oid(OPT_DRAFT),
          source: 'optimise',
          offer_id: 2003,
          merchant_id: 20030,
          offer_name: 'Draft Shop',
          status: 'pending_review',
          disabled: true,
          partner_availability: 'available',
        },
        {
          _id: oid(OPT_OLD),
          source: 'optimise',
          offer_id: 2004,
          merchant_id: 20040,
          offer_name: 'Old Hidden',
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          partner_hidden_reason: 'link_paused',
          partner_hidden_at: OLD_AT,
          partner_hidden_by_type: 'system',
          partner_hidden_by_id: 'earlier',
          partner_hidden_by_label: 'Earlier sync',
          partner_hidden_was_live: true,
        },
        {
          _id: oid(OPT_INFEED),
          source: 'optimise',
          offer_id: 3001,
          merchant_id: 30010,
          offer_name: 'In Feed',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        },
        // Decoys: wrong source, in the $nin feed set, disabled, rejected, unavailable.
        {
          _id: oid('65e10000000000000000000f'),
          source: 'optimise',
          offer_id: 3001,
          merchant_id: 30011,
          offer_name: 'Decoy In Feed Dup',
          status: 'approved',
          disabled: true,
          partner_availability: 'available',
        },
        {
          _id: oid('65e100000000000000000010'),
          source: 'optimise',
          offer_id: 2999,
          merchant_id: 29990,
          offer_name: 'Decoy Rejected',
          status: 'rejected',
          disabled: false,
          partner_availability: 'available',
        },
        {
          _id: oid('65e100000000000000000011'),
          source: 'optimise',
          offer_id: 2998,
          merchant_id: 29980,
          offer_name: 'Decoy Already Unavailable',
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          partner_hidden_reason: 'link_paused',
        },
        {
          _id: oid(OPT_DISPLAY),
          source: 'optimise',
          offer_id: 2005,
          merchant_id: 20050,
          offer_name: 'Hidden Back',
          offer_name_display: '  Pretty Display  ',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
          brand_id: oid(BRAND_LIVE),
        },
        {
          _id: oid(OPT_NOCB),
          source: 'optimise',
          offer_id: 2006,
          merchant_id: 20060,
          offer_name: 'No Cashback',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: false,
        },
        {
          _id: oid(OPT_PENDING),
          source: 'optimise',
          offer_id: 2007,
          merchant_id: 20070,
          offer_name: 'Pending Live',
          status: 'pending_review',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: oid(OPT_REJECTED),
          source: 'optimise',
          offer_id: 2008,
          merchant_id: 20080,
          offer_name: 'Rejected Live',
          status: 'rejected',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        },
        {
          _id: oid(OPT_DISABLED),
          source: 'optimise',
          offer_id: 2009,
          merchant_id: 20090,
          offer_name: 'Disabled Approved',
          status: 'approved',
          disabled: true,
          partner_availability: 'available',
          cashback_allowed: true,
        },
      ] as never);
    }

    async function readOffer(id: string) {
      return offers.findById(id).lean();
    }

    async function seedOffer(doc: Record<string, unknown>) {
      await offers.deleteMany({ _id: doc._id });
      await offers.create(doc as never);
    }

    /**
     * A row stored exactly as written. `collection.insertOne` goes past the
     * schema, so a field left out here is absent in MongoDB. `seedOffer` and
     * `insertMany` fill the schema defaults (`status`, `partner_availability`,
     * `upsize_max_cap`, `source`), so a row they make never lacks one, and a
     * predicate that must match an absent field (`$ne`, `$nin`, `$not`, an
     * equality on null) is then never asked to.
     */
    async function seedRawOffer(doc: Record<string, unknown>) {
      await offers.collection.insertOne(doc as never);
    }

    /** What a hide saved on a row: its reason and the was-live marker. */
    async function hiddenMark(id: string) {
      const row = (await readOffer(id)) as unknown as Record<
        string,
        unknown
      > | null;
      return {
        reason: row?.partner_hidden_reason ?? null,
        wasLive: row?.partner_hidden_was_live ?? null,
      };
    }

    function seedCasDecoy() {
      return seedOffer({
        _id: oid(DECOY_CAS),
        source: 'optimise',
        offer_id: 5901,
        merchant_id: 59010,
        offer_name: 'Decoy Uncapped CAS',
        currency: 'USD',
        max_cap: 0,
        cap_currency: 'USD',
      });
    }

    function seedRecordCapDecoy() {
      return seedOffer({
        _id: oid(DECOY_RECORD_CAP),
        source: 'optimise',
        offer_id: 5902,
        merchant_id: 59020,
        offer_name: 'Decoy Empty Cap Currency',
        currency: 'USD',
        max_cap: 500,
      });
    }

    function seedHeldWriteDecoy() {
      return seedOffer({
        _id: oid(DECOY_HELD_WRITE),
        source: 'optimise',
        offer_id: 5903,
        merchant_id: 59030,
        offer_name: 'Decoy Held Write',
        currency: 'THB',
        max_cap: 500,
        cap_currency: 'THB',
      });
    }

    function seedClearHeldDecoy() {
      return seedOffer({
        _id: oid(DECOY_CLEAR_HELD),
        source: 'optimise',
        offer_id: 5904,
        merchant_id: 59040,
        offer_name: 'Decoy Clear Held',
        currency: 'THB',
        max_cap: 500,
        cap_currency: 'THB',
        partner_currency_held: {
          currency: 'SGD',
          kept: 'THB',
          since: OLD_AT,
        },
      });
    }

    function seedHeldMarkDecoy() {
      return seedOffer({
        _id: oid(DECOY_HELD_MARK),
        source: 'optimise',
        offer_id: 5905,
        merchant_id: 59050,
        offer_name: 'Decoy Held Mark',
        currency: 'USD',
        max_cap: 500,
        cap_currency: 'THB',
        partner_currency_held: {
          currency: 'SGD',
          kept: 'THB',
          since: OLD_AT,
        },
      });
    }

    recordStep(
      '01-read-baseline-no-row',
      { fn: 'readFeedBaseline', source: 'involve' },
      () => readFeedBaseline(catalogue, 'involve'),
    );

    recordStep(
      '02-read-baseline-involve',
      { fn: 'readFeedBaseline', source: 'involve' },
      () => readFeedBaseline(catalogue, 'involve'),
      async () => {
        await baselines.deleteMany({});
        await baselines.insertMany([
          {
            _id: 'involve',
            last_good_count: 141,
            last_good_at: OLD_AT,
          },
          {
            _id: 'optimise',
            last_good_count: 88,
            last_good_at: OLD_AT,
          },
          {
            _id: 'accesstrade',
            last_good_count: 5,
            last_good_at: OLD_AT,
          },
        ] as never);
      },
    );

    recordStep(
      '03-read-baseline-optimise-not-involve',
      { fn: 'readFeedBaseline', source: 'optimise' },
      async () => ({
        involve: await readFeedBaseline(catalogue, 'involve'),
        optimise: await readFeedBaseline(catalogue, 'optimise'),
      }),
      async () => {
        await baselines.deleteMany({});
        await baselines.insertMany([
          { _id: 'involve', last_good_count: 9, last_good_at: OLD_AT },
          { _id: 'optimise', last_good_count: 4, last_good_at: OLD_AT },
          { _id: 'accesstrade', last_good_count: 2, last_good_at: OLD_AT },
        ] as never);
      },
    );

    recordStep(
      '04-read-baseline-unavailable-no-model',
      { fn: 'readFeedBaseline', source: 'involve', model: 'absent' },
      () => readFeedBaseline(undefined, 'involve'),
    );

    recordStep(
      '05-read-baseline-unavailable-read-fails',
      { fn: 'readFeedBaseline', source: 'optimise', broken: true },
      () => readFeedBaseline(brokenCatalogue, 'optimise'),
      async () => {
        await baselines.deleteMany({});
        await baselines.create({
          _id: 'optimise',
          last_good_count: 4,
          last_good_at: OLD_AT,
        });
      },
    );

    recordStep(
      '06-record-feed-verdict-good-optimise',
      { fn: 'recordFeedVerdict', verdict: 'good' },
      async () => {
        await recordFeedVerdict(
          catalogue,
          'optimise',
          GOOD_VERDICT,
          new Date(),
        );
        return baselines.findById('optimise').lean();
      },
      async () => {
        await baselines.deleteMany({});
        await baselines.insertMany([
          { _id: 'involve', last_good_count: 9, last_good_at: OLD_AT },
          { _id: 'optimise', last_good_count: 4, last_good_at: OLD_AT },
        ] as never);
      },
    );

    recordStep(
      '07-record-feed-verdict-refused-involve',
      { fn: 'recordFeedVerdict', verdict: 'refused' },
      async () => {
        await recordFeedVerdict(
          catalogue,
          'involve',
          REFUSED_VERDICT,
          new Date(),
        );
        return baselines.findById('involve').lean();
      },
      async () => {
        await baselines.deleteMany({});
        await baselines.create({
          _id: 'involve',
          last_good_count: 4,
          last_good_at: OLD_AT,
        });
      },
    );

    recordStep(
      '08-record-feed-verdict-baseline-unavailable-skips',
      { fn: 'recordFeedVerdict', verdict: 'baseline_unavailable' },
      async () => {
        await recordFeedVerdict(
          catalogue,
          'optimise',
          BASELINE_DOWN,
          new Date(),
        );
        return baselines.findById('optimise').lean();
      },
      async () => {
        await baselines.deleteMany({});
        await baselines.create({
          _id: 'optimise',
          last_good_count: 4,
          last_good_at: OLD_AT,
        });
      },
    );

    recordStep(
      '09-record-feed-verdict-write-fails',
      { fn: 'recordFeedVerdict', broken: 'write' },
      async () => {
        const before = await baselines.findById('involve').lean();
        const spy = jest.spyOn(baselines, 'updateOne').mockImplementationOnce(
          () =>
            ({
              exec: () => Promise.reject(new Error('baseline down')),
            }) as never,
        );
        try {
          await recordFeedVerdict(
            catalogue,
            'involve',
            GOOD_VERDICT,
            new Date(),
          );
        } finally {
          spy.mockRestore();
        }
        return { before, after: await baselines.findById('involve').lean() };
      },
      async () => {
        await baselines.deleteMany({});
        await baselines.create({
          _id: 'involve',
          last_good_count: 4,
          last_good_at: OLD_AT,
        });
      },
    );

    recordStep(
      '10-hide-missing-live-and-draft',
      { fn: 'hideProgrammesMissingFromFeed' },
      async () => {
        const patch = unavailableAffiliateSyncPatch(new Date());
        const hidden = await hideProgrammesMissingFromFeed({
          catalogue,
          filter: { source: 'optimise', offer_id: { $nin: [3001] } },
          patch,
          actor: ACTOR,
          now: new Date(),
        });
        return {
          hidden: pinnedHiddenRows(hidden),
          live: await readOffer(OPT_LIVE),
          draft: await readOffer(OPT_DRAFT),
          old: await readOffer(OPT_OLD),
          infeed: await readOffer(OPT_INFEED),
          twin: await readOffer(INVOLVE_TWIN),
        };
      },
      seedHideWorld,
    );

    recordStep(
      '11-hide-missing-already-hidden-only-stamp',
      { fn: 'hideProgrammesMissingFromFeed', alreadyHidden: true },
      async () => {
        const patch = unavailableAffiliateSyncPatch(new Date());
        const hidden = await hideProgrammesMissingFromFeed({
          catalogue,
          filter: {
            source: 'optimise',
            offer_id: { $nin: [3001, 2003] },
          },
          patch,
          actor: ACTOR,
          now: new Date(),
        });
        return {
          hidden: pinnedHiddenRows(hidden),
          row: await readOffer(OPT_LIVE),
        };
      },
      async () => {
        await offers.deleteMany({});
        await offers.create({
          _id: oid(OPT_LIVE),
          source: 'optimise',
          offer_id: 2002,
          merchant_id: 20020,
          offer_name: 'Already Hidden',
          partner_availability: 'unavailable',
          partner_hidden_reason: 'partner_dropped',
          partner_hidden_at: OLD_AT,
        });
      },
    );

    recordStep(
      '12-hide-missing-with-session',
      { fn: 'hideProgrammesMissingFromFeed', session: true },
      async () => {
        if (!transactions) return { skipped: 'no replica set' };
        const patch = unavailableAffiliateSyncPatch(new Date());
        const session = await connection.startSession();
        try {
          let hidden: unknown = [];
          session.startTransaction();
          hidden = await hideProgrammesMissingFromFeed({
            catalogue,
            filter: { source: 'involve', offer_id: { $nin: [9001] } },
            patch,
            actor: INVOLVE_ACTOR,
            now: new Date(),
            session,
          });
          await session.commitTransaction();
          return {
            hidden: Array.isArray(hidden)
              ? pinnedHiddenRows(hidden as CatalogueVisibilityRow[])
              : hidden,
            row: await readOffer(INVOLVE),
          };
        } catch (error) {
          if (session.inTransaction()) await session.abortTransaction();
          throw error;
        } finally {
          await session.endSession();
        }
      },
      async () => {
        await offers.deleteMany({});
        await offers.create({
          _id: oid(INVOLVE),
          source: 'involve',
          offer_id: 9002,
          merchant_id: 90020,
          offer_name: 'Involve Missing',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        });
      },
    );

    recordStep(
      '13-hide-missing-first-write-fails',
      { fn: 'hideProgrammesMissingFromFeed', broken: 'hide-1' },
      async () => {
        const patch = unavailableAffiliateSyncPatch(new Date());
        try {
          await hideProgrammesMissingFromFeed({
            catalogue,
            filter: { source: 'optimise', offer_id: { $nin: [3001] } },
            patch,
            actor: ACTOR,
            now: new Date(),
          });
          return { ok: true };
        } catch (error) {
          return {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
          };
        }
      },
      async () => {
        await seedHideWorld();
        updateManySpies.push(
          jest
            .spyOn(offers, 'updateMany')
            .mockRejectedValueOnce(new Error('hide-1 down')),
        );
      },
    );

    recordStep(
      '14-hide-missing-second-write-fails',
      { fn: 'hideProgrammesMissingFromFeed', broken: 'hide-2' },
      async () => {
        const patch = unavailableAffiliateSyncPatch(new Date());
        try {
          await hideProgrammesMissingFromFeed({
            catalogue,
            filter: { source: 'optimise', offer_id: { $nin: [3001] } },
            patch,
            actor: ACTOR,
            now: new Date(),
          });
          return { ok: true };
        } catch (error) {
          return {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
            live: await readOffer(OPT_LIVE),
          };
        }
      },
      async () => {
        await seedHideWorld();
        updateManySpies.push(
          jest
            .spyOn(offers, 'updateMany')
            .mockImplementationOnce(function (this: Model<Offer>, ...args) {
              return offerUpdateMany.apply(this, args);
            })
            .mockRejectedValueOnce(new Error('hide-2 down')),
        );
      },
    );

    recordStep(
      '15-hide-missing-third-write-fails',
      { fn: 'hideProgrammesMissingFromFeed', broken: 'hide-3' },
      async () => {
        const patch = unavailableAffiliateSyncPatch(new Date());
        try {
          await hideProgrammesMissingFromFeed({
            catalogue,
            filter: { source: 'optimise', offer_id: { $nin: [3001] } },
            patch,
            actor: ACTOR,
            now: new Date(),
          });
          return { ok: true };
        } catch (error) {
          return {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
            live: await readOffer(OPT_LIVE),
            draft: await readOffer(OPT_DRAFT),
          };
        }
      },
      async () => {
        await seedHideWorld();
        updateManySpies.push(
          jest
            .spyOn(offers, 'updateMany')
            .mockImplementationOnce(function (this: Model<Offer>, ...args) {
              return offerUpdateMany.apply(this, args);
            })
            .mockImplementationOnce(function (this: Model<Offer>, ...args) {
              return offerUpdateMany.apply(this, args);
            })
            .mockRejectedValueOnce(new Error('hide-3 down')),
        );
      },
    );

    recordStep(
      '16-settle-no-before-row',
      { fn: 'settleCapCurrency', before: null },
      async () => {
        const held: HeldCapCurrency[] = [];
        const patch = await settleCapCurrency(
          catalogue,
          heldPlan(false),
          null,
          held,
        );
        return { patch, held };
      },
    );

    recordStep(
      '17-settle-uncapped-writes-partner-currency',
      { fn: 'settleCapCurrency', capped: false },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(PLAIN)
          .lean()) as unknown as Record<string, unknown>;
        const patch = await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        return {
          patch,
          held,
          after: await readOffer(PLAIN),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedOffer({
          _id: oid(PLAIN),
          source: 'optimise',
          offer_id: 5101,
          merchant_id: 51010,
          offer_name: 'Plain Shop',
          currency: 'THB',
          max_cap: 0,
          cap_currency: 'THB',
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '18-settle-capped-keeps-currency',
      { fn: 'settleCapCurrency', capped: true },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(CAPPED)
          .lean()) as unknown as Record<string, unknown>;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        return { held, after: await readOffer(CAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '19-settle-dry-run-records-cap-currency',
      { fn: 'settleCapCurrency', mode: 'dry-run' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(DRYRUN)
          .lean()) as unknown as Record<string, unknown>;
        const plan = planCapCurrencyWrite('dry-run', before, {
          currency: 'SGD',
        });
        await offers.updateOne({ _id: before._id }, { $set: plan.$set });
        await settleCapCurrency(catalogue, plan, before, held);
        return { held, after: await readOffer(DRYRUN) };
      },
      async () => {
        await seedRecordCapDecoy();
        await seedOffer({
          _id: oid(DRYRUN),
          source: 'involve',
          offer_id: 5103,
          merchant_id: 51030,
          offer_name: 'Dry Run Shop',
          currency: 'THB',
          max_cap: 500,
        });
      },
    );

    recordStep(
      '20-settle-clear-held',
      { fn: 'settleCapCurrency', clearHeld: true },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(HELD_ROW)
          .lean()) as unknown as Record<string, unknown>;
        await settleCapCurrency(catalogue, heldPlan(true), before, held);
        return { held, after: await readOffer(HELD_ROW) };
      },
      async () => {
        await seedClearHeldDecoy();
        await seedOffer({
          _id: oid(HELD_ROW),
          source: 'optimise',
          offer_id: 5104,
          merchant_id: 51040,
          offer_name: 'Held Row',
          currency: 'THB',
          upsize_max_cap: 250,
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '21-settle-cap-race-after-read',
      { fn: 'settleCapCurrency', race: 'admin-cap' },
      async () => {
        const before = (await offers
          .findById(RACE_ROW)
          .lean()) as unknown as Record<string, unknown>;
        const plan = planCapCurrencyWrite('on', before, { currency: 'SGD' });
        await offers.updateOne({ offer_id: 5105 }, { $set: { max_cap: 500 } });
        const held: HeldCapCurrency[] = [];
        await settleCapCurrency(catalogue, plan, before, held);
        return { held, after: await readOffer(RACE_ROW) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedOffer({
          _id: oid(RACE_ROW),
          source: 'involve',
          offer_id: 5105,
          merchant_id: 51050,
          offer_name: 'Race Row',
          currency: 'THB',
        });
      },
    );

    recordStep(
      '22-report-held-empty',
      { fn: 'reportHeldCapCurrencies', held: 0 },
      async () => {
        await reportHeldCapCurrencies(undefined, undefined, {
          source: 'optimise',
          actor: ACTOR,
          held: [],
          now: new Date(),
          catalogue,
        });
        return { activityCalls: activityCalls.length };
      },
    );

    recordStep(
      '23-report-held-on-with-activity',
      { fn: 'reportHeldCapCurrencies', mode: 'on' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(CAPPED)
          .lean()) as unknown as Record<string, unknown>;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await reportHeldCapCurrencies(
          {
            append: async (entry: unknown) => {
              activityCalls.push(entry);
            },
          },
          {
            dispatch: async (input: unknown) => {
              alertCalls.push(input);
              return { status: 'sent' };
            },
          } as never,
          {
            source: 'optimise',
            actor: ACTOR,
            held,
            now: new Date(),
            catalogue,
          },
        );
        return {
          heldCount: held.length,
          after: await readOffer(CAPPED),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '24-upsert-with-cap-plan-capped',
      { fn: 'withCapCurrencyPlan', upsert: 'capped' },
      async () => {
        const before = (await offers
          .findById(UPSERT_CAP)
          .lean()) as unknown as Record<string, unknown>;
        const update = {
          $set: { currency: 'SGD', commissions: [{ Commission: '7%' }] },
          $setOnInsert: { merchant_id: 778, offer_name: 'Upsert Capped' },
        };
        const plan = planCapCurrencyWrite('on', before, update.$set);
        await offers.updateOne(
          { source: 'optimise', offer_id: 5106 },
          withCapCurrencyPlan(update, plan),
          { upsert: true },
        );
        return { after: await readOffer(UPSERT_CAP) };
      },
      () =>
        seedOffer({
          _id: oid(UPSERT_CAP),
          source: 'optimise',
          offer_id: 5106,
          merchant_id: 51060,
          offer_name: 'Upsert Capped',
          currency: 'THB',
          max_cap: 500,
        }),
    );

    recordStep(
      '25-upsert-with-cap-plan-insert',
      { fn: 'withCapCurrencyPlan', upsert: 'insert' },
      async () => {
        const update = {
          $set: { currency: 'SGD', commissions: [{ Commission: '7%' }] },
          $setOnInsert: {
            merchant_id: 779,
            offer_name: 'Upsert New',
            source: 'optimise',
          },
        };
        const plan = planCapCurrencyWrite('on', null, update.$set);
        const planned = withCapCurrencyPlan(update, plan);
        await offers.updateOne(
          { source: 'optimise', offer_id: 5107 },
          {
            ...planned,
            $setOnInsert: {
              ...planned.$setOnInsert,
              _id: oid(UPSERT_NEW),
              offer_id: 5107,
            },
          },
          { upsert: true },
        );
        return { after: await readOffer(UPSERT_NEW) };
      },
    );

    recordStep(
      '26-settle-with-session',
      { fn: 'settleCapCurrency', session: true },
      async () => {
        if (!transactions) return { skipped: 'no replica set' };
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(UNCAPPED)
          .lean()) as unknown as Record<string, unknown>;
        const session = await connection.startSession();
        let patch: unknown;
        try {
          await session.withTransaction(async () => {
            patch = await settleCapCurrency(
              catalogue,
              planCapCurrencyWrite('on', before, { currency: 'VND' }),
              before,
              held,
              session as ClientSession,
            );
          });
        } finally {
          await session.endSession();
        }
        return { patch, held, after: await readOffer(UNCAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedOffer({
          _id: oid(UNCAPPED),
          source: 'accesstrade',
          offer_id: 5108,
          merchant_id: 51080,
          offer_name: 'Session Row',
          currency: 'THB',
          max_cap: 0,
        });
      },
    );

    recordStep(
      '27-plan-write-without-currency',
      { fn: 'planCapCurrencyWrite', gate: 'B18' },
      async () => {
        const before = (await offers
          .findById(PLAIN)
          .lean()) as unknown as Record<string, unknown>;
        const plan = planCapCurrencyWrite('on', before, {
          commissions: [{ Commission: '5%' }],
        });
        const held: HeldCapCurrency[] = [];
        const patch = await settleCapCurrency(catalogue, plan, before, held);
        return { plan, patch, held };
      },
      () =>
        seedOffer({
          _id: oid(PLAIN),
          source: 'optimise',
          offer_id: 5101,
          merchant_id: 51010,
          offer_name: 'Plain Shop',
          currency: 'USD',
          max_cap: 0,
        }),
    );

    recordStep(
      '28-guard-mode-off-writes-currency',
      { fn: 'settleCapCurrency', mode: 'off', gate: 'B19' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(PLAIN)
          .lean()) as unknown as Record<string, unknown>;
        return withEnv(
          { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: null },
          async () => {
            const plan = planCapCurrencyWrite(capCurrencyGuardMode(), before, {
              currency: 'SGD',
            });
            const patch = await settleCapCurrency(
              catalogue,
              plan,
              before,
              held,
            );
            return {
              plan,
              patch,
              held,
              after: await readOffer(PLAIN),
            };
          },
        );
      },
      () =>
        seedOffer({
          _id: oid(PLAIN),
          source: 'optimise',
          offer_id: 5101,
          merchant_id: 51010,
          offer_name: 'Plain Shop',
          currency: 'THB',
          max_cap: 0,
        }),
    );

    recordStep(
      '29-cap-currency-same-class-no-switch',
      { fn: 'planCapCurrencyWrite', gate: 'B17' },
      async () => {
        const before = (await offers
          .findById(CAPPED)
          .lean()) as unknown as Record<string, unknown>;
        const plan = planCapCurrencyWrite('on', before, { currency: 'SGD' });
        const held: HeldCapCurrency[] = [];
        await settleCapCurrency(catalogue, plan, before, held);
        return { plan, held, after: await readOffer(CAPPED) };
      },
      () =>
        seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'VND',
          max_cap: 250,
        }),
    );

    recordStep(
      '30-cap-mismatch-involve-null-source',
      { fn: 'capCurrencyMismatchFor', branch: 'involve-null' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(catalogue, 'involve', {
          offer_id: 5200,
          currency: 'USD',
        }),
      }),
      async () => {
        await seedOffer({
          _id: oid(MISMATCH_ROW),
          offer_id: 5200,
          merchant_id: 52001,
          offer_name: 'Legacy No Source',
          currency: 'THB',
          max_cap: 400,
          cap_currency: 'THB',
        });
        await offers.collection.updateOne(
          { _id: oid(MISMATCH_ROW) },
          { $unset: { source: '' } },
        );
      },
    );

    recordStep(
      '31-cap-mismatch-optimise-program',
      { fn: 'capCurrencyMismatchFor', branch: 'mismatch' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(catalogue, 'optimise', {
          offer_id: 5201,
          currency: 'USD',
        }),
        otherSourceSameOffer: await capCurrencyMismatchFor(
          catalogue,
          'optimise',
          {
            offer_id: 5201,
            currency: 'THB',
          },
        ),
      }),
      async () => {
        await seedOffer({
          _id: oid(MISMATCH_INVOLVE_OTHER),
          source: 'involve',
          offer_id: 5201,
          merchant_id: 52012,
          offer_name: 'Involve Same Offer USD',
          currency: 'USD',
          max_cap: 300,
          cap_currency: 'USD',
        });
        await seedOffer({
          _id: oid(MISMATCH_OPT),
          source: 'optimise',
          offer_id: 5201,
          merchant_id: 52011,
          offer_name: 'Optimise Cap THB',
          currency: 'USD',
          max_cap: 300,
          cap_currency: 'THB',
        });
      },
    );

    recordStep(
      '32-cap-mismatch-manual-purchase-skips',
      { fn: 'capCurrencyMismatchFor', branch: 'manual' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(catalogue, 'involve', {
          offer_id: 5202,
          currency: 'USD',
          catalog_offer_source: 'manual',
        }),
      }),
      () =>
        seedOffer({
          _id: oid(MISMATCH_MANUAL),
          source: 'involve',
          offer_id: 5202,
          merchant_id: 52021,
          offer_name: 'Manual Gate Decoy',
          currency: 'THB',
          max_cap: 300,
          cap_currency: 'THB',
        }),
    );

    recordStep(
      '35-dry-run-no-cap-would-hold-false',
      { fn: 'planCapCurrencyWrite', gate: 'B14' },
      async () => {
        const before = (await offers
          .findById(PLAIN)
          .lean()) as unknown as Record<string, unknown>;
        const plan = planCapCurrencyWrite('dry-run', before, {
          currency: 'SGD',
        });
        return { plan, hasCap: before.max_cap ?? before.upsize_max_cap };
      },
      () =>
        seedOffer({
          _id: oid(PLAIN),
          source: 'optimise',
          offer_id: 5101,
          merchant_id: 51010,
          offer_name: 'Plain Shop',
          currency: 'THB',
          max_cap: 0,
        }),
    );

    recordStep(
      '36-settle-from-equals-to-no-held-write',
      { fn: 'settleCapCurrency', gate: 'B23' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(CAPPED)
          .lean()) as unknown as Record<string, unknown>;
        const plan = planCapCurrencyWrite('on', before, { currency: 'SGD' });
        const patch = await settleCapCurrency(catalogue, plan, before, held);
        return { patch, held, after: await readOffer(CAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'SGD',
          cap_currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '37-record-feed-refused-feed-incomplete',
      { fn: 'recordFeedVerdict', why: 'feed_incomplete' },
      async () => {
        await recordFeedVerdict(
          catalogue,
          'optimise',
          FEED_INCOMPLETE,
          new Date(),
        );
        return baselines.findById('optimise').lean();
      },
      async () => {
        await baselines.deleteMany({});
        await baselines.create({
          _id: 'optimise',
          last_good_count: 4,
          last_good_at: OLD_AT,
        });
      },
    );

    recordStep(
      '38-record-feed-verdict-upsert-insert',
      { fn: 'recordFeedVerdict', upsert: 'insert' },
      async () => {
        await recordFeedVerdict(
          catalogue,
          'involve',
          { hide: true, feedCount: 9, baselineCount: null },
          new Date(),
        );
        return baselines.findById('involve').lean();
      },
    );

    recordStep(
      '33-report-held-accesstrade-partner-name',
      { fn: 'reportHeldCapCurrencies', gate: 'B37' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(CAPPED)
          .lean()) as unknown as Record<string, unknown>;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await reportHeldCapCurrencies(
          {
            append: async (entry: unknown) => {
              activityCalls.push(entry);
            },
          },
          {
            dispatch: async (input: unknown) => {
              alertCalls.push(input);
              return { status: 'sent' };
            },
          } as never,
          {
            source: 'accesstrade',
            actor: ACTOR,
            held,
            now: new Date(),
            catalogue,
          },
        );
        const alert = alertCalls[0] as
          { vars?: { partner?: string } } | undefined;
        return {
          partnerInAlert: alert?.vars?.partner === 'AccessTrade',
          activityCalls: activityCalls.length,
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'accesstrade',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '34-report-held-activity-fails-releases-claim',
      { fn: 'reportHeldCapCurrencies', gate: 'heldMarks.release' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(CAPPED)
          .lean()) as unknown as Record<string, unknown>;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        try {
          await reportHeldCapCurrencies(
            {
              append: async () => {
                throw new Error('activity down');
              },
            },
            {
              dispatch: async (input: unknown) => {
                alertCalls.push(input);
                return { status: 'sent' };
              },
            } as never,
            {
              source: 'optimise',
              actor: ACTOR,
              held,
              now: new Date(),
              catalogue,
            },
          );
          return { ok: true };
        } catch (error) {
          return {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
          };
        }
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    function capHistory(from: Date): {
      from: Date;
      reader: BrandTermsVersionReader;
    } {
      return {
        from,
        reader: {
          findOne(filter, projection, options) {
            return {
              lean: () =>
                terms
                  .findOne(filter, projection)
                  .sort(options.sort)
                  .lean()
                  .exec(),
            };
          },
        },
      };
    }

    async function seedTerms(
      rows: Array<{
        effective_from: Date;
        offer_id: number;
        max_cap: number | null;
        cap_currency: 'THB' | 'USD';
      }>,
    ) {
      await terms.deleteMany({});
      await terms.insertMany(
        rows.map((row) => ({
          scope: 'offer' as const,
          effective_from: row.effective_from,
          before: {
            max_cap: row.max_cap,
            member_rate: 3,
            cap_currency: row.cap_currency,
          },
          after: { max_cap: 15, member_rate: 3, cap_currency: 'USD' as const },
          offer_source: 'optimise',
          offer_id: row.offer_id,
        })),
      );
    }

    function liveUsdProgram(id: string, offerId: number) {
      return seedOffer({
        _id: oid(id),
        source: 'optimise',
        offer_id: offerId,
        merchant_id: offerId * 10,
        offer_name: 'History Live USD',
        currency: 'USD',
        max_cap: 15,
      });
    }

    async function reportHeld(held: HeldCapCurrency[], status: string) {
      await reportHeldCapCurrencies(
        {
          append: async (entry: unknown) => {
            activityCalls.push(entry);
          },
        },
        {
          dispatch: async (input: unknown) => {
            alertCalls.push(input);
            return { status };
          },
        } as never,
        {
          source: 'optimise',
          actor: ACTOR,
          held,
          now: new Date(),
          catalogue,
        },
      );
    }

    function heldFlags(row: unknown) {
      const record = (
        row as { partner_currency_held?: Record<string, unknown> } | null
      )?.partner_currency_held;
      return {
        entry_at: record?.entry_at ?? null,
        reported_at: record?.reported_at ?? null,
      };
    }

    recordStep(
      '39-cap-mismatch-history-cap-in-force',
      { fn: 'capCurrencyMismatchFor', gate: 'offerCapInForce' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(
          catalogue,
          'optimise',
          {
            offer_id: 5301,
            currency: 'USD',
            datetime_conversion: BOUGHT_IN_HISTORY,
          },
          capHistory(HISTORY_FROM),
        ),
      }),
      async () => {
        await liveUsdProgram(HISTORY_LIVE, 5301);
        // The purchase-time cap (THB 500) was replaced after the purchase.
        // A decoy for another offer sorts first if the offer filter is
        // dropped, a version from before the purchase must not win, and a
        // later replacing version inserted first must lose to the earliest one.
        await seedTerms([
          {
            effective_from: new Date('2026-11-04T04:00:00.000Z'),
            offer_id: 9999,
            max_cap: 1,
            cap_currency: 'USD',
          },
          {
            effective_from: new Date('2026-10-01T00:00:00.000Z'),
            offer_id: 5301,
            max_cap: 9,
            cap_currency: 'USD',
          },
          {
            effective_from: new Date('2026-11-06T00:00:00.000Z'),
            offer_id: 5301,
            max_cap: 10,
            cap_currency: 'USD',
          },
          {
            effective_from: new Date('2026-11-05T00:00:00.000Z'),
            offer_id: 5301,
            max_cap: 500,
            cap_currency: 'THB',
          },
        ]);
      },
    );

    recordStep(
      '40-cap-mismatch-purchase-before-history',
      { fn: 'capCurrencyMismatchFor', gate: 'purchase-before-history' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(
          catalogue,
          'optimise',
          {
            offer_id: 5302,
            currency: 'USD',
            datetime_conversion: BOUGHT_BEFORE_HISTORY,
          },
          capHistory(HISTORY_FROM),
        ),
      }),
      async () => {
        await liveUsdProgram(HISTORY_EARLY, 5302);
        await seedOffer({
          _id: oid(MISMATCH_DECOY),
          source: 'optimise',
          offer_id: 5299,
          merchant_id: 52990,
          offer_name: 'Mismatch Decoy THB',
          currency: 'THB',
          max_cap: 500,
        });
        // This version took effect after the purchase, so a read would use
        // it. The purchase is before BRAND_TERMS_HISTORY_FROM, so the live
        // caps stay in force and the history collection is not read.
        await seedTerms([
          {
            effective_from: new Date('2026-11-05T00:00:00.000Z'),
            offer_id: 5302,
            max_cap: 500,
            cap_currency: 'THB',
          },
        ]);
      },
    );

    recordStep(
      '41-report-held-entry-already-saved',
      { fn: 'reportHeldCapCurrencies', gate: 'entryDone' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(ENTRY_DONE_ROW)
          .lean()) as unknown as Record<string, unknown>;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await reportHeld(held, 'sent');
        return {
          records: held.map((entry) => entry.record ?? null),
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          marks: heldFlags(await readOffer(ENTRY_DONE_ROW)),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(ENTRY_DONE_ROW),
          source: 'optimise',
          offer_id: 5303,
          merchant_id: 53030,
          offer_name: 'Entry Already Saved',
          currency: 'THB',
          upsize_max_cap: 250,
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
            entry_at: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '42-report-held-email-already-sent',
      { fn: 'reportHeldCapCurrencies', gate: 'emailDone' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(EMAIL_DONE_ROW)
          .lean()) as unknown as Record<string, unknown>;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await reportHeld(held, 'sent');
        return {
          records: held.map((entry) => entry.record ?? null),
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          marks: heldFlags(await readOffer(EMAIL_DONE_ROW)),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(EMAIL_DONE_ROW),
          source: 'optimise',
          offer_id: 5304,
          merchant_id: 53040,
          offer_name: 'Email Already Sent',
          currency: 'THB',
          upsize_max_cap: 250,
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
            reported_at: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '43-report-held-alert-failed-releases-email',
      { fn: 'reportHeldCapCurrencies', gate: 'alert-status' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(ALERT_FAIL_ROW)
          .lean()) as unknown as Record<string, unknown>;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await reportHeld(held, 'failed');
        return {
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          marks: heldFlags(await readOffer(ALERT_FAIL_ROW)),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(ALERT_FAIL_ROW),
          source: 'optimise',
          offer_id: 5305,
          merchant_id: 53050,
          offer_name: 'Alert Failed',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '44-settle-capped-with-session',
      { fn: 'settleCapCurrency', session: true, capped: true },
      async () => {
        if (!transactions) return { skipped: 'no replica set' };
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(CAPPED)
          .lean()) as unknown as Record<string, unknown>;
        const session = await connection.startSession();
        let patch: unknown;
        try {
          session.startTransaction();
          patch = await settleCapCurrency(
            catalogue,
            planCapCurrencyWrite('on', before, { currency: 'SGD' }),
            before,
            held,
            session as ClientSession,
          );
          await session.commitTransaction();
        } catch (error) {
          if (session.inTransaction()) await session.abortTransaction();
          throw error;
        } finally {
          await session.endSession();
        }
        return { patch, held, after: await readOffer(CAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Session Row',
          currency: 'THB',
          cap_currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '55-settle-dry-run-with-session',
      { fn: 'settleCapCurrency', session: true, mode: 'dry-run' },
      async () => {
        if (!transactions) return { skipped: 'no replica set' };
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(DRYRUN)
          .lean()) as unknown as Record<string, unknown>;
        const plan = planCapCurrencyWrite('dry-run', before, {
          currency: 'SGD',
        });
        const session = await connection.startSession();
        let patch: unknown;
        try {
          session.startTransaction();
          patch = await settleCapCurrency(
            catalogue,
            plan,
            before,
            held,
            session as ClientSession,
          );
          await session.commitTransaction();
        } catch (error) {
          if (session.inTransaction()) await session.abortTransaction();
          throw error;
        } finally {
          await session.endSession();
        }
        return { patch, held, after: await readOffer(DRYRUN) };
      },
      async () => {
        await seedRecordCapDecoy();
        await seedOffer({
          _id: oid(DRYRUN),
          source: 'optimise',
          offer_id: 5103,
          merchant_id: 51030,
          offer_name: 'Dry Run Session Row',
          currency: 'THB',
          max_cap: 500,
        });
      },
    );

    recordStep(
      '45-settle-clear-held-with-session',
      { fn: 'settleCapCurrency', session: true, clearHeld: true },
      async () => {
        if (!transactions) return { skipped: 'no replica set' };
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(HELD_ROW)
          .lean()) as unknown as Record<string, unknown>;
        const session = await connection.startSession();
        let patch: unknown;
        try {
          await session.withTransaction(async () => {
            patch = await settleCapCurrency(
              catalogue,
              heldPlan(true),
              before,
              held,
              session as ClientSession,
            );
          });
        } finally {
          await session.endSession();
        }
        return { patch, held, after: await readOffer(HELD_ROW) };
      },
      async () => {
        await seedClearHeldDecoy();
        await seedOffer({
          _id: oid(HELD_ROW),
          source: 'optimise',
          offer_id: 5104,
          merchant_id: 51040,
          offer_name: 'Held Session Row',
          currency: 'THB',
          upsize_max_cap: 250,
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '46-read-baseline-zero-count-ignored',
      { fn: 'readFeedBaseline', gate: 'A07', lastGoodCount: 0 },
      () => readFeedBaseline(catalogue, 'involve'),
      async () => {
        await baselines.create({
          _id: 'involve',
          last_good_count: 0,
          last_good_at: OLD_AT,
        });
      },
    );

    recordStep(
      '47-read-baseline-non-integer-ignored',
      { fn: 'readFeedBaseline', gate: 'A08', lastGoodCount: 12.5 },
      () => readFeedBaseline(catalogue, 'optimise'),
      async () => {
        await baselines.create({
          _id: 'optimise',
          last_good_count: 12.5,
          last_good_at: OLD_AT,
        });
      },
    );

    recordStep(
      '48-audit-catalogue-visibility-hidden-and-returned',
      { fn: 'auditCatalogueVisibility', gate: 'A40' },
      async () => {
        const writer = {
          append: async (entry: unknown) => {
            activityCalls.push(entry);
          },
        };
        await auditCatalogueVisibility(writer, {
          kind: 'hidden',
          reason: 'partner_dropped',
          actor: ACTOR,
          rows: [
            {
              _id: oid(OPT_LIVE),
              offer_id: 2002,
              source: 'optimise',
              brand_id: BRAND_LIVE,
              name: 'Live Shop',
              live: true,
            },
            {
              _id: oid(OPT_DRAFT),
              offer_id: 2003,
              source: 'optimise',
              brand_id: null,
              name: 'Draft Shop',
              live: false,
            },
          ],
          now: new Date(),
        });
        await auditCatalogueVisibility(writer, {
          kind: 'returned',
          reason: 'mint_failures',
          actor: INVOLVE_ACTOR,
          rows: [
            {
              _id: oid(INVOLVE),
              offer_id: 9002,
              source: 'involve',
              name: 'Involve Missing',
              live: true,
              unreviewed: true,
            },
          ],
          now: new Date(),
        });
        await auditCatalogueVisibility(
          {
            append: async () => {
              throw new Error('audit down');
            },
          },
          {
            kind: 'hidden',
            reason: 'link_paused',
            actor: INVOLVE_ACTOR,
            rows: [
              {
                _id: oid(INVOLVE_TWIN),
                offer_id: 2002,
                source: 'involve',
                name: 'Involve Twin',
                live: true,
              },
            ],
            now: new Date(),
          },
        );
        return { activityCalls: activityCalls.length };
      },
    );

    recordStep(
      '49-audit-partner-sync-commercial-change',
      { fn: 'auditPartnerSyncCommercialChange' },
      async () => {
        const before = {
          _id: oid(OPT_LIVE),
          source: 'optimise',
          offer_id: 2002,
          offer_name: 'Live Shop',
          brand_id: BRAND_LIVE,
          currency: 'THB',
          max_cap: 500,
        };
        const writer = {
          append: async (entry: unknown) => {
            activityCalls.push(entry);
          },
        };
        await auditPartnerSyncCommercialChange(writer, {
          actor: ACTOR,
          before,
          afterPatch: { max_cap: 900 },
          now: new Date(),
        });
        await auditPartnerSyncCommercialChange(writer, {
          actor: ACTOR,
          before,
          afterPatch: { max_cap: 500 },
          now: new Date(),
        });
        await auditPartnerSyncCommercialChange(
          {
            append: async () => {
              throw new Error('commercial audit down');
            },
          },
          {
            actor: ACTOR,
            before,
            afterPatch: { max_cap: 750 },
            now: new Date(),
          },
        );
        return { activityCalls: activityCalls.length };
      },
    );

    recordStep(
      '50-dry-run-upsize-cap-only-would-hold',
      { fn: 'reportHeldCapCurrencies', mode: 'dry-run', gates: ['B15', 'B36'] },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(DRYRUN)
          .lean()) as unknown as Record<string, unknown>;
        const plan = planCapCurrencyWrite('dry-run', before, {
          currency: 'SGD',
        });
        await offers.updateOne({ _id: before._id }, { $set: plan.$set });
        await settleCapCurrency(catalogue, plan, before, held);
        await reportHeld(held, 'sent');
        return {
          plan,
          held,
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          after: await readOffer(DRYRUN),
        };
      },
      async () => {
        await seedRecordCapDecoy();
        await seedOffer({
          _id: oid(DRYRUN),
          source: 'optimise',
          offer_id: 5103,
          merchant_id: 51030,
          offer_name: 'Dry Run Upsize',
          currency: 'THB',
          max_cap: 0,
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '51-settle-duplicate-program-in-one-run',
      { fn: 'settleCapCurrency', gate: 'B24' },
      async () => {
        const held: HeldCapCurrency[] = [];
        for (let pass = 0; pass < 2; pass += 1) {
          const before = (await offers
            .findById(CAPPED)
            .lean()) as unknown as Record<string, unknown>;
          await settleCapCurrency(
            catalogue,
            planCapCurrencyWrite('on', before, { currency: 'SGD' }),
            before,
            held,
          );
        }
        return {
          heldCount: held.length,
          held,
          after: await readOffer(CAPPED),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '52-report-held-claim-lost-to-concurrent-run',
      { fn: 'reportHeldCapCurrencies', gate: 'B32' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(CAPPED)
          .lean()) as unknown as Record<string, unknown>;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await offers.updateOne(
          { _id: oid(CAPPED) },
          {
            $set: {
              'partner_currency_held.entry_at': OLD_AT,
              'partner_currency_held.reported_at': OLD_AT,
            },
          },
        );
        await reportHeld(held, 'sent');
        return {
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          marks: heldFlags(await readOffer(CAPPED)),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Shop',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '53-record-feed-verdict-no-model-skips',
      { fn: 'recordFeedVerdict', model: 'absent' },
      async () => {
        await recordFeedVerdict(undefined, 'involve', GOOD_VERDICT, new Date());
        return { ok: true };
      },
    );

    recordStep(
      '54-hide-missing-empty-with-session',
      { fn: 'hideProgrammesMissingFromFeed', empty: true, session: true },
      async () => {
        if (!transactions) return { skipped: 'no replica set' };
        const patch = unavailableAffiliateSyncPatch(new Date());
        const session = await connection.startSession();
        try {
          let hidden: unknown = [];
          await session.withTransaction(async () => {
            hidden = await hideProgrammesMissingFromFeed({
              catalogue,
              filter: { source: 'optimise', offer_id: { $nin: [3001] } },
              patch,
              actor: ACTOR,
              now: new Date(),
              session,
            });
          });
          return {
            hidden: Array.isArray(hidden)
              ? pinnedHiddenRows(hidden as CatalogueVisibilityRow[])
              : hidden,
            row: await readOffer(OPT_INFEED),
          };
        } finally {
          await session.endSession();
        }
      },
      () =>
        seedOffer({
          _id: oid(OPT_INFEED),
          source: 'optimise',
          offer_id: 3001,
          merchant_id: 30010,
          offer_name: 'In Feed',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        }),
    );

    recordStep(
      '56-hide-missing-session-reads-uncommitted-flip',
      { fn: 'hideProgrammesMissingFromFeed', gate: 'A21', session: true },
      async () => {
        if (!transactions) return { skipped: 'no replica set' };
        const patch = unavailableAffiliateSyncPatch(new Date());
        const session = await connection.startSession();
        let hidden: unknown = [];
        try {
          session.startTransaction();
          await offers.updateOne(
            { _id: oid(INVOLVE_FLIP) },
            { $set: { partner_availability: 'available' } },
            { session },
          );
          hidden = await hideProgrammesMissingFromFeed({
            catalogue,
            filter: { source: 'involve', offer_id: { $nin: [9001] } },
            patch,
            actor: INVOLVE_ACTOR,
            now: new Date(),
            session,
          });
          await session.commitTransaction();
        } catch (error) {
          if (session.inTransaction()) await session.abortTransaction();
          throw error;
        } finally {
          await session.endSession();
        }
        return {
          hidden: Array.isArray(hidden)
            ? pinnedHiddenRows(hidden as CatalogueVisibilityRow[])
            : hidden,
          row: await readOffer(INVOLVE_FLIP),
        };
      },
      () =>
        seedOffer({
          _id: oid(INVOLVE_FLIP),
          source: 'involve',
          offer_id: 9010,
          merchant_id: 90100,
          offer_name: 'Involve Flipped In Session',
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          cashback_allowed: true,
          partner_hidden_reason: 'link_paused',
          partner_hidden_at: OLD_AT,
        }),
    );

    recordStep(
      '57-hide-missing-abort-rolls-back-live',
      { fn: 'hideProgrammesMissingFromFeed', abort: 'write-1' },
      async () => {
        if (!transactions) return { skipped: 'no replica set' };
        const patch = unavailableAffiliateSyncPatch(new Date());
        const session = await connection.startSession();
        try {
          session.startTransaction();
          await hideProgrammesMissingFromFeed({
            catalogue,
            filter: { source: 'involve', offer_id: { $nin: [9001] } },
            patch,
            actor: INVOLVE_ACTOR,
            now: new Date(),
            session,
          });
          await session.abortTransaction();
        } finally {
          await session.endSession();
        }
        return { row: await readOffer(INVOLVE) };
      },
      () =>
        seedOffer({
          _id: oid(INVOLVE),
          source: 'involve',
          offer_id: 9002,
          merchant_id: 90020,
          offer_name: 'Involve Live Abort',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        }),
    );

    recordStep(
      '58-hide-missing-abort-rolls-back-draft',
      { fn: 'hideProgrammesMissingFromFeed', abort: 'write-2' },
      async () => {
        if (!transactions) return { skipped: 'no replica set' };
        const patch = unavailableAffiliateSyncPatch(new Date());
        const session = await connection.startSession();
        try {
          session.startTransaction();
          await hideProgrammesMissingFromFeed({
            catalogue,
            filter: { source: 'involve', offer_id: { $nin: [9001] } },
            patch,
            actor: INVOLVE_ACTOR,
            now: new Date(),
            session,
          });
          await session.abortTransaction();
        } finally {
          await session.endSession();
        }
        return { row: await readOffer(INVOLVE_DRAFT_ABORT) };
      },
      () =>
        seedOffer({
          _id: oid(INVOLVE_DRAFT_ABORT),
          source: 'involve',
          offer_id: 9011,
          merchant_id: 90110,
          offer_name: 'Involve Draft Abort',
          status: 'pending_review',
          disabled: true,
          partner_availability: 'available',
        }),
    );

    recordStep(
      '59-hide-missing-abort-rolls-back-already-hidden',
      { fn: 'hideProgrammesMissingFromFeed', abort: 'write-3' },
      async () => {
        if (!transactions) return { skipped: 'no replica set' };
        const patch = unavailableAffiliateSyncPatch(new Date());
        const session = await connection.startSession();
        try {
          session.startTransaction();
          await hideProgrammesMissingFromFeed({
            catalogue,
            filter: { source: 'involve', offer_id: { $nin: [9001] } },
            patch,
            actor: INVOLVE_ACTOR,
            now: new Date(),
            session,
          });
          await session.abortTransaction();
        } finally {
          await session.endSession();
        }
        return { row: await readOffer(INVOLVE_UNAVAIL_ABORT) };
      },
      () =>
        seedOffer({
          _id: oid(INVOLVE_UNAVAIL_ABORT),
          source: 'involve',
          offer_id: 9012,
          merchant_id: 90120,
          offer_name: 'Involve Unavailable Abort',
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          partner_hidden_reason: 'link_paused',
          partner_hidden_at: OLD_AT,
        }),
    );

    recordStep(
      '60-settle-uncapped-abort-rolls-back',
      { fn: 'settleCapCurrency', abort: 'cas' },
      async () => {
        if (!transactions) return { skipped: 'no replica set' };
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(UNCAPPED)
          .lean()) as unknown as Record<string, unknown>;
        const plan = planCapCurrencyWrite('on', before, { currency: 'VND' });
        const session = await connection.startSession();
        try {
          session.startTransaction();
          await settleCapCurrency(
            catalogue,
            plan,
            before,
            held,
            session as ClientSession,
          );
          await session.abortTransaction();
        } finally {
          await session.endSession();
        }
        return { after: await readOffer(UNCAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedOffer({
          _id: oid(UNCAPPED),
          source: 'accesstrade',
          offer_id: 5108,
          merchant_id: 51080,
          offer_name: 'Session Abort Uncapped',
          currency: 'THB',
          max_cap: 0,
        });
      },
    );

    recordStep(
      '61-settle-dry-run-abort-rolls-back',
      { fn: 'settleCapCurrency', abort: 'recordCapCurrency' },
      async () => {
        if (!transactions) return { skipped: 'no replica set' };
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(DRYRUN)
          .lean()) as unknown as Record<string, unknown>;
        const plan = planCapCurrencyWrite('dry-run', before, {
          currency: 'SGD',
        });
        const session = await connection.startSession();
        try {
          session.startTransaction();
          await settleCapCurrency(
            catalogue,
            plan,
            before,
            held,
            session as ClientSession,
          );
          await session.abortTransaction();
        } finally {
          await session.endSession();
        }
        return { after: await readOffer(DRYRUN) };
      },
      async () => {
        await seedRecordCapDecoy();
        await seedOffer({
          _id: oid(DRYRUN),
          source: 'optimise',
          offer_id: 5103,
          merchant_id: 51030,
          offer_name: 'Session Abort Dry Run',
          currency: 'THB',
          max_cap: 500,
        });
      },
    );

    recordStep(
      '62-settle-held-record-abort-rolls-back',
      { fn: 'settleCapCurrency', abort: 'held-record' },
      async () => {
        if (!transactions) return { skipped: 'no replica set' };
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(CAPPED)
          .lean()) as unknown as Record<string, unknown>;
        const plan = planCapCurrencyWrite('on', before, { currency: 'SGD' });
        const session = await connection.startSession();
        try {
          session.startTransaction();
          await settleCapCurrency(
            catalogue,
            plan,
            before,
            held,
            session as ClientSession,
          );
          await session.abortTransaction();
        } finally {
          await session.endSession();
        }
        return { after: await readOffer(CAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Session Abort Held Record',
          currency: 'THB',
          cap_currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '63-settle-clear-held-abort-rolls-back',
      { fn: 'settleCapCurrency', abort: 'clearHeld' },
      async () => {
        if (!transactions) return { skipped: 'no replica set' };
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(HELD_ROW)
          .lean()) as unknown as Record<string, unknown>;
        const session = await connection.startSession();
        try {
          session.startTransaction();
          await settleCapCurrency(
            catalogue,
            heldPlan(true),
            before,
            held,
            session as ClientSession,
          );
          await session.abortTransaction();
        } finally {
          await session.endSession();
        }
        return { after: await readOffer(HELD_ROW) };
      },
      async () => {
        await seedClearHeldDecoy();
        await seedOffer({
          _id: oid(HELD_ROW),
          source: 'optimise',
          offer_id: 5104,
          merchant_id: 51040,
          offer_name: 'Session Abort Clear Held',
          currency: 'THB',
          upsize_max_cap: 250,
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '64-report-held-entry-done-skips-even-if-mark-cleared',
      { fn: 'reportHeldCapCurrencies', gate: 'B33' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(ENTRY_DONE_ROW)
          .lean()) as unknown as Record<string, unknown>;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await offers.updateOne(
          { _id: oid(ENTRY_DONE_ROW) },
          { $unset: { 'partner_currency_held.entry_at': 1 } },
        );
        await reportHeld(held, 'sent');
        return {
          records: held.map((entry) => entry.record ?? null),
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          marks: heldFlags(await readOffer(ENTRY_DONE_ROW)),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(ENTRY_DONE_ROW),
          source: 'optimise',
          offer_id: 5303,
          merchant_id: 53030,
          offer_name: 'Entry Already Saved Cleared',
          currency: 'THB',
          upsize_max_cap: 250,
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
            entry_at: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '65-cap-mismatch-upsize-cap-only',
      { fn: 'capCurrencyMismatchFor', gate: 'X18' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(catalogue, 'optimise', {
          offer_id: 5203,
          currency: 'USD',
        }),
      }),
      () =>
        seedOffer({
          _id: oid(MISMATCH_UPSIZE),
          source: 'optimise',
          offer_id: 5203,
          merchant_id: 52030,
          offer_name: 'Mismatch Upsize Only',
          currency: 'THB',
          max_cap: 0,
          upsize_max_cap: 250,
        }),
    );

    recordStep(
      '66-cap-mismatch-shop-detail-manual-skips',
      { fn: 'capCurrencyMismatchFor', gate: 'X19b' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(catalogue, 'involve', {
          offer_id: 5202,
          currency: 'USD',
          attribution_source: 'shop_detail_manual',
        }),
      }),
      () =>
        seedOffer({
          _id: oid(MISMATCH_MANUAL),
          source: 'involve',
          offer_id: 5202,
          merchant_id: 52021,
          offer_name: 'Manual Gate Decoy',
          currency: 'THB',
          max_cap: 300,
          cap_currency: 'THB',
        }),
    );

    recordStep(
      '67-cap-mismatch-non-positive-offer-id-skips',
      { fn: 'capCurrencyMismatchFor', gate: 'X20' },
      async () => ({
        mismatch: await capCurrencyMismatchFor(catalogue, 'involve', {
          offer_id: 0,
          currency: 'USD',
        }),
      }),
      () =>
        seedOffer({
          _id: oid(MISMATCH_BAD_ID),
          source: 'involve',
          offer_id: 0,
          merchant_id: 52000,
          offer_name: 'Zero Offer Id',
          currency: 'THB',
          max_cap: 300,
          cap_currency: 'THB',
        }),
    );

    recordStep(
      '68-report-held-email-done-skips-even-if-mark-cleared',
      { fn: 'reportHeldCapCurrencies', gate: 'X29' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(EMAIL_DONE_ROW)
          .lean()) as unknown as Record<string, unknown>;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await offers.updateOne(
          { _id: oid(EMAIL_DONE_ROW) },
          { $unset: { 'partner_currency_held.reported_at': 1 } },
        );
        await reportHeld(held, 'sent');
        return {
          records: held.map((entry) => entry.record ?? null),
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          marks: heldFlags(await readOffer(EMAIL_DONE_ROW)),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedHeldMarkDecoy();
        await seedOffer({
          _id: oid(EMAIL_DONE_ROW),
          source: 'optimise',
          offer_id: 5304,
          merchant_id: 53040,
          offer_name: 'Email Already Sent Cleared',
          currency: 'THB',
          upsize_max_cap: 250,
          partner_currency_held: {
            currency: 'SGD',
            kept: 'THB',
            since: OLD_AT,
            reported_at: OLD_AT,
          },
        });
      },
    );

    recordStep(
      '69-settle-held-write-skips-when-stored-currency-changed',
      { fn: 'settleCapCurrency', gate: 'B11' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(CAPPED)
          .lean()) as unknown as Record<string, unknown>;
        const plan = planCapCurrencyWrite('on', before, { currency: 'SGD' });
        await offers.updateOne(
          { _id: oid(CAPPED) },
          { $set: { currency: 'USD' } },
        );
        await settleCapCurrency(catalogue, plan, before, held);
        return { held, after: await readOffer(CAPPED) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Currency Changed',
          currency: 'THB',
          cap_currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    recordStep(
      '70-upsert-with-cap-plan-deleted-after-read',
      { fn: 'withCapCurrencyPlan', gate: 'B21' },
      async () => {
        const before = (await offers
          .findById(UPSERT_CAP)
          .lean()) as unknown as Record<string, unknown>;
        const update = {
          $set: { currency: 'SGD', commissions: [{ Commission: '7%' }] },
          $setOnInsert: { merchant_id: 51060, offer_name: 'Upsert Reborn' },
        };
        const plan = planCapCurrencyWrite('on', before, update.$set);
        await offers.deleteOne({ _id: oid(UPSERT_CAP) });
        const planned = withCapCurrencyPlan(update, plan);
        await offers.updateOne(
          { source: 'optimise', offer_id: 5106 },
          {
            ...planned,
            $setOnInsert: {
              ...planned.$setOnInsert,
              _id: oid(UPSERT_CAP),
              offer_id: 5106,
            },
          },
          { upsert: true },
        );
        return { after: await readOffer(UPSERT_CAP) };
      },
      () =>
        seedOffer({
          _id: oid(UPSERT_CAP),
          source: 'optimise',
          offer_id: 5106,
          merchant_id: 51060,
          offer_name: 'Upsert Reborn',
          currency: 'THB',
          max_cap: 500,
        }),
    );

    recordStep(
      '71-report-held-claim-skips-when-held-currency-changed',
      { fn: 'reportHeldCapCurrencies', gate: 'D07' },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(CAPPED)
          .lean()) as unknown as Record<string, unknown>;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        await offers.updateOne(
          { _id: oid(CAPPED) },
          { $set: { 'partner_currency_held.currency': 'MYR' } },
        );
        await reportHeld(held, 'sent');
        return {
          activityCalls: activityCalls.length,
          alertCalls: alertCalls.length,
          marks: heldFlags(await readOffer(CAPPED)),
        };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        await seedHeldWriteDecoy();
        await seedOffer({
          _id: oid(CAPPED),
          source: 'optimise',
          offer_id: 5102,
          merchant_id: 51020,
          offer_name: 'Capped Held Currency Changed',
          currency: 'THB',
          upsize_max_cap: 250,
        });
      },
    );

    // Steps 72 to 75 (review N1 at 9957544): the missing-field class. Every
    // target row is stored with `seedRawOffer`, so the field it leaves out is
    // absent in MongoDB, as on a program from before the field existed.

    recordStep(
      '72-hide-missing-rows-without-liveness-fields',
      {
        fn: 'hideProgrammesMissingFromFeed',
        missing: [
          'partner_availability',
          'disabled',
          'status',
          'cashback_allowed',
        ],
      },
      async () => {
        const patch = unavailableAffiliateSyncPatch(new Date());
        const hidden = await hideProgrammesMissingFromFeed({
          catalogue,
          filter: { source: 'optimise', offer_id: { $nin: [3001] } },
          patch,
          actor: ACTOR,
          now: new Date(),
        });
        return {
          hidden: pinnedHiddenRows(hidden),
          marks: {
            noAvailability: await hiddenMark(OPT_NO_AVAILABILITY),
            noAvailabilityOff: await hiddenMark(OPT_NO_AVAILABILITY_OFF),
            noDisabled: await hiddenMark(OPT_NO_DISABLED),
            noStatus: await hiddenMark(OPT_NO_STATUS),
            noCashbackAnswer: await hiddenMark(OPT_NO_CASHBACK),
          },
        };
      },
      async () => {
        // Each row lacks one field. Four of them are live on every field they
        // have, so the predicate on the absent field alone decides which
        // write takes them: the find and write 1 (`ACTIVE_OFFER_FILTER`) must
        // each match the absent field, and write 1 then marks the row
        // was-live. The fifth (the second below) is for write 2.
        await seedRawOffer({
          _id: oid(OPT_NO_AVAILABILITY),
          source: 'optimise',
          offer_id: 2101,
          merchant_id: 21010,
          offer_name: 'No Availability Live',
          status: 'approved',
          disabled: false,
          cashback_allowed: true,
        });
        // Write 1 makes a live row unavailable, so write 2 never sees one
        // without `partner_availability`. This row is switched off: write 1
        // leaves it, and write 2 must match its absent field.
        await seedRawOffer({
          _id: oid(OPT_NO_AVAILABILITY_OFF),
          source: 'optimise',
          offer_id: 2102,
          merchant_id: 21020,
          offer_name: 'No Availability Switched Off',
          status: 'approved',
          disabled: true,
          cashback_allowed: true,
        });
        await seedRawOffer({
          _id: oid(OPT_NO_DISABLED),
          source: 'optimise',
          offer_id: 2103,
          merchant_id: 21030,
          offer_name: 'No Disabled Field',
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
        });
        await seedRawOffer({
          _id: oid(OPT_NO_STATUS),
          source: 'optimise',
          offer_id: 2104,
          merchant_id: 21040,
          offer_name: 'No Status Field',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
        });
        await seedRawOffer({
          _id: oid(OPT_NO_CASHBACK),
          source: 'optimise',
          offer_id: 2105,
          merchant_id: 21050,
          offer_name: 'No Cashback Answer',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
        });
      },
    );

    recordStep(
      '73-settle-uncapped-without-cap-fields',
      {
        fn: 'settleCapCurrency',
        capped: false,
        missing: ['max_cap', 'upsize_max_cap'],
      },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(UNCAPPED_NO_CAPS)
          .lean()) as unknown as Record<string, unknown>;
        const patch = await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        return {
          patch,
          held,
          after: await readOffer(UNCAPPED_NO_CAPS),
        };
      },
      async () => {
        // The program with no cap at all: neither `max_cap` nor
        // `upsize_max_cap` is stored, so both `$not: { $gt: 0 }` predicates of
        // the compare-and-set must match an absent field. The decoy has the
        // same shape and is stored first, so a compare-and-set that lost its
        // `_id` writes the decoy.
        await seedRawOffer({
          _id: oid(DECOY_CAS_NO_CAPS),
          source: 'optimise',
          offer_id: 5906,
          merchant_id: 59060,
          offer_name: 'Decoy Uncapped No Cap Fields',
          currency: 'USD',
        });
        await seedRawOffer({
          _id: oid(UNCAPPED_NO_CAPS),
          source: 'optimise',
          offer_id: 5109,
          merchant_id: 51090,
          offer_name: 'Uncapped No Cap Fields',
          currency: 'THB',
        });
      },
    );

    recordStep(
      '74-settle-capped-without-currency-records-held',
      { fn: 'settleCapCurrency', capped: true, missing: ['currency'] },
      async () => {
        const held: HeldCapCurrency[] = [];
        const before = (await offers
          .findById(CAPPED_NO_CURRENCY)
          .lean()) as unknown as Record<string, unknown>;
        await settleCapCurrency(
          catalogue,
          planCapCurrencyWrite('on', before, { currency: 'SGD' }),
          before,
          held,
        );
        return { held, after: await readOffer(CAPPED_NO_CURRENCY) };
      },
      async () => {
        await seedCasDecoy();
        await seedRecordCapDecoy();
        // A capped program with no stored `currency` counts its caps in THB.
        // The partner's SGD is kept out, and the held-record write filters on
        // `currency: null` (`storedCurrencyFilter`), which must match the
        // absent field. The decoy lacks `currency` too and is stored first,
        // so a held-record write that lost its `_id` writes the decoy.
        await seedRawOffer({
          _id: oid(DECOY_HELD_NO_CURRENCY),
          source: 'optimise',
          offer_id: 5907,
          merchant_id: 59070,
          offer_name: 'Decoy Held Write No Currency',
          max_cap: 500,
          cap_currency: 'THB',
        });
        await seedRawOffer({
          _id: oid(CAPPED_NO_CURRENCY),
          source: 'optimise',
          offer_id: 5110,
          merchant_id: 51100,
          offer_name: 'Capped No Currency',
          max_cap: 500,
        });
      },
    );

    recordStep(
      '75-upsert-with-cap-plan-matched-row-without-currency',
      { fn: 'withCapCurrencyPlan', upsert: 'capped', missing: ['currency'] },
      async () => {
        const before = (await offers
          .findById(UPSERT_NO_CURRENCY)
          .lean()) as unknown as Record<string, unknown>;
        const update = {
          $set: { currency: 'SGD', commissions: [{ Commission: '7%' }] },
          $setOnInsert: { merchant_id: 780, offer_name: 'Upsert No Currency' },
        };
        const plan = planCapCurrencyWrite('on', before, update.$set);
        await offers.updateOne(
          { source: 'optimise', offer_id: 5111 },
          withCapCurrencyPlan(update, plan),
          { upsert: true },
        );
        return { plan, after: await readOffer(UPSERT_NO_CURRENCY) };
      },
      // Step 24 with a matched row that stores no `currency`: the guarded
      // currency sits in `$setOnInsert`, which a matched row never takes, so
      // the row must still have no `currency` after the upsert.
      () =>
        seedRawOffer({
          _id: oid(UPSERT_NO_CURRENCY),
          source: 'optimise',
          offer_id: 5111,
          merchant_id: 51110,
          offer_name: 'Upsert No Currency',
          max_cap: 500,
        }),
    );
  },
);

function collected(bucket: unknown[]): EffectSource {
  return {
    begin() {
      bucket.length = 0;
    },
    end() {
      return bucket.splice(0);
    },
  };
}

async function rowsOf(
  model: Model<unknown>,
  sort: Record<string, 1 | -1>,
  fixed: Set<string>,
) {
  const rows = (await model.find().sort(sort).lean().exec()) as Array<
    Record<string, unknown>
  >;
  return rows.map((row) => {
    const id = String(row._id);
    const copy = { ...row };
    if (fixed.has(id)) copy._id = `fixed:${id}`;
    else delete copy._id;
    return copy;
  });
}

function plainCommand(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value as unknown[], plainCommand);
  if (value instanceof Date) return value;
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

function commandLog(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const seen: unknown[] = [];
  const names = new Set(collections);
  type Started = { commandName: string; command: Record<string, unknown> };
  let listener: ((event: Started) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        const inSession = event.command.autocommit === false;
        for (const row of summarizeMongoCommand(
          event.commandName,
          plainCommand(event.command) as Record<string, unknown>,
        )) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push(
              inSession
                ? { ...(row as Record<string, unknown>), inSession: true }
                : row,
            );
          }
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return seen.splice(0);
    },
  };
}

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
