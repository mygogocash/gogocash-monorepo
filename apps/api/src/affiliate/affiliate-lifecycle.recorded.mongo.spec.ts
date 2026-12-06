import { ConflictException, Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import type { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { probeInvolveTrackingHop } from 'src/involve/involve-tracking-hop';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { probeOptimiseTrackingHop } from 'src/optimise/optimise-tracking-hop';
import type { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';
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

import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import type { AffiliateNetworkProvider } from './affiliate-provider.interface';
import { AffiliateProviderRegistry } from './affiliate-provider.registry';
import { AffiliateTrackingService } from './affiliate-tracking.service';
import { BackupPartnerResolver } from './backup-partner';
import { CatalogueAutoReturnService } from './catalogue-auto-return.service';
import { ProgrammeAutoLiveService } from './programme-auto-live.service';

jest.mock('src/involve/involve-tracking-hop', () => ({
  ...jest.requireActual('src/involve/involve-tracking-hop'),
  probeInvolveTrackingHop: jest.fn(),
}));
jest.mock('src/optimise/optimise-tracking-hop', () => ({
  ...jest.requireActual('src/optimise/optimise-tracking-hop'),
  probeOptimiseTrackingHop: jest.fn(),
}));
const involveProbe = probeInvolveTrackingHop as jest.Mock;
const optimiseProbe = probeOptimiseTrackingHop as jest.Mock;

/**
 * #6398 Part 7b, PR A. The commands the four affiliate files still holding a
 * model send, recorded on today's code before they move behind the data-access
 * layer:
 *
 * - `backup-partner.ts` (`BackupPartnerResolver.findBackup`): the primary row
 *   read, the "partner allows cashback: No" check, the candidate read and the
 *   brand's main-link read (steps 01 to 17);
 * - `affiliate-tracking.service.ts` (`mintForUser`): the live offer read and,
 *   when it misses, the read that names why (steps 20 to 26);
 * - `catalogue-auto-return.service.ts` (`returnRelistedInvolve` and
 *   `returnRelistedOptimise`): the candidate read, the compare-and-set return,
 *   the saved link check and the re-read after a write that threw (steps 30 to
 *   45);
 * - `programme-auto-live.service.ts` (`goLiveApprovedInvolve`): the waiting
 *   row read, the brand logo read and the compare-and-set go-live (steps 50 to
 *   59).
 *
 * Every step drives the real service on a real MongoDB (`npm run test:mongo`;
 * skipped unless QA_LOCAL_MONGO_URI is a loopback URI) and compares the call,
 * the answer, the Nest log lines, every driver command on `offers`, `brands`
 * and the failing view, the rows changed in `offers`, and the calls the
 * service made to its stand-in collaborators (partner providers, link probes,
 * programme rules, admin activity, ops alerts) with a file under
 * `src/test-support/recorded/affiliate-p7b/`.
 *
 * The shared summary keeps a find's filter, projection, limit and sort, but
 * the driver's sort is a Map and prints as `{}`, and `maxTimeMS` is dropped
 * (docs/agents/lessons/testing/2026-11-16-recorded-service-harness-ignores-sort-hint-and-maxtimems.md).
 * So this spec's own command log adds, for each find, `sortKeys` (the sort's
 * keys and directions, in order) and `maxTimeMS`. Seeds are written before the
 * step's effects begin, with fixed ids and the step's own clock (its two-digit
 * prefix, in minutes after BASE_CLOCK). Each step that a store failure or a
 * rival write needs builds it inside the step: a view whose every read fails,
 * a write spy that calls the real write first, or a collaborator that changes
 * the row through a second connection. Run one step alone with
 * `QA_LOCAL_MONGO_URI=... NODE_OPTIONS=--experimental-vm-modules npx jest --runTestsByPath src/affiliate/affiliate-lifecycle.recorded.mongo.spec.ts -t '01-backup-picks-the-brand-main-link$'`.
 */
const BASE_CLOCK = new Date('2026-12-05T03:00:00.000Z');
const RECORDINGS_DIR = `${__dirname}/../test-support/recorded/affiliate-p7b`;
const WATCHED = ['offers', 'brands', 'offers_failing'];

function clockOf(stepName: string): Date {
  const n = Number.parseInt(stepName.slice(0, 2), 10);
  return new Date(BASE_CLOCK.getTime() + n * 60_000);
}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const oid = (hex: string) => new Types.ObjectId(hex);

// Brands.
const BRAND = '65e7000000000000000000b1';
const BRAND_OTHER = '65e7000000000000000000b2';
const BRAND_OFF = '65e7000000000000000000b3';
const BRAND_NO_LOGO = '65e7000000000000000000b4';
const BRAND_ABSENT = '65e7000000000000000000b5';

// Backup partner rows (steps 01 to 17).
const PRIMARY = '65e700000000000000000101';
const CAND_MAIN = '65e700000000000000000102';
const CAND_WORLD = '65e700000000000000000103';
const CAND_LOCAL = '65e700000000000000000104';
const DECOY_OTHER_BRAND = '65e700000000000000000105';
const DECOY_DISABLED = '65e700000000000000000106';
const DECOY_UNAVAILABLE = '65e700000000000000000107';
const DECOY_NO_CASHBACK = '65e700000000000000000108';
const DECOY_SAME_SOURCE = '65e700000000000000000109';
const DECOY_PENDING = '65e70000000000000000010a';
const CAND_LEGACY = '65e70000000000000000010b';
const FLAG_TWIN = '65e70000000000000000010c';
const FLAG_OTHER_NETWORK = '65e70000000000000000010d';
const FLAG_WRAPPED = '65e70000000000000000010e';
const FLAG_RELINKED = '65e70000000000000000010f';
const FLAG_LEGACY = '65e700000000000000000110';
const CAND_WRONG_MARKET = '65e700000000000000000111';
const CAND_DISABLED_NETWORK = '65e700000000000000000112';
const CAND_BAD_ID = '65e700000000000000000113';
const CAND_LAST_BY_ID = '65e700000000000000000150';

// Tracking rows (steps 20 to 26).
const TRACK_LIVE = '65e700000000000000000201';
const TRACK_OTHER_SOURCE = '65e700000000000000000202';
const TRACK_DISABLED = '65e700000000000000000203';
const TRACK_UNAVAILABLE = '65e700000000000000000204';
const TRACK_PENDING = '65e700000000000000000205';
const TRACK_NO_CASHBACK = '65e700000000000000000206';
const TRACK_LEGACY = '65e700000000000000000207';
const TRACK_MANUAL = '65e700000000000000000208';
const TRACK_OTHER_MERCHANT = '65e700000000000000000209';

// Auto-return rows (steps 30 to 45).
const RET = '65e700000000000000000301';
const RET_RELINKED = '65e700000000000000000302';
const RET_DECOY_NO_REASON = '65e700000000000000000303';
const RET_DECOY_DISABLED = '65e700000000000000000304';
const RET_DECOY_OPTIMISE = '65e700000000000000000305';
const RET_DECOY_AVAILABLE = '65e700000000000000000306';
const RET_DECOY_NOT_IN_FEED = '65e700000000000000000307';
const RET_DECOY_CIRCUIT_OPEN = '65e700000000000000000308';
const RET_DECOY_PENDING = '65e700000000000000000309';
const RET_DECOY_NO_CASHBACK = '65e70000000000000000030a';
const RET_DECOY_NO_LINK = '65e70000000000000000030b';
const RET_HALF_OPEN = '65e70000000000000000030c';
const RET_LEGACY = '65e70000000000000000030d';
const RET_OPT = '65e70000000000000000030e';
const RET_OPT_MINT = '65e70000000000000000030f';
const RET_OPT_INVOLVE = '65e700000000000000000310';
const RET_OLD_PROBE = '65e700000000000000000311';
const RET_NEW_PROBE = '65e700000000000000000312';
const RET_NEVER_PROBED = '65e700000000000000000313';
const RET_REJECTED = '65e700000000000000000314';

// Auto-live rows (steps 50 to 59).
const LIVE_A = '65e700000000000000000401';
const LIVE_B = '65e700000000000000000402';
const LIVE_DECOY_REVIEWED = '65e700000000000000000403';
const LIVE_DECOY_OPTIMISE = '65e700000000000000000404';
const LIVE_DECOY_MANUAL_SYNC = '65e700000000000000000405';
const LIVE_DECOY_APPROVED = '65e700000000000000000406';
const LIVE_DECOY_ENABLED = '65e700000000000000000407';
const LIVE_DECOY_NOT_IN_FEED = '65e700000000000000000408';
const LIVE_BRAND_OFF = '65e700000000000000000409';
const LIVE_BRAND_NO_LOGO = '65e70000000000000000040a';
const LIVE_BRAND_ABSENT = '65e70000000000000000040b';
const LIVE_NO_BRAND = '65e70000000000000000040c';
const LIVE_LEGACY_SOURCE = '65e70000000000000000040d';

const LOGO = 'https://media.gogocash.co/brands/p7b-logo.png';
const MERCHANT_HOP = {
  class: 'merchant',
  status: 302,
  host: 'www.shop.example',
  error: null,
  remap_previous_offer_id: null,
  remap_next_offer_id: null,
};
const PAUSED_HOP = {
  ...MERCHANT_HOP,
  class: 'paused_interstitial',
  status: 200,
};
const CLEAN_TERMS = 'Allowed Promotion Methods: Cashback, Social Media';

type RulesAnswer =
  | { pass: true; unreviewed?: boolean; viaPartnerTerms?: boolean }
  | { pass: false; code: string }
  | { pass: false; error: string };

describeLocalMongo(
  'affiliate lifecycle store entry points, recorded before the port (#6398 Part 7b)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let reader: Connection;
    let offers: Model<Offer>;
    let brands: Model<Brand>;
    let failingOffers: Model<Offer>;
    let realUpdateOne: Model<Offer>['updateOne'];
    const spies: jest.SpyInstance[] = [];

    const providerCalls: unknown[] = [];
    const probeCalls: unknown[] = [];
    const rulesCalls: unknown[] = [];
    const activityCalls: unknown[] = [];
    const alertCalls: unknown[] = [];

    /** Per-step answers of the stand-ins, reset before each step. */
    let rulesAnswers = new Map<string, RulesAnswer>();
    let rulesHook: ((id: string) => Promise<void>) | undefined;
    let historyTotals = new Map<string, number>();
    let historyHook: ((id: string) => Promise<void>) | undefined;
    let disabledNetworks = new Set<string>();

    const replay = recordedServiceCalls(RECORDINGS_DIR, {
      effects: {
        logs: loggerLines(),
        commands: commandLog(() => connection, WATCHED),
        offerChanges: changedRowsIn(() => reader, 'offers'),
        providerCalls: collected(providerCalls),
        probeCalls: collected(probeCalls),
        rulesCalls: collected(rulesCalls),
        activityCalls: collected(activityCalls),
        alertCalls: collected(alertCalls),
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
            rulesAnswers = new Map();
            rulesHook = undefined;
            historyTotals = new Map();
            historyHook = undefined;
            disabledNetworks = new Set(['impact']);
            involveProbe.mockReset();
            optimiseProbe.mockReset();
            involveProbe.mockImplementation(async (url: string) => {
              probeCalls.push({ network: 'involve', url });
              return MERCHANT_HOP;
            });
            optimiseProbe.mockImplementation(async (url: string) => {
              probeCalls.push({ network: 'optimise', url });
              return {
                class: 'merchant',
                status: 302,
                host: 'www.shop.example',
                error: null,
              };
            });
            // Steady switches: each step sets the ones it needs.
            for (const key of [
              'BACKUP_PARTNER_ENABLED',
              'SHOP_NOW_PAGE_MINT_ENABLED',
              'CATALOGUE_AUTO_RETURN_ENABLED',
              'TRACKING_LIVENESS_PROBES_ENABLED',
              'PROGRAMME_AUTO_LIVE_ENABLED',
              'R2_PUBLIC_BASE_URL',
              'R2_TRUSTED_EXTRA_ORIGINS',
            ]) {
              delete process.env[key];
            }
            await offers.deleteMany({});
            await brands.deleteMany({});
            if (prepare) await prepare();
            // Seeding may have called a stand-in; the step starts empty.
            providerCalls.length = 0;
            probeCalls.length = 0;
            rulesCalls.length = 0;
            activityCalls.length = 0;
            alertCalls.length = 0;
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
      const database = `recorded_affiliate_p7b_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      offers = connection.model(Offer.name, OfferSchema);
      brands = connection.model(Brand.name, BrandSchema);
      realUpdateOne = offers.updateOne.bind(
        offers,
      ) as Model<Offer>['updateOne'];
      await offers.createCollection();
      await brands.createCollection();
      await createFailingView(connection, 'offers', 'offers_failing');
      failingOffers = connection.model(
        `${Offer.name}Failing`,
        OfferSchema,
        'offers_failing',
      );
      reader = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection.db!.databaseName),
        )
        .asPromise();
    });

    afterAll(async () => {
      for (const spy of spies.splice(0)) spy.mockRestore();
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
        mintTrackingLink: async (req: Record<string, unknown>) => {
          providerCalls.push({ source, ...req });
          return {
            deeplink: `https://track.example/${source}/${String(req.offerId)}`,
          };
        },
        isTrustedTrackingLink: () => true,
      } as unknown as AffiliateNetworkProvider;
    }

    const registry = () =>
      new AffiliateProviderRegistry([
        provider('involve'),
        provider('optimise'),
        provider('accesstrade'),
        provider('impact'),
      ]);

    const programmeRules = {
      async assertAutoReturnGoLiveAllowed(offerId: unknown, wasLive: boolean) {
        const id = String(offerId);
        rulesCalls.push({ gate: 'auto-return', offerId: id, wasLive });
        if (rulesHook) await rulesHook(id);
        return answerRules(id, (a) => ({ unreviewed: a.unreviewed === true }));
      },
      async assertAutoLiveAllowed(offerId: unknown) {
        const id = String(offerId);
        rulesCalls.push({ gate: 'auto-live', offerId: id });
        if (rulesHook) await rulesHook(id);
        return answerRules(id, (a) => ({
          viaPartnerTerms: a.viaPartnerTerms === true,
        }));
      },
    } as unknown as ProgrammeRulesService;

    function answerRules<T>(
      id: string,
      shape: (a: { unreviewed?: boolean; viaPartnerTerms?: boolean }) => T,
    ): T {
      const answer = rulesAnswers.get(id) ?? { pass: true };
      // `in` narrows the union; `answer.pass` does not without strictNullChecks.
      if (!('code' in answer) && !('error' in answer)) return shape(answer);
      if ('code' in answer) {
        throw new ConflictException({
          code: answer.code,
          message: answer.code,
        });
      }
      throw new Error(answer.error);
    }

    const adminActivity = {
      async append(entry: unknown) {
        activityCalls.push({ method: 'append', entry });
      },
      async listEntityHistory(query: { entity_id: string }) {
        activityCalls.push({ method: 'listEntityHistory', query });
        if (historyHook) await historyHook(query.entity_id);
        return { total: historyTotals.get(query.entity_id) ?? 0, items: [] };
      },
    } as unknown as AdminActivityService;

    const opsAlerts = {
      async dispatch(alert: unknown) {
        alertCalls.push(alert);
      },
    } as unknown as OpsAlertService;

    // #6398 Parts 7b and 7c: the four moved services read and write through
    // the catalogue adapter, built over the same models. Nest sets its Brand
    // model as a property; the spec sets it here.
    const catalogue = (model: Model<Offer>) => {
      const adapter = new MongoAffiliateCatalogueAdapter(model, {} as never);
      Object.assign(adapter, { brands });
      return adapter;
    };
    const resolver = (model: Model<Offer> = offers) =>
      new BackupPartnerResolver(catalogue(model), registry());
    const tracking = (model: Model<Offer> = offers) =>
      new AffiliateTrackingService(catalogue(model), registry());
    const autoReturn = (model: Model<Offer> = offers) =>
      new CatalogueAutoReturnService(
        catalogue(model),
        programmeRules,
        adminActivity,
        opsAlerts,
      );
    const autoLive = (model: Model<Offer> = offers) =>
      new ProgrammeAutoLiveService(
        catalogue(model),
        programmeRules,
        adminActivity,
      );

    // --- seeds ------------------------------------------------------------

    async function seedOffer(row: Record<string, unknown>) {
      await offers.create({ merchant_id: 1, offer_name: 'Shop', ...row });
    }

    /** Stores the row as given: no schema default fills a missing field. */
    async function seedRawOffer(row: Record<string, unknown>) {
      await offers.collection.insertOne({
        merchant_id: 1,
        offer_name: 'Shop',
        createdAt: new Date(),
        updatedAt: new Date(),
        ...row,
      });
    }

    async function seedBrand(id: string, extra: Record<string, unknown> = {}) {
      await brands.create({
        _id: oid(id),
        brand_name: `Brand ${id.slice(-2)}`,
        brand_slug: `brand-${id.slice(-2)}`,
        ...extra,
      });
    }

    /** A live link of BRAND, serving TH, on `source`. */
    function brandLink(
      id: string,
      source: string,
      offerId: number,
      extra: Record<string, unknown> = {},
    ) {
      return seedOffer({
        _id: oid(id),
        brand_id: oid(BRAND),
        source,
        offer_id: offerId,
        merchant_id: offerId * 10,
        offer_name: `Link ${offerId}`,
        countries_iso: ['TH'],
        tracking_link: `https://${source}.example/t/${offerId}`,
        status: 'approved',
        disabled: false,
        partner_availability: 'available',
        cashback_allowed: true,
        ...extra,
      });
    }

    const PRIMARY_REQUEST = {
      source: 'involve' as const,
      offer_id: 7101,
      merchant_id: 71010,
      deeplink: '',
    };

    /** The Involve primary with the full decoy set for the candidate read. */
    async function seedBackupWorld(mainLinks: unknown[] | undefined) {
      await seedBrand(BRAND, mainLinks ? { main_links: mainLinks } : {});
      await seedBrand(BRAND_OTHER);
      await brandLink(PRIMARY, 'involve', 7101);
      await brandLink(CAND_MAIN, 'optimise', 7102, { offer_name: 'Zeta' });
      await brandLink(CAND_WORLD, 'accesstrade', 7103, {
        offer_name: 'Alpha',
        countries_iso: [],
        is_global: true,
      });
      await brandLink(CAND_LOCAL, 'accesstrade', 7104, { offer_name: 'Beta' });
      // Each decoy is the best-ranked row if its own predicate is dropped.
      await brandLink(DECOY_OTHER_BRAND, 'optimise', 7105, {
        brand_id: oid(BRAND_OTHER),
        offer_name: 'Aaa other brand',
      });
      await brandLink(DECOY_DISABLED, 'optimise', 7106, {
        offer_name: 'Aaa disabled',
        disabled: true,
      });
      await brandLink(DECOY_UNAVAILABLE, 'optimise', 7107, {
        offer_name: 'Aaa unavailable',
        partner_availability: 'unavailable',
      });
      await brandLink(DECOY_NO_CASHBACK, 'accesstrade', 7108, {
        offer_name: 'Aaa no cashback',
        cashback_allowed: false,
      });
      await brandLink(DECOY_SAME_SOURCE, 'involve', 7109, {
        offer_name: 'Aaa same network',
      });
      await brandLink(DECOY_PENDING, 'optimise', 7110, {
        offer_name: 'Aaa pending',
        status: 'pending_review',
      });
    }

    // --- backup partner: BackupPartnerResolver.findBackup ------------------

    recordStep(
      '01-backup-picks-the-brand-main-link',
      { fn: 'findBackup', primary: PRIMARY_REQUEST, maxTimeMs: 1234.7 },
      () => resolver().findBackup(PRIMARY_REQUEST, 1234.7),
      () =>
        seedBackupWorld([
          {
            country: 'TH',
            offer_id: oid(CAND_MAIN),
            set_at: new Date('2026-11-01T00:00:00Z'),
          },
          {
            country: 'ALL',
            offer_id: oid(CAND_WORLD),
            set_at: new Date('2026-11-02T00:00:00Z'),
          },
        ]),
    );

    recordStep(
      '02-backup-legacy-primary-without-source',
      { fn: 'findBackup', primary: PRIMARY_REQUEST, maxTimeMs: 800 },
      () => resolver().findBackup(PRIMARY_REQUEST, 800),
      async () => {
        await seedBrand(BRAND);
        await seedRawOffer({
          _id: oid(PRIMARY),
          brand_id: oid(BRAND),
          offer_id: 7101,
          merchant_id: 71010,
          countries_iso: ['TH'],
          tracking_link: 'https://involve.example/t/7101',
        });
        await brandLink(CAND_LOCAL, 'optimise', 7104, { offer_name: 'Beta' });
        // A legacy (Involve) candidate is the primary's own network.
        await seedRawOffer({
          _id: oid(CAND_LEGACY),
          brand_id: oid(BRAND),
          offer_id: 7111,
          merchant_id: 71110,
          offer_name: 'Aaa legacy',
          countries_iso: ['TH'],
        });
      },
    );

    recordStep(
      '03-backup-optimise-primary-takes-a-legacy-involve-candidate',
      {
        fn: 'findBackup',
        primary: {
          source: 'optimise',
          offer_id: 7101,
          merchant_id: 71010,
          deeplink: '',
        },
        maxTimeMs: 800,
      },
      () =>
        resolver().findBackup(
          {
            source: 'optimise',
            offer_id: 7101,
            merchant_id: 71010,
            deeplink: '',
          },
          800,
        ),
      async () => {
        await seedBrand(BRAND);
        await brandLink(PRIMARY, 'optimise', 7101);
        await brandLink(CAND_LOCAL, 'accesstrade', 7104, {
          offer_name: 'Zeta',
        });
        await seedRawOffer({
          _id: oid(CAND_LEGACY),
          brand_id: oid(BRAND),
          offer_id: 7111,
          merchant_id: 71110,
          offer_name: 'Alpha legacy',
          countries_iso: ['TH'],
        });
        // An Involve-network flag on another programme refuses nothing here.
        await seedRawOffer({
          _id: oid(FLAG_LEGACY),
          offer_id: 7101,
          merchant_id: 1,
          cashback_allowed: false,
        });
      },
    );

    recordStep(
      '04-backup-worldwide-outranks-local-without-a-main-link',
      { fn: 'findBackup', primary: PRIMARY_REQUEST, maxTimeMs: 800 },
      () => resolver().findBackup(PRIMARY_REQUEST, 800),
      () => seedBackupWorld(undefined),
    );

    recordStep(
      '05-backup-passes-a-product-url-on',
      {
        fn: 'findBackup',
        primary: { ...PRIMARY_REQUEST, deeplink: ' https://shop.example/p/1 ' },
        maxTimeMs: 800,
      },
      () =>
        resolver().findBackup(
          { ...PRIMARY_REQUEST, deeplink: ' https://shop.example/p/1 ' },
          800,
        ),
      () => seedBackupWorld(undefined),
    );

    recordStep(
      '06-backup-keeps-the-primary-tracking-link-general',
      {
        fn: 'findBackup',
        primary: {
          ...PRIMARY_REQUEST,
          deeplink: 'https://involve.example/t/7101',
        },
        maxTimeMs: 800,
      },
      () =>
        resolver().findBackup(
          { ...PRIMARY_REQUEST, deeplink: 'https://involve.example/t/7101' },
          800,
        ),
      () => seedBackupWorld(undefined),
    );

    recordStep(
      '07-backup-refused-by-a-flagged-twin-of-the-programme',
      { fn: 'findBackup', primary: PRIMARY_REQUEST, maxTimeMs: 800 },
      () => resolver().findBackup(PRIMARY_REQUEST, 800),
      async () => {
        await seedBackupWorld(undefined);
        await seedOffer({
          _id: oid(FLAG_TWIN),
          source: 'involve',
          offer_id: 7101,
          merchant_id: 99,
          cashback_allowed: false,
        });
      },
    );

    recordStep(
      '08-backup-flag-on-another-network-refuses-nothing',
      { fn: 'findBackup', primary: PRIMARY_REQUEST, maxTimeMs: 800 },
      () => resolver().findBackup(PRIMARY_REQUEST, 800),
      async () => {
        await seedBackupWorld(undefined);
        await seedOffer({
          _id: oid(FLAG_OTHER_NETWORK),
          source: 'optimise',
          offer_id: 7101,
          merchant_id: 99,
          cashback_allowed: false,
        });
      },
    );

    recordStep(
      '09-backup-refused-by-the-programme-a-relinked-primary-wraps',
      { fn: 'findBackup', primary: PRIMARY_REQUEST, maxTimeMs: 800 },
      () => resolver().findBackup(PRIMARY_REQUEST, 800),
      async () => {
        await seedBackupWorld(undefined);
        await offers.collection.updateOne(
          { _id: oid(PRIMARY) },
          { $set: { provider_offer_id: '7190' } },
        );
        await seedOffer({
          _id: oid(FLAG_WRAPPED),
          source: 'involve',
          offer_id: 7190,
          merchant_id: 99,
          cashback_allowed: false,
        });
      },
    );

    recordStep(
      '10-backup-refused-by-a-row-relinked-onto-the-programme',
      { fn: 'findBackup', primary: PRIMARY_REQUEST, maxTimeMs: 800 },
      () => resolver().findBackup(PRIMARY_REQUEST, 800),
      async () => {
        await seedBackupWorld(undefined);
        await seedOffer({
          _id: oid(FLAG_RELINKED),
          source: 'involve',
          offer_id: 7191,
          merchant_id: 99,
          provider_offer_id: 7101,
          cashback_allowed: false,
        });
      },
    );

    recordStep(
      '11-backup-refused-by-a-legacy-flag-without-source',
      { fn: 'findBackup', primary: PRIMARY_REQUEST, maxTimeMs: 800 },
      () => resolver().findBackup(PRIMARY_REQUEST, 800),
      async () => {
        await seedBackupWorld(undefined);
        await seedRawOffer({
          _id: oid(FLAG_LEGACY),
          offer_id: 7101,
          merchant_id: 99,
          cashback_allowed: false,
        });
      },
    );

    recordStep(
      '12-backup-primary-row-missing',
      { fn: 'findBackup', primary: PRIMARY_REQUEST, maxTimeMs: 800 },
      () => resolver().findBackup(PRIMARY_REQUEST, 800),
      async () => {
        await seedBackupWorld(undefined);
        // The primary exists only under another merchant and another network.
        await offers.collection.updateOne(
          { _id: oid(PRIMARY) },
          { $set: { merchant_id: 1 } },
        );
        await brandLink('65e700000000000000000120', 'optimise', 7101);
      },
    );

    recordStep(
      '13-backup-primary-without-a-brand',
      { fn: 'findBackup', primary: PRIMARY_REQUEST, maxTimeMs: 800 },
      () => resolver().findBackup(PRIMARY_REQUEST, 800),
      async () => {
        await seedBackupWorld(undefined);
        await offers.collection.updateOne(
          { _id: oid(PRIMARY) },
          { $unset: { brand_id: '' } },
        );
      },
    );

    recordStep(
      '14-backup-worldwide-primary',
      { fn: 'findBackup', primary: PRIMARY_REQUEST, maxTimeMs: 800 },
      () => resolver().findBackup(PRIMARY_REQUEST, 800),
      async () => {
        await seedBackupWorld(undefined);
        await offers.collection.updateOne(
          { _id: oid(PRIMARY) },
          { $set: { is_global: true } },
        );
      },
    );

    recordStep(
      '15-backup-no-candidate-qualifies',
      { fn: 'findBackup', primary: PRIMARY_REQUEST, maxTimeMs: 800 },
      () => resolver().findBackup(PRIMARY_REQUEST, 800),
      async () => {
        await seedBrand(BRAND);
        await brandLink(PRIMARY, 'involve', 7101, {
          countries_iso: ['TH', 'VN'],
        });
        await brandLink(CAND_WRONG_MARKET, 'optimise', 7112, {
          countries_iso: ['TH'],
        });
        await brandLink(CAND_DISABLED_NETWORK, 'impact', 7113, {
          countries_iso: ['TH', 'VN'],
        });
        await brandLink(CAND_BAD_ID, 'accesstrade', 7114, {
          countries_iso: ['TH', 'VN'],
          merchant_id: 0,
        });
      },
    );

    recordStep(
      '16-backup-reads-at-most-twenty-candidates',
      { fn: 'findBackup', primary: PRIMARY_REQUEST, maxTimeMs: 800 },
      () => resolver().findBackup(PRIMARY_REQUEST, 800),
      async () => {
        await seedBrand(BRAND);
        await brandLink(PRIMARY, 'involve', 7101);
        for (let i = 0; i < 20; i += 1) {
          await brandLink(
            `65e7000000000000000001${(0x30 + i).toString(16)}`,
            'optimise',
            7130 + i,
            { offer_name: `Name ${String(50 - i).padStart(2, '0')}` },
          );
        }
        // The candidate read walks the _id index (its `_id: { $ne }`), so the
        // row with the largest id is the 21st. It has the best name, so a lost
        // limit picks it.
        await brandLink(CAND_LAST_BY_ID, 'accesstrade', 7129, {
          offer_name: 'Aaa first by name',
          countries_iso: ['TH', 'VN'],
        });
      },
    );

    recordStep(
      '17-backup-store-read-fails',
      {
        fn: 'findBackup',
        primary: PRIMARY_REQUEST,
        maxTimeMs: 800,
        store: 'failing view',
      },
      () => resolver(failingOffers).findBackup(PRIMARY_REQUEST, 800),
      () => seedBackupWorld(undefined),
    );

    recordStep(
      '18-backup-decoys-would-outrank-the-only-local-candidate',
      { fn: 'findBackup', primary: PRIMARY_REQUEST, maxTimeMs: 800 },
      () => resolver().findBackup(PRIMARY_REQUEST, 800),
      async () => {
        // Without the main pick and the worldwide link, 'Beta' is the only
        // candidate the read may return; every 'Aaa' decoy sorts before it.
        await seedBackupWorld(undefined);
        await offers.collection.deleteMany({
          _id: { $in: [oid(CAND_MAIN), oid(CAND_WORLD)] },
        });
      },
    );

    // --- tracking: AffiliateTrackingService.mintForUser --------------------

    const MEMBER = '68bf99fed9667685c1637607';
    const OPT_REQUEST = {
      source: 'optimise' as const,
      offer_id: 7201,
      merchant_id: 72010,
      deeplink: 'https://merchant.example/product/1',
    };

    function trackRow(id: string, extra: Record<string, unknown> = {}) {
      return seedOffer({
        _id: oid(id),
        source: 'optimise',
        offer_id: 7201,
        merchant_id: 72010,
        offer_name: 'Tracked',
        preview_url: 'https://merchant.example',
        tracking_link: 'https://tracking.example/c/7201',
        merchant_domains: ['merchant.example'],
        shop_now_url: 'https://merchant.example/sale',
        status: 'approved',
        disabled: false,
        partner_availability: 'available',
        cashback_allowed: true,
        ...extra,
      });
    }

    /** Rows that miss the live read, each on one predicate. */
    async function seedTrackingDecoys() {
      await trackRow(TRACK_OTHER_SOURCE, {
        source: 'accesstrade',
        merchant_domains: ['decoy.example'],
      });
      await trackRow(TRACK_OTHER_MERCHANT, {
        offer_id: 7202,
        merchant_id: 72010,
        merchant_domains: ['decoy.example'],
      });
    }

    recordStep(
      '20-tracking-mints-from-the-live-offer',
      { fn: 'mintForUser', request: OPT_REQUEST },
      () => tracking().mintForUser(OPT_REQUEST, MEMBER),
      async () => {
        await seedTrackingDecoys();
        await trackRow(TRACK_LIVE);
      },
    );

    recordStep(
      '21-tracking-involve-legacy-row-without-source',
      {
        fn: 'mintForUser',
        request: { ...OPT_REQUEST, source: 'involve', deeplink: '' },
      },
      () =>
        tracking().mintForUser(
          { ...OPT_REQUEST, source: 'involve', deeplink: '' },
          MEMBER,
        ),
      async () => {
        await seedRawOffer({
          _id: oid(TRACK_LEGACY),
          offer_id: 7201,
          merchant_id: 72010,
          tracking_link: 'https://invl.me/aff_m?offer_id=7201',
          merchant_domains: ['merchant.example'],
        });
      },
    );

    recordStep(
      '22-tracking-disabled-offer-answers-not-active',
      { fn: 'mintForUser', request: OPT_REQUEST },
      () => tracking().mintForUser(OPT_REQUEST, MEMBER),
      () => trackRow(TRACK_DISABLED, { disabled: true }),
    );

    recordStep(
      '23-tracking-unavailable-offer-answers-not-active',
      { fn: 'mintForUser', request: OPT_REQUEST },
      () => tracking().mintForUser(OPT_REQUEST, MEMBER),
      () =>
        trackRow(TRACK_UNAVAILABLE, { partner_availability: 'unavailable' }),
    );

    recordStep(
      '28-tracking-pending-review-offer-answers-not-active',
      { fn: 'mintForUser', request: OPT_REQUEST },
      () => tracking().mintForUser(OPT_REQUEST, MEMBER),
      () => trackRow(TRACK_PENDING, { status: 'pending_review' }),
    );

    recordStep(
      '29-tracking-offer-without-cashback-answers-not-active',
      { fn: 'mintForUser', request: OPT_REQUEST },
      () => tracking().mintForUser(OPT_REQUEST, MEMBER),
      () => trackRow(TRACK_NO_CASHBACK, { cashback_allowed: false }),
    );

    recordStep(
      '24-tracking-manual-offer-has-no-partner-to-mint-from',
      { fn: 'mintForUser', request: OPT_REQUEST },
      () => tracking().mintForUser(OPT_REQUEST, MEMBER),
      () => trackRow(TRACK_MANUAL, { source: 'manual', sync_mode: 'manual' }),
    );

    recordStep(
      '25-tracking-offer-absent',
      { fn: 'mintForUser', request: OPT_REQUEST },
      () => tracking().mintForUser(OPT_REQUEST, MEMBER),
      () =>
        trackRow(TRACK_OTHER_MERCHANT, { offer_id: 7201, merchant_id: 72011 }),
    );

    recordStep(
      '26-tracking-row-on-another-network-answers-not-active',
      { fn: 'mintForUser', request: OPT_REQUEST },
      () => tracking().mintForUser(OPT_REQUEST, MEMBER),
      () => trackRow(TRACK_OTHER_SOURCE, { source: 'accesstrade' }),
    );

    recordStep(
      '27-tracking-store-read-fails',
      { fn: 'mintForUser', request: OPT_REQUEST, store: 'failing view' },
      () => tracking(failingOffers).mintForUser(OPT_REQUEST, MEMBER),
      () => trackRow(TRACK_LIVE),
    );

    // --- auto-return: CatalogueAutoReturnService ---------------------------

    function hiddenRow(
      id: string,
      offerId: number,
      extra: Record<string, unknown> = {},
    ) {
      return seedOffer({
        _id: oid(id),
        source: 'involve',
        offer_id: offerId,
        merchant_id: offerId * 10,
        offer_name: `Hidden ${offerId}`,
        tracking_link: `https://invl.me/aff_m?offer_id=${offerId}`,
        commission_store: 2.8,
        cashback_allowed: true,
        status: 'approved',
        disabled: false,
        partner_availability: 'unavailable',
        partner_hidden_reason: 'partner_dropped',
        partner_hidden_at: new Date('2026-11-20T00:00:00Z'),
        partner_hidden_by_type: 'system',
        partner_hidden_by_id: 'catalogue-sync:involve',
        partner_hidden_by_label: 'Involve catalogue sync',
        partner_hidden_was_live: true,
        ...extra,
      });
    }

    const RETURN_FEED = [
      { offer_id: 7301 },
      { offer_id: 7302 },
      { offer_id: 7303 },
      { offer_id: 7304 },
      { offer_id: 7305 },
      { offer_id: 7306 },
      { offer_id: 7308 },
      { offer_id: 7309 },
      { offer_id: 7310 },
      { offer_id: 7311 },
      { offer_id: 'not a number' },
      { offer_id: 7301 },
    ];

    /** Rows the candidate read must leave out, each on one predicate. */
    async function seedReturnDecoys() {
      await hiddenRow(RET_DECOY_NO_REASON, 7303, {
        partner_hidden_reason: null,
      });
      await hiddenRow(RET_DECOY_DISABLED, 7304, { disabled: true });
      await hiddenRow(RET_DECOY_OPTIMISE, 7305, { source: 'optimise' });
      await hiddenRow(RET_DECOY_AVAILABLE, 7306, {
        partner_availability: 'available',
      });
      await hiddenRow(RET_DECOY_NOT_IN_FEED, 7307);
      await hiddenRow(RET_DECOY_CIRCUIT_OPEN, 7308, {
        partner_hidden_reason: 'mint_failures',
        consecutive_mint_failures: 10,
        mint_circuit_last_failure_at: new Date(Date.now() - 60 * 60 * 1000),
      });
      await hiddenRow(RET_DECOY_PENDING, 7309, { status: 'pending_review' });
      await hiddenRow(RET_DECOY_NO_CASHBACK, 7310, { cashback_allowed: false });
      await hiddenRow(RET_DECOY_NO_LINK, 7311, { tracking_link: null });
      await hiddenRow(RET_REJECTED, 7312, {
        status: 'rejected',
        provider_offer_id: 7301,
      });
    }

    function on(...keys: string[]) {
      for (const key of keys) process.env[key] = '1';
    }

    recordStep(
      '30-auto-return-involve-brings-a-relisted-programme-back',
      { fn: 'returnRelistedInvolve', feed: RETURN_FEED },
      () => autoReturn().returnRelistedInvolve(RETURN_FEED),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        await seedReturnDecoys();
        await hiddenRow(RET, 7301);
      },
    );

    recordStep(
      '31-auto-return-finds-a-row-relinked-onto-a-listed-programme',
      { fn: 'returnRelistedInvolve', feed: [{ offer_id: 7301 }] },
      () => autoReturn().returnRelistedInvolve([{ offer_id: 7301 }]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        await hiddenRow(RET_RELINKED, 7399, {
          provider_offer_id: 7301,
          partner_hidden_reason: 'link_paused',
        });
      },
    );

    recordStep(
      '32-auto-return-half-open-circuit-comes-back',
      { fn: 'returnRelistedInvolve', feed: [{ offer_id: 7313 }] },
      () => autoReturn().returnRelistedInvolve([{ offer_id: 7313 }]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        // Past the threshold, but the cooldown has passed since the last failure.
        await hiddenRow(RET_HALF_OPEN, 7313, {
          partner_hidden_reason: 'mint_failures',
          consecutive_mint_failures: 12,
          mint_circuit_last_failure_at: new Date(
            Date.now() - 7 * 60 * 60 * 1000,
          ),
        });
      },
    );

    recordStep(
      '46-auto-return-legacy-row-without-source-comes-back',
      { fn: 'returnRelistedInvolve', feed: [{ offer_id: 7314 }] },
      () => autoReturn().returnRelistedInvolve([{ offer_id: 7314 }]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        // No source, no cashback answer and no mint count: each is matched as
        // a missing field.
        await seedRawOffer({
          _id: oid(RET_LEGACY),
          offer_id: 7314,
          offer_name: 'Hidden legacy',
          tracking_link: 'https://invl.me/aff_m?offer_id=7314',
          commission_store: 2,
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          partner_hidden_reason: 'partner_dropped',
        });
      },
    );

    recordStep(
      '33-auto-return-optimise-leaves-mint-failures-and-involve-rows',
      {
        fn: 'returnRelistedOptimise',
        feed: [{ offer_id: 7315 }, { offer_id: 7316 }, { offer_id: 7317 }],
      },
      () =>
        autoReturn().returnRelistedOptimise([
          { offer_id: 7315 },
          { offer_id: 7316 },
          { offer_id: 7317 },
        ]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        await hiddenRow(RET_OPT, 7315, {
          source: 'optimise',
          tracking_link: 'https://track.optimisemedia.example/c/7315',
        });
        await hiddenRow(RET_OPT_MINT, 7316, {
          source: 'optimise',
          partner_hidden_reason: 'mint_failures',
        });
        await hiddenRow(RET_OPT_INVOLVE, 7317);
      },
    );

    recordStep(
      '34-auto-return-report-only-writes-nothing',
      { fn: 'returnRelistedInvolve', feed: [{ offer_id: 7301 }] },
      () => autoReturn().returnRelistedInvolve([{ offer_id: 7301 }]),
      async () => {
        on('TRACKING_LIVENESS_PROBES_ENABLED');
        await hiddenRow(RET, 7301);
      },
    );

    recordStep(
      '35-auto-return-link-check-off-keeps-in-sort-order',
      {
        fn: 'returnRelistedInvolve',
        feed: [{ offer_id: 7318 }, { offer_id: 7319 }, { offer_id: 7320 }],
      },
      () =>
        autoReturn().returnRelistedInvolve([
          { offer_id: 7318 },
          { offer_id: 7319 },
          { offer_id: 7320 },
        ]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED');
        // Only the literal `false` turns the link check off.
        process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
        // Stored newest probe first: the read must sort them oldest first,
        // a row never probed before all, ids breaking ties.
        await hiddenRow(RET_NEW_PROBE, 7318, {
          tracking_hop_probed_at: new Date('2026-12-04T00:00:00Z'),
        });
        await hiddenRow(RET_OLD_PROBE, 7319, {
          tracking_hop_probed_at: new Date('2026-11-01T00:00:00Z'),
        });
        await hiddenRow(RET_NEVER_PROBED, 7320);
      },
    );

    recordStep(
      '36-auto-return-link-not-shop-saves-the-check',
      { fn: 'returnRelistedInvolve', feed: [{ offer_id: 7301 }] },
      () => autoReturn().returnRelistedInvolve([{ offer_id: 7301 }]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        await hiddenRow(RET, 7301);
        involveProbe.mockImplementation(async (url: string) => {
          probeCalls.push({ network: 'involve', url });
          return PAUSED_HOP;
        });
      },
    );

    recordStep(
      '37-auto-return-member-rate-missing-saves-the-check',
      { fn: 'returnRelistedInvolve', feed: [{ offer_id: 7301 }] },
      () => autoReturn().returnRelistedInvolve([{ offer_id: 7301 }]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        await hiddenRow(RET, 7301, { commission_store: null });
      },
    );

    recordStep(
      '47-auto-return-rules-refusal-saves-the-check',
      { fn: 'returnRelistedInvolve', feed: [{ offer_id: 7302 }] },
      () => autoReturn().returnRelistedInvolve([{ offer_id: 7302 }]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        await hiddenRow(RET_RELINKED, 7302);
        rulesAnswers.set(RET_RELINKED, {
          pass: false,
          code: 'PROGRAMME_RULES_PROHIBIT_CASHBACK',
        });
      },
    );

    recordStep(
      '38-auto-return-row-changed-meanwhile',
      { fn: 'returnRelistedInvolve', feed: [{ offer_id: 7301 }] },
      () => autoReturn().returnRelistedInvolve([{ offer_id: 7301 }]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        await hiddenRow(RET, 7301);
        // A rival saves another reason while the rules gate runs.
        rulesHook = async (id) => {
          await reader
            .collection('offers')
            .updateOne(
              { _id: oid(id) },
              { $set: { partner_hidden_reason: 'link_paused' } },
            );
        };
      },
    );

    recordStep(
      '39-auto-return-circuit-reopened-during-the-check',
      { fn: 'returnRelistedInvolve', feed: [{ offer_id: 7301 }] },
      () => autoReturn().returnRelistedInvolve([{ offer_id: 7301 }]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        await hiddenRow(RET, 7301);
        rulesHook = async (id) => {
          await reader.collection('offers').updateOne(
            { _id: oid(id) },
            {
              $set: {
                consecutive_mint_failures: 10,
                mint_circuit_last_failure_at: new Date(Date.now() - 60_000),
              },
            },
          );
        };
      },
    );

    recordStep(
      '40-auto-return-write-reply-lost-after-it-landed',
      { fn: 'returnRelistedInvolve', feed: [{ offer_id: 7301 }] },
      () => autoReturn().returnRelistedInvolve([{ offer_id: 7301 }]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        await hiddenRow(RET, 7301);
        spies.push(
          jest.spyOn(offers, 'updateOne').mockImplementationOnce(((
            ...args: unknown[]
          ) =>
            (realUpdateOne as unknown as (...a: unknown[]) => Promise<unknown>)(
              ...args,
            ).then(() => {
              throw new Error('connection reset after the write');
            })) as never),
        );
      },
    );

    recordStep(
      '41-auto-return-write-failed-and-did-not-land',
      { fn: 'returnRelistedInvolve', feed: [{ offer_id: 7301 }] },
      () => autoReturn().returnRelistedInvolve([{ offer_id: 7301 }]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        await hiddenRow(RET, 7301);
        spies.push(
          jest
            .spyOn(offers, 'updateOne')
            .mockImplementationOnce((() =>
              Promise.reject(
                new Error('write refused before sending'),
              )) as never),
        );
      },
    );

    recordStep(
      '42-auto-return-landed-check-ignores-an-earlier-runs-stamp',
      { fn: 'returnRelistedInvolve', feed: [{ offer_id: 7301 }] },
      () => autoReturn().returnRelistedInvolve([{ offer_id: 7301 }]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        await hiddenRow(RET, 7301);
        // A rival returned it under the same actor at another time.
        spies.push(
          jest.spyOn(offers, 'updateOne').mockImplementationOnce((async () => {
            await reader.collection('offers').updateOne(
              { _id: oid(RET) },
              {
                $set: {
                  partner_availability: 'available',
                  tracking_liveness_applied_by_id:
                    'catalogue-auto-return:involve',
                  tracking_liveness_applied_at: new Date(
                    '2026-12-01T00:00:00Z',
                  ),
                },
              },
            );
            throw new Error('write refused before sending');
          }) as never),
        );
      },
    );

    recordStep(
      '43-auto-return-saving-the-check-fails',
      { fn: 'returnRelistedInvolve', feed: [{ offer_id: 7301 }] },
      () => autoReturn().returnRelistedInvolve([{ offer_id: 7301 }]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        await hiddenRow(RET, 7301);
        involveProbe.mockImplementation(async (url: string) => {
          probeCalls.push({ network: 'involve', url });
          return PAUSED_HOP;
        });
        spies.push(
          jest
            .spyOn(offers, 'updateOne')
            .mockImplementationOnce((() =>
              Promise.reject(
                new Error('write refused before sending'),
              )) as never),
        );
      },
    );

    recordStep(
      '44-auto-return-candidate-read-fails',
      {
        fn: 'returnRelistedInvolve',
        feed: [{ offer_id: 7301 }],
        store: 'failing view',
      },
      () =>
        autoReturn(failingOffers).returnRelistedInvolve([{ offer_id: 7301 }]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        await hiddenRow(RET, 7301);
      },
    );

    recordStep(
      '45-auto-return-empty-feed-reads-nothing',
      {
        fn: 'returnRelistedInvolve',
        feed: [{ offer_id: 0 }, { offer_id: -3 }, {}],
      },
      () =>
        autoReturn().returnRelistedInvolve([
          { offer_id: 0 },
          { offer_id: -3 },
          {},
        ]),
      async () => {
        on('CATALOGUE_AUTO_RETURN_ENABLED', 'TRACKING_LIVENESS_PROBES_ENABLED');
        await hiddenRow(RET, 7301);
      },
    );

    // --- auto-live: ProgrammeAutoLiveService.goLiveApprovedInvolve ---------

    function waitingRow(
      id: string,
      offerId: number,
      extra: Record<string, unknown> = {},
    ) {
      return seedOffer({
        _id: oid(id),
        source: 'involve',
        sync_mode: 'managed',
        status: 'pending_review',
        disabled: true,
        offer_id: offerId,
        merchant_id: offerId * 10,
        offer_name: `Waiting ${offerId}`,
        brand_id: oid(BRAND),
        cashback_allowed: true,
        partner_availability: 'available',
        tracking_link: `https://invl.me/aff_m?offer_id=${offerId}`,
        commission_store: 3,
        ...extra,
      });
    }

    function feedRow(offerId: number, extra: Record<string, unknown> = {}) {
      return {
        offer_id: offerId,
        application_status: 'approved',
        offer_status: 'active',
        description: CLEAN_TERMS,
        ...extra,
      };
    }

    const LIVE_FEED = [7401, 7402, 7403, 7404, 7405, 7406, 7407, 7413].map(
      (id) => feedRow(id),
    );

    async function seedLiveWorld() {
      await seedBrand(BRAND, { logo: LOGO });
      await seedBrand(BRAND_OTHER, { logo: LOGO });
      // Stored with the larger id first: the read sorts by _id.
      await waitingRow(LIVE_B, 7402);
      await waitingRow(LIVE_A, 7401);
      await waitingRow(LIVE_DECOY_REVIEWED, 7403, {
        reviewed_at: new Date('2026-11-30T00:00:00Z'),
      });
      await waitingRow(LIVE_DECOY_OPTIMISE, 7404, { source: 'optimise' });
      await waitingRow(LIVE_DECOY_MANUAL_SYNC, 7405, { sync_mode: 'manual' });
      await waitingRow(LIVE_DECOY_APPROVED, 7406, { status: 'approved' });
      await waitingRow(LIVE_DECOY_ENABLED, 7407, { disabled: false });
      await waitingRow(LIVE_DECOY_NOT_IN_FEED, 7408);
      // `reviewed_at: null` matches a missing field and a stored null alike.
      await seedRawOffer({
        _id: oid(LIVE_LEGACY_SOURCE),
        source: 'involve',
        sync_mode: 'managed',
        status: 'pending_review',
        disabled: true,
        reviewed_at: null,
        offer_id: 7413,
        offer_name: 'Waiting stored null',
        brand_id: oid(BRAND_OTHER),
        cashback_allowed: true,
        partner_availability: 'available',
        tracking_link: 'https://invl.me/aff_m?offer_id=7413',
        commission_store: 3,
      });
    }

    recordStep(
      '50-auto-live-apply-takes-waiting-programmes-live',
      { fn: 'goLiveApprovedInvolve', mode: '1', feed: LIVE_FEED },
      () => autoLive().goLiveApprovedInvolve(LIVE_FEED),
      async () => {
        process.env.PROGRAMME_AUTO_LIVE_ENABLED = '1';
        await seedLiveWorld();
        rulesAnswers.set(LIVE_B, { pass: true, viaPartnerTerms: true });
      },
    );

    recordStep(
      '51-auto-live-dry-run-writes-nothing',
      { fn: 'goLiveApprovedInvolve', mode: 'dry-run', feed: LIVE_FEED },
      () => autoLive().goLiveApprovedInvolve(LIVE_FEED),
      async () => {
        process.env.PROGRAMME_AUTO_LIVE_ENABLED = 'dry-run';
        await seedLiveWorld();
      },
    );

    recordStep(
      '52-auto-live-off-reads-nothing',
      { fn: 'goLiveApprovedInvolve', mode: 'unset', feed: LIVE_FEED },
      () => autoLive().goLiveApprovedInvolve(LIVE_FEED),
      () => seedLiveWorld(),
    );

    recordStep(
      '53-auto-live-brand-off-missing-or-without-logo',
      {
        fn: 'goLiveApprovedInvolve',
        mode: '1',
        feed: [7409, 7410, 7411, 7412].map((id) => feedRow(id)),
      },
      () =>
        autoLive().goLiveApprovedInvolve(
          [7409, 7410, 7411, 7412].map((id) => feedRow(id)),
        ),
      async () => {
        process.env.PROGRAMME_AUTO_LIVE_ENABLED = '1';
        await seedBrand(BRAND_OFF, { logo: LOGO, disabled: true });
        await seedBrand(BRAND_NO_LOGO, {
          logo: 'https://cdn.partner.example/logo.png',
        });
        await waitingRow(LIVE_BRAND_OFF, 7409, { brand_id: oid(BRAND_OFF) });
        await waitingRow(LIVE_BRAND_NO_LOGO, 7410, {
          brand_id: oid(BRAND_NO_LOGO),
        });
        await waitingRow(LIVE_BRAND_ABSENT, 7411, {
          brand_id: oid(BRAND_ABSENT),
        });
        await waitingRow(LIVE_NO_BRAND, 7412, { brand_id: null });
      },
    );

    recordStep(
      '54-auto-live-no-brand-id-skips-the-brand-read',
      { fn: 'goLiveApprovedInvolve', mode: '1', feed: [feedRow(7412)] },
      () => autoLive().goLiveApprovedInvolve([feedRow(7412)]),
      async () => {
        process.env.PROGRAMME_AUTO_LIVE_ENABLED = '1';
        await waitingRow(LIVE_NO_BRAND, 7412, { brand_id: null });
      },
    );

    recordStep(
      '55-auto-live-gates-before-the-write',
      {
        fn: 'goLiveApprovedInvolve',
        mode: '1',
        feed: [
          feedRow(7401, { application_status: 'pending' }),
          feedRow(7402, {
            description: 'Prohibited Promotion Methods: Cashback',
          }),
        ],
      },
      () =>
        autoLive().goLiveApprovedInvolve([
          feedRow(7401, { application_status: 'pending' }),
          feedRow(7402, {
            description: 'Prohibited Promotion Methods: Cashback',
          }),
        ]),
      async () => {
        process.env.PROGRAMME_AUTO_LIVE_ENABLED = '1';
        await seedBrand(BRAND, { logo: LOGO });
        await waitingRow(LIVE_A, 7401);
        await waitingRow(LIVE_B, 7402);
      },
    );

    recordStep(
      '56-auto-live-person-decision-and-rules-refusal',
      {
        fn: 'goLiveApprovedInvolve',
        mode: '1',
        feed: [feedRow(7401), feedRow(7402)],
      },
      () => autoLive().goLiveApprovedInvolve([feedRow(7401), feedRow(7402)]),
      async () => {
        process.env.PROGRAMME_AUTO_LIVE_ENABLED = '1';
        await seedBrand(BRAND, { logo: LOGO });
        await waitingRow(LIVE_A, 7401);
        await waitingRow(LIVE_B, 7402);
        historyTotals.set(LIVE_A, 1);
        rulesAnswers.set(LIVE_B, {
          pass: false,
          code: 'PROGRAMME_RULES_MISSING',
        });
      },
    );

    recordStep(
      '57-auto-live-row-reviewed-meanwhile',
      { fn: 'goLiveApprovedInvolve', mode: '1', feed: [feedRow(7401)] },
      () => autoLive().goLiveApprovedInvolve([feedRow(7401)]),
      async () => {
        process.env.PROGRAMME_AUTO_LIVE_ENABLED = '1';
        await seedBrand(BRAND, { logo: LOGO });
        await waitingRow(LIVE_A, 7401);
        // A person reviews it while the rules gate runs.
        rulesHook = async (id) => {
          await reader
            .collection('offers')
            .updateOne(
              { _id: oid(id) },
              { $set: { reviewed_at: new Date('2026-12-05T03:57:00Z') } },
            );
        };
      },
    );

    recordStep(
      '58-auto-live-write-fails',
      { fn: 'goLiveApprovedInvolve', mode: '1', feed: [feedRow(7401)] },
      () => autoLive().goLiveApprovedInvolve([feedRow(7401)]),
      async () => {
        process.env.PROGRAMME_AUTO_LIVE_ENABLED = '1';
        await seedBrand(BRAND, { logo: LOGO });
        await waitingRow(LIVE_A, 7401);
        spies.push(
          jest
            .spyOn(offers, 'updateOne')
            .mockImplementationOnce((() =>
              Promise.reject(
                new Error('write refused before sending'),
              )) as never),
        );
      },
    );

    recordStep(
      '59-auto-live-waiting-read-fails',
      {
        fn: 'goLiveApprovedInvolve',
        mode: '1',
        feed: [feedRow(7401)],
        store: 'failing view',
      },
      () => autoLive(failingOffers).goLiveApprovedInvolve([feedRow(7401)]),
      async () => {
        process.env.PROGRAMME_AUTO_LIVE_ENABLED = '1';
        await seedBrand(BRAND, { logo: LOGO });
        await waitingRow(LIVE_A, 7401);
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
    const response =
      error &&
      typeof (error as { getResponse?: unknown }).getResponse === 'function'
        ? (error as { getResponse: () => unknown }).getResponse()
        : undefined;
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? error.message : String(error),
      ...(response === undefined ? {} : { response }),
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
      for (const level of ['log', 'warn', 'error', 'debug'] as const) {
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
