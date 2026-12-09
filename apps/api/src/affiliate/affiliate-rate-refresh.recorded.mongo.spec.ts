import { Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import type { AdminActivityService } from 'src/admin/activity/admin-activity.service';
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
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import type { AffiliateNetworkProvider } from './affiliate-provider.interface';
import { AffiliateProviderRegistry } from './affiliate-provider.registry';
import { MultiLinkRateRefreshService } from './multi-link-rate-refresh.service';

/**
 * #6398 Part 8, PR A. The commands the daily rate refresh for brands with
 * more than one live partner link in a country
 * (`multi-link-rate-refresh.service.ts`, `refreshAll`) sends, recorded on
 * today's code before they move behind the data-access layer:
 *
 * - the candidate read on `offers` (live partner links with a brand);
 * - the save of each refreshed link (`updateOne` by `_id`), on success and on
 *   every failure code;
 * - while PROGRAM_MANUAL_FEE_ENABLED=1, the fee structure read on `feerates`
 *   and the read of each link just before its save (the Manual fee flag,
 *   #4969).
 *
 * The service file is founder-locked (`**\/multi-link*`); this spec is a new
 * test file and changes no production code (unlock step 1, U0).
 *
 * Every step drives the real service on a real MongoDB (`npm run test:mongo`;
 * skipped unless QA_LOCAL_MONGO_URI is a loopback URI) and compares the call,
 * the answer, the Nest log lines, every driver command on `offers`,
 * `feerates` and the failing views, the rows changed in `offers`, and the
 * calls the service made to its stand-in collaborators (partner providers,
 * admin activity, the pacing wait) with a file under
 * `src/test-support/recorded/affiliate-p8/`.
 *
 * The shared summary drops `maxTimeMS` and prints the driver's sort Map as
 * `{}` (docs/agents/lessons/testing/2026-11-16-recorded-service-harness-ignores-sort-hint-and-maxtimems.md),
 * so this spec's own command log adds, for each find, `sortKeys` and
 * `maxTimeMS` (none of these reads sends either today). Seeds are written
 * before the step's effects begin, with fixed ids and the step's own clock
 * (its two-digit prefix, in minutes after BASE_CLOCK). A store failure or a
 * rival write is built inside the step: a view whose every read fails, a
 * `collMod` validator that refuses the save, a read spy that throws, or a
 * partner stand-in that changes the row through a second connection. Run one
 * step alone with
 * `QA_LOCAL_MONGO_URI=... NODE_OPTIONS=--experimental-vm-modules npx jest --runTestsByPath src/affiliate/affiliate-rate-refresh.recorded.mongo.spec.ts -t '01-refresh-two-live-links-of-one-brand$'`.
 */
const BASE_CLOCK = new Date('2026-12-06T01:00:00.000Z');
const RECORDINGS_DIR = `${__dirname}/../test-support/recorded/affiliate-p8`;
const WATCHED = ['offers', 'feerates', 'offers_failing', 'feerates_failing'];
const SWITCH = 'PROGRAM_MANUAL_FEE_ENABLED';

function clockOf(stepName: string): Date {
  const n = Number.parseInt(stepName.slice(0, 2), 10);
  return new Date(BASE_CLOCK.getTime() + n * 60_000);
}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const oid = (hex: string) => new Types.ObjectId(hex);

const BRAND = '65e8000000000000000000b1';
const BRAND_OTHER = '65e8000000000000000000b2';
const BRAND_SINGLE = '65e8000000000000000000b3';
const BRAND_APART = '65e8000000000000000000b4';

const LINK_A = '65e800000000000000000101';
const LINK_B = '65e800000000000000000102';
const LINK_C = '65e800000000000000000103';
const LINK_D = '65e800000000000000000104';
const LINK_E = '65e800000000000000000105';

// Rows the candidate read or the brand grouping leaves out (step 02).
const DECOY_DISABLED = '65e800000000000000000201';
const DECOY_PENDING = '65e800000000000000000202';
const DECOY_REJECTED = '65e800000000000000000203';
const DECOY_UNAVAILABLE = '65e800000000000000000204';
const DECOY_NO_CASHBACK = '65e800000000000000000205';
const DECOY_IMPACT = '65e800000000000000000206';
const DECOY_NO_SOURCE = '65e800000000000000000207';
const DECOY_NO_BRAND = '65e800000000000000000208';
const DECOY_NULL_BRAND = '65e800000000000000000209';
const SINGLE_TH = '65e80000000000000000020a';
const APART_TH = '65e80000000000000000020b';
const APART_SG = '65e80000000000000000020c';
const LEGACY_NO_STATUS = '65e80000000000000000020d';
const CASHBACK_UNANSWERED = '65e80000000000000000020e';

const FEE_ROW = '65e8000000000000000000f1';

/** What a partner stand-in answers for one offer in one step. */
type PartnerAnswer =
  { rates: Record<string, unknown> } | { none: true } | { error: string };

/** The partner's new rates when a step names no other answer. */
const NEW_RATES = {
  commissions: [{ Commission: '4%' }],
  commission_store: 2.8,
  max_cap: 1,
  partner_offer_status: 'active',
};

describeLocalMongo(
  'affiliate rate refresh store entry points, recorded before the port (#6398 Part 8)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let reader: Connection;
    let offers: Model<Offer>;
    let feeRates: Model<FeeRate>;
    let failingOffers: Model<Offer>;
    let failingFeeRates: Model<FeeRate>;
    const spies: jest.SpyInstance[] = [];

    const providerCalls: unknown[] = [];
    const activityCalls: unknown[] = [];
    const waits: unknown[] = [];

    /** Per-step answers of the partner stand-ins, keyed by `offer_id`. */
    let answers = new Map<number, PartnerAnswer>();
    let answerHook: ((offerId: number) => Promise<void>) | undefined;
    let disabledNetworks = new Set<string>();
    let activityFails = false;

    const replay = recordedServiceCalls(RECORDINGS_DIR, {
      effects: {
        logs: loggerLines(),
        commands: commandLog(() => connection, WATCHED),
        offerChanges: changedRowsIn(() => reader, 'offers'),
        providerCalls: collected(providerCalls),
        activityCalls: collected(activityCalls),
        waits: collected(waits),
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
            for (const spy of spies.splice(0)) spy.mockRestore();
            jest.setSystemTime(clockOf(name));
            answers = new Map();
            answerHook = undefined;
            disabledNetworks = new Set(['impact']);
            activityFails = false;
            delete process.env[SWITCH];
            await clearValidator();
            await offers.deleteMany({});
            await feeRates.deleteMany({});
            if (prepare) await prepare();
            // Seeding may have called a stand-in; the step starts empty.
            providerCalls.length = 0;
            activityCalls.length = 0;
            waits.length = 0;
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
      const database = `recorded_affiliate_p8_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      offers = connection.model(Offer.name, OfferSchema);
      feeRates = connection.model(FeeRate.name, FeeRateSchema);
      await offers.createCollection();
      await feeRates.createCollection();
      await createFailingView(connection, 'offers', 'offers_failing');
      await createFailingView(connection, 'feerates', 'feerates_failing');
      failingOffers = connection.model(
        `${Offer.name}Failing`,
        OfferSchema,
        'offers_failing',
      );
      failingFeeRates = connection.model(
        `${FeeRate.name}Failing`,
        FeeRateSchema,
        'feerates_failing',
      );
      reader = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection.db!.databaseName),
        )
        .asPromise();
      // The pacing wait (one Optimise lookup a minute) is a real timer; the
      // stand-in records how long the service asked to wait and returns.
      jest
        .spyOn(
          MultiLinkRateRefreshService.prototype as unknown as {
            wait: (ms: number) => Promise<void>;
          },
          'wait',
        )
        .mockImplementation(async (ms: number) => {
          waits.push(ms);
        });
    });

    afterAll(async () => {
      for (const spy of spies.splice(0)) spy.mockRestore();
      jest.restoreAllMocks();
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

    // --- stand-ins --------------------------------------------------------

    function provider(source: AffiliateNetworkProvider['source']) {
      return {
        source,
        isEnabled: () => !disabledNetworks.has(source),
        syncOffers: async () => ({ upserted: 0 }),
        mintTrackingLink: async () => ({ deeplink: '' }),
        isTrustedTrackingLink: () => true,
        refreshOffer: async (
          offer: Record<string, unknown>,
          options: unknown,
        ) => {
          providerCalls.push({ source, offer, options });
          const offerId = Number(offer.offer_id);
          if (answerHook) await answerHook(offerId);
          const answer = answers.get(offerId) ?? { rates: NEW_RATES };
          if ('error' in answer) throw new Error(answer.error);
          if ('none' in answer) return null;
          return answer.rates;
        },
      } as unknown as AffiliateNetworkProvider;
    }

    const registry = () =>
      new AffiliateProviderRegistry([
        provider('involve'),
        provider('optimise'),
        provider('accesstrade'),
        provider('impact'),
      ]);

    const adminActivity = {
      async append(entry: unknown) {
        activityCalls.push({ method: 'append', entry });
        if (activityFails) throw new Error('activity log unavailable');
      },
    } as unknown as AdminActivityService;

    // #6398 Part 8, PR B: the service reads and saves through the catalogue
    // adapter, built over the same models. Nest sets its Fee Structure model
    // as a property; the spec sets it here.
    const refresher = (
      offerModel: Model<Offer> = offers,
      feeRateModel: Model<FeeRate> = feeRates,
    ) => {
      const catalogue = new MongoAffiliateCatalogueAdapter(
        offerModel,
        {} as never,
      );
      Object.assign(catalogue, { feeRates: feeRateModel });
      return new MultiLinkRateRefreshService(
        catalogue,
        registry(),
        adminActivity,
      );
    };

    // --- store helpers ----------------------------------------------------

    async function clearValidator() {
      await connection.db!.command({
        collMod: 'offers',
        validator: {},
        validationLevel: 'off',
      });
    }

    /** The store refuses any write that leaves `match` false on the row. */
    async function refuseWritesUnless(match: Record<string, unknown>) {
      await connection.db!.command({
        collMod: 'offers',
        validator: match,
        validationLevel: 'strict',
        validationAction: 'error',
      });
    }

    function manualFeeOn() {
      process.env[SWITCH] = '1';
    }

    async function seedFeeStructure(system: unknown) {
      await feeRates.collection.insertOne({
        _id: oid(FEE_ROW),
        system,
        store: 70,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as never);
    }

    /** A live partner link of `brand`, serving TH, as the catalogue sync stores it. */
    function link(
      id: string,
      source: AffiliateNetworkProvider['source'],
      offerId: number,
      extra: Record<string, unknown> = {},
    ) {
      return offers.create({
        _id: oid(id),
        brand_id: oid(BRAND),
        source,
        offer_id: offerId,
        merchant_id: offerId * 10,
        offer_name: `Link ${offerId}`,
        offer_name_display: `Shop ${offerId}`,
        countries_iso: ['TH'],
        status: 'approved',
        disabled: false,
        partner_availability: 'available',
        cashback_allowed: true,
        commissions: [{ Commission: '5%' }],
        commission_store: 3.5,
        max_cap: 500,
        ...extra,
      });
    }

    /** Stores the row as given: no schema default fills a missing field. */
    async function rawLink(row: Record<string, unknown>) {
      await offers.collection.insertOne({
        merchant_id: 1,
        offer_name: 'Shop',
        createdAt: new Date(),
        updatedAt: new Date(),
        ...row,
      } as never);
    }

    /** The usual pair: one Involve and one AccessTrade link of BRAND in TH. */
    async function seedPair(
      first: Record<string, unknown> = {},
      second: Record<string, unknown> = {},
    ) {
      await link(LINK_A, 'involve', 8101, first);
      await link(LINK_B, 'accesstrade', 8102, second);
    }

    const refreshCall = (
      name: string,
      extra: Record<string, unknown> = {},
    ) => ({
      fn: 'refreshAll',
      now: clockOf(name),
      ...extra,
    });

    // --- refreshAll: the candidate read and the save ----------------------

    recordStep(
      '01-refresh-two-live-links-of-one-brand',
      refreshCall('01-refresh-two-live-links-of-one-brand'),
      () => refresher().refreshAll(clockOf('01')),
      () => seedPair(),
    );

    recordStep(
      '02-refresh-loads-only-live-grouped-partner-links',
      refreshCall('02-refresh-loads-only-live-grouped-partner-links'),
      () => refresher().refreshAll(clockOf('02')),
      async () => {
        await seedPair();
        // Each decoy would be a third choice for BRAND in TH if its own
        // clause were dropped from the read or from the grouping.
        await link(DECOY_DISABLED, 'optimise', 8201, { disabled: true });
        await link(DECOY_PENDING, 'optimise', 8202, {
          status: 'pending_review',
        });
        await link(DECOY_REJECTED, 'optimise', 8203, { status: 'rejected' });
        await link(DECOY_UNAVAILABLE, 'optimise', 8204, {
          partner_availability: 'unavailable',
        });
        await link(DECOY_NO_CASHBACK, 'optimise', 8205, {
          cashback_allowed: false,
        });
        await link(DECOY_IMPACT, 'impact', 8206);
        await rawLink({
          _id: oid(DECOY_NO_SOURCE),
          brand_id: oid(BRAND),
          offer_id: 8207,
          countries_iso: ['TH'],
        });
        await rawLink({
          _id: oid(DECOY_NO_BRAND),
          source: 'optimise',
          offer_id: 8208,
          countries_iso: ['TH'],
        });
        await rawLink({
          _id: oid(DECOY_NULL_BRAND),
          brand_id: null,
          source: 'optimise',
          offer_id: 8209,
          countries_iso: ['TH'],
        });
        // Read, then left out by the grouping: one link alone in TH, and
        // two links of one brand with no country in common.
        await link(SINGLE_TH, 'optimise', 8210, {
          brand_id: oid(BRAND_SINGLE),
        });
        await link(APART_TH, 'involve', 8211, { brand_id: oid(BRAND_APART) });
        await link(APART_SG, 'optimise', 8212, {
          brand_id: oid(BRAND_APART),
          countries_iso: ['SG'],
        });
        // Live by the same rule: no stored status, and an unanswered
        // cashback question.
        await rawLink({
          _id: oid(LEGACY_NO_STATUS),
          brand_id: oid(BRAND_OTHER),
          source: 'involve',
          offer_id: 8213,
          merchant_id: 82130,
          countries_iso: ['TH'],
        });
        await link(CASHBACK_UNANSWERED, 'accesstrade', 8214, {
          brand_id: oid(BRAND_OTHER),
          cashback_allowed: null,
        });
      },
    );

    recordStep(
      '03-refresh-finds-no-candidates',
      refreshCall('03-refresh-finds-no-candidates'),
      () => refresher().refreshAll(clockOf('03')),
    );

    recordStep(
      '04-refresh-a-worldwide-link-is-refreshed-once',
      refreshCall('04-refresh-a-worldwide-link-is-refreshed-once'),
      () => refresher().refreshAll(clockOf('04')),
      async () => {
        await link(LINK_A, 'involve', 8101, {
          countries_iso: [],
          is_global: true,
        });
        await link(LINK_B, 'accesstrade', 8102);
        // A free-text country, read when there are no codes.
        await link(LINK_C, 'accesstrade', 8103, {
          countries_iso: [],
          countries: 'Singapore',
        });
      },
    );

    recordStep(
      '05-refresh-partner-not-configured',
      refreshCall('05-refresh-partner-not-configured', {
        disabled: ['optimise'],
      }),
      () => refresher().refreshAll(clockOf('05')),
      async () => {
        disabledNetworks.add('optimise');
        await link(LINK_A, 'optimise', 8101);
        await link(LINK_B, 'accesstrade', 8102);
      },
    );

    recordStep(
      '06-refresh-partner-has-no-confirmed-rates',
      refreshCall('06-refresh-partner-has-no-confirmed-rates'),
      () => refresher().refreshAll(clockOf('06')),
      async () => {
        answers.set(8101, { none: true });
        await seedPair({
          partner_last_synced_at: new Date('2026-12-01T00:00:00Z'),
          partner_last_sync_state: 'succeeded',
          partner_last_sync_error: null,
        });
      },
    );

    recordStep(
      '07-refresh-partner-request-fails',
      refreshCall('07-refresh-partner-request-fails'),
      () => refresher().refreshAll(clockOf('07')),
      async () => {
        answers.set(8102, { error: 'gateway timeout' });
        await seedPair();
      },
    );

    recordStep(
      '08-refresh-relinked-involve-card-asks-the-live-campaign',
      refreshCall('08-refresh-relinked-involve-card-asks-the-live-campaign'),
      () => refresher().refreshAll(clockOf('08')),
      async () => {
        await seedPair({
          provider_offer_id: 9101,
          provider_merchant_id: 91010,
        });
        // Half a relink: no live merchant, so the catalogue ids stay.
        await link(LINK_C, 'involve', 8103, { provider_offer_id: 9103 });
        answers.set(9101, {
          rates: { commissions: [{ Commission: '6%' }], commission_store: 4 },
        });
      },
    );

    recordStep(
      '09-refresh-paces-optimise-lookups',
      refreshCall('09-refresh-paces-optimise-lookups'),
      () => refresher().refreshAll(clockOf('09')),
      async () => {
        await link(LINK_A, 'optimise', 8101);
        await link(LINK_B, 'involve', 8102);
        await link(LINK_C, 'optimise', 8103);
        await link(LINK_D, 'accesstrade', 8104);
      },
    );

    recordStep(
      '10-refresh-save-refused-by-the-store',
      refreshCall('10-refresh-save-refused-by-the-store', {
        store: 'refuses a succeeded save',
      }),
      () => refresher().refreshAll(clockOf('10')),
      async () => {
        answers.set(8102, { none: true });
        await link(LINK_A, 'involve', 8101);
        await link(LINK_B, 'accesstrade', 8102);
        await link(LINK_C, 'optimise', 8103, { offer_name_display: '' });
        // A refused save does not stop the run: the next link is saved.
        await refuseWritesUnless({
          partner_last_sync_state: { $ne: 'succeeded' },
        });
      },
    );

    recordStep(
      '11-refresh-candidate-read-fails',
      refreshCall('11-refresh-candidate-read-fails', { store: 'failing view' }),
      () => refresher(failingOffers).refreshAll(clockOf('11')),
      () => seedPair(),
    );

    recordStep(
      '12-refresh-row-deleted-before-its-save',
      refreshCall('12-refresh-row-deleted-before-its-save'),
      () => refresher().refreshAll(clockOf('12')),
      async () => {
        await seedPair();
        answerHook = async (offerId) => {
          if (offerId !== 8101) return;
          await reader.collection('offers').deleteOne({ _id: oid(LINK_A) });
        };
      },
    );

    recordStep(
      '13-refresh-keeps-fields-the-partner-did-not-send',
      refreshCall('13-refresh-keeps-fields-the-partner-did-not-send'),
      () => refresher().refreshAll(clockOf('13')),
      async () => {
        await seedPair({
          partner_last_sync_state: 'failed',
          partner_last_sync_error: 'provider_request_failed',
          tracking_days: 30,
        });
        // Alone in its brand: read, never refreshed.
        await link(LINK_E, 'optimise', 8105, { brand_id: oid(BRAND_OTHER) });
        // Only a rate field: the stored fields the partner did not send stay.
        answers.set(8101, { rates: { commission_store: 1.1 } });
        // Fields outside the synced list (availability, the admin switch)
        // are never saved by a rate refresh.
        answers.set(8102, {
          rates: {
            commissions: [{ Commission: '2%' }, { Commission: '3.5%' }],
            special_commissions: [{ name: 'App', rate: '1%' }],
            tracking_days: 45,
            partner_availability: 'unavailable',
            disabled: true,
          },
        });
      },
    );

    // --- the Manual fee flag (PROGRAM_MANUAL_FEE_ENABLED=1, #4969) ----------

    recordStep(
      '20-manual-fee-flags-a-manual-link-above-the-limit',
      refreshCall('20-manual-fee-flags-a-manual-link-above-the-limit', {
        switch: '1',
      }),
      () => refresher().refreshAll(clockOf('20')),
      async () => {
        manualFeeOn();
        await seedFeeStructure(30);
        await seedPair(
          { fee_mode: 'manual', commission_store: 3 },
          { fee_mode: 'auto', commission_store: 1 },
        );
      },
    );

    recordStep(
      '21-manual-fee-reads-the-link-as-its-save-finds-it',
      refreshCall('21-manual-fee-reads-the-link-as-its-save-finds-it', {
        switch: '1',
      }),
      () => refresher().refreshAll(clockOf('21')),
      async () => {
        manualFeeOn();
        await seedFeeStructure('30');
        await seedPair({ commission_store: 3 });
        // An admin sets the link to Manual after the run loaded it.
        answerHook = async (offerId) => {
          if (offerId !== 8101) return;
          await reader
            .collection('offers')
            .updateOne({ _id: oid(LINK_A) }, { $set: { fee_mode: 'manual' } });
        };
      },
    );

    recordStep(
      '22-manual-fee-no-read-before-a-failed-save',
      refreshCall('22-manual-fee-no-read-before-a-failed-save', {
        switch: '1',
      }),
      () => refresher().refreshAll(clockOf('22')),
      async () => {
        manualFeeOn();
        await seedFeeStructure(30);
        answers.set(8101, { error: 'gateway timeout' });
        await seedPair({ fee_mode: 'manual', commission_store: 3 });
      },
    );

    recordStep(
      '23-manual-fee-without-a-fee-structure-row',
      refreshCall('23-manual-fee-without-a-fee-structure-row', {
        switch: '1',
      }),
      () => refresher().refreshAll(clockOf('23')),
      async () => {
        manualFeeOn();
        await seedPair({ fee_mode: 'manual', commission_store: 3 });
      },
    );

    recordStep(
      '24-manual-fee-fee-structure-read-fails',
      refreshCall('24-manual-fee-fee-structure-read-fails', {
        switch: '1',
        store: 'failing fee view',
      }),
      () => refresher(offers, failingFeeRates).refreshAll(clockOf('24')),
      async () => {
        manualFeeOn();
        await seedFeeStructure(30);
        await seedPair({ fee_mode: 'manual', commission_store: 3 });
      },
    );

    recordStep(
      '25-manual-fee-read-before-the-save-fails',
      refreshCall('25-manual-fee-read-before-the-save-fails', {
        switch: '1',
        store: 'the first read by id throws',
      }),
      () => refresher().refreshAll(clockOf('25')),
      async () => {
        manualFeeOn();
        await seedFeeStructure(30);
        await seedPair({ fee_mode: 'manual', commission_store: 3 });
        spies.push(
          jest.spyOn(offers, 'findOne').mockImplementationOnce(() => {
            throw new Error('read refused');
          }),
        );
      },
    );

    recordStep(
      '26-manual-fee-switch-not-exactly-one',
      refreshCall('26-manual-fee-switch-not-exactly-one', { switch: 'true' }),
      () => refresher().refreshAll(clockOf('26')),
      async () => {
        process.env[SWITCH] = 'true';
        await seedFeeStructure(30);
        await seedPair({ fee_mode: 'manual', commission_store: 3 });
      },
    );

    recordStep(
      '27-manual-fee-flag-not-saved',
      refreshCall('27-manual-fee-flag-not-saved', {
        switch: '1',
        activity: 'append throws',
      }),
      () => refresher().refreshAll(clockOf('27')),
      async () => {
        manualFeeOn();
        activityFails = true;
        await seedFeeStructure(30);
        await seedPair(
          { fee_mode: 'manual', commission_store: 3 },
          { fee_mode: 'manual', commission_store: 3 },
        );
      },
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

/** A find's sort as ordered [key, direction] pairs: the driver sends a Map. */
function sortKeys(sort: unknown): unknown {
  if (sort === undefined || sort === null) return null;
  if (sort instanceof Map) return [...sort.entries()];
  if (typeof sort === 'object') return Object.entries(sort as object);
  return sort;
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
          if (typeof collection !== 'string' || !names.has(collection))
            continue;
          if (event.commandName === 'find') {
            seen.push({
              ...(row as Record<string, unknown>),
              sortKeys: sortKeys(event.command.sort),
              maxTimeMS: event.command.maxTimeMS ?? null,
            });
          } else {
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

/** Nest log lines of every level, each cut before its first stack frame. */
function loggerLines(): EffectSource {
  const lines: unknown[] = [];
  const spies: jest.SpyInstance[] = [];
  return {
    begin() {
      lines.length = 0;
      for (const spy of spies.splice(0)) spy.mockRestore();
      for (const level of ['log', 'warn', 'error', 'debug'] as const) {
        spies.push(
          jest
            .spyOn(Logger.prototype, level)
            .mockImplementation((message: unknown) => {
              lines.push({
                level,
                message: String(message).split('\n    at ')[0],
              });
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
