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

import {
  type CapCurrencyPlan,
  type HeldCapCurrency,
  planCapCurrencyWrite,
  reportHeldCapCurrencies,
  settleCapCurrency,
  withCapCurrencyPlan,
} from './cap-currency-guard';
import {
  catalogueSyncActor,
  hideProgrammesMissingFromFeed,
  readFeedBaseline,
  recordFeedVerdict,
  type CatalogueActor,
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
 * #6711/#6723 shape). Run one step alone with
 * `npm run test:mongo -w gogocash-api -- -t '01-read-baseline-no-row'`.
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
const BRAND_LIVE = '65e200000000000000000099';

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

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const WATCHED = ['offers', 'partner_feed_baselines'];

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
    let baselines: Model<PartnerFeedBaseline>;
    let brokenBaselines: Model<PartnerFeedBaseline>;
    let transactions = false;
    let reader: Connection;
    const activityCalls: unknown[] = [];
    const alertCalls: unknown[] = [];
    let updateManySpies: jest.SpyInstance[] = [];
    const OLD_ENV = { ...process.env };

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
        await replay(name, call, () => caught(run), async () => {
          jest.setSystemTime(clockOf(name));
          for (const spy of updateManySpies.splice(0)) spy.mockRestore();
          activityCalls.length = 0;
          alertCalls.length = 0;
          await offers.deleteMany({});
          await baselines.deleteMany({});
          if (prepare) await prepare();
        });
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
      baselines = connection.model(
        PartnerFeedBaseline.name,
        PartnerFeedBaselineSchema,
      );
      await offers.createCollection();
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
      const databaseName = connection.db!.databaseName;
      reader = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
        .asPromise();
    });

    afterAll(async () => {
      for (const spy of updateManySpies.splice(0)) spy.mockRestore();
      process.env = { ...OLD_ENV };
      await reader?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      checkEveryStepReplayed(replay.unreplayed(), RECORDINGS_DIR, jestRunFilter());
    });

    async function seedHideWorld() {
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
      ] as never);
    }

    async function readOffer(id: string) {
      return offers.findById(id).lean();
    }

    async function seedOffer(doc: Record<string, unknown>) {
      await offers.deleteMany({ _id: doc._id });
      await offers.create(doc as never);
    }

    recordStep(
      '01-read-baseline-no-row',
        { fn: 'readFeedBaseline', source: 'involve' },
        () => readFeedBaseline(baselines, 'involve'),
      );

      recordStep(
        '02-read-baseline-involve',
        { fn: 'readFeedBaseline', source: 'involve' },
        () => readFeedBaseline(baselines, 'involve'),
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
          involve: await readFeedBaseline(baselines, 'involve'),
          optimise: await readFeedBaseline(baselines, 'optimise'),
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
        () => readFeedBaseline(brokenBaselines, 'optimise'),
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
            baselines,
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
            baselines,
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
            baselines,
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
              baselines,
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
            offerModel: offers,
            filter: { source: 'optimise', offer_id: { $nin: [3001] } },
            patch,
            actor: ACTOR,
            now: new Date(),
          });
          return {
            hidden: hidden.map((row) => ({
              _id: String(row._id),
              offer_id: row.offer_id,
              live: row.live,
              name: row.name,
            })),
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
          return hideProgrammesMissingFromFeed({
            offerModel: offers,
            filter: {
              source: 'optimise',
              offer_id: { $nin: [3001, 2002, 2003] },
            },
            patch,
            actor: ACTOR,
            now: new Date(),
          });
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
            await session.withTransaction(async () => {
              hidden = await hideProgrammesMissingFromFeed({
                offerModel: offers,
                filter: { source: 'involve', offer_id: { $nin: [9001] } },
                patch,
                actor: INVOLVE_ACTOR,
                now: new Date(),
                session,
              });
            });
            return { hidden, row: await readOffer(INVOLVE) };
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
              offerModel: offers,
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
              offerModel: offers,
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
          const real = offers.updateMany.bind(offers);
          updateManySpies.push(
            jest
              .spyOn(offers, 'updateMany')
              .mockImplementationOnce((...args: unknown[]) =>
                real(...(args as Parameters<typeof real>)),
              )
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
              offerModel: offers,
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
          const real = offers.updateMany.bind(offers);
          updateManySpies.push(
            jest
              .spyOn(offers, 'updateMany')
              .mockImplementationOnce((...args: unknown[]) =>
                real(...(args as Parameters<typeof real>)),
              )
              .mockImplementationOnce((...args: unknown[]) =>
                real(...(args as Parameters<typeof real>)),
              )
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
            offers,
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
            offers,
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
        () =>
          seedOffer({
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
          }),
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
            offers,
            planCapCurrencyWrite('on', before, { currency: 'SGD' }),
            before,
            held,
          );
          return { held, after: await readOffer(CAPPED) };
        },
        () =>
          seedOffer({
            _id: oid(CAPPED),
            source: 'optimise',
            offer_id: 5102,
            merchant_id: 51020,
            offer_name: 'Capped Shop',
            currency: 'THB',
            upsize_max_cap: 250,
          }),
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
          await settleCapCurrency(offers, plan, before, held);
          return { held, after: await readOffer(DRYRUN) };
        },
        () =>
          seedOffer({
            _id: oid(DRYRUN),
            source: 'involve',
            offer_id: 5103,
            merchant_id: 51030,
            offer_name: 'Dry Run Shop',
            currency: 'THB',
            max_cap: 500,
          }),
      );

      recordStep(
        '20-settle-clear-held',
        { fn: 'settleCapCurrency', clearHeld: true },
        async () => {
          const held: HeldCapCurrency[] = [];
          const before = (await offers
            .findById(HELD_ROW)
            .lean()) as unknown as Record<string, unknown>;
          await settleCapCurrency(offers, heldPlan(true), before, held);
          return { held, after: await readOffer(HELD_ROW) };
        },
        () =>
          seedOffer({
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
          }),
      );

      recordStep(
        '21-settle-cap-race-after-read',
        { fn: 'settleCapCurrency', race: 'admin-cap' },
        async () => {
          const before = (await offers
            .findById(RACE_ROW)
            .lean()) as unknown as Record<string, unknown>;
          const plan = planCapCurrencyWrite('on', before, { currency: 'SGD' });
          await offers.updateOne(
            { offer_id: 5105 },
            { $set: { max_cap: 500 } },
          );
          const held: HeldCapCurrency[] = [];
          await settleCapCurrency(offers, plan, before, held);
          return { held, after: await readOffer(RACE_ROW) };
        },
        () =>
          seedOffer({
            _id: oid(RACE_ROW),
            source: 'involve',
            offer_id: 5105,
            merchant_id: 51050,
            offer_name: 'Race Row',
            currency: 'THB',
          }),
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
            offers,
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
            offers,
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
              offers,
            },
          );
          return {
            heldCount: held.length,
            after: await readOffer(CAPPED),
          };
        },
        () =>
          seedOffer({
            _id: oid(CAPPED),
            source: 'optimise',
            offer_id: 5102,
            merchant_id: 51020,
            offer_name: 'Capped Shop',
            currency: 'THB',
            upsize_max_cap: 250,
          }),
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
                offers,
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
        () =>
          seedOffer({
            _id: oid(UNCAPPED),
            source: 'accesstrade',
            offer_id: 5108,
            merchant_id: 51080,
            offer_name: 'Session Row',
            currency: 'THB',
            max_cap: 0,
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
        for (const row of summarizeMongoCommand(
          event.commandName,
          plainCommand(event.command) as Record<string, unknown>,
        )) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push(row);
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
