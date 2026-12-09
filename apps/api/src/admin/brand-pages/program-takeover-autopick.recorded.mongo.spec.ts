import path from 'node:path';

import { Module } from '@nestjs/common';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import mongoose, { type Connection, type Types } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  wireTexts,
  withEnv,
} from 'src/admin/activity/testing/activity-recording-kit';
import { AdminService } from 'src/admin/admin.service';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { MediaModule } from 'src/media/media.module';
import { Coupon, CouponSchema } from 'src/offer/schemas/coupon.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { CategoryIntegrityModule } from 'src/policy/category-integrity.module';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { callLog } from 'src/test-support/recorded-response';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import {
  StoredMediaStandInModule,
  brandId,
  brandRow,
  offerId,
  offerRow,
  replaceRows,
} from '../brand-grouping/testing/brand-recording-rows';
import {
  fixedId,
  pinObjectIds,
  rowChanges,
  type Row,
} from '../brand-grouping/testing/recorded-effects';
import {
  atTheSeam,
  setStepClock,
  type Around,
} from '../brand-grouping/testing/recording-kit';
import { BRAND_PAGES_PORT_PROVIDER } from './brand-pages.mongo.adapter';
import { BrandPagesService } from './brand-pages.service';
import { MainLinkAutoPickCron } from './main-link-auto-pick.cron';
import {
  ProgramTakeoverService,
  TAKEOVER_ACTION,
  type TakeoverEvent,
} from './program-takeover';

/**
 * #6402 Part 40b: what `ProgramTakeoverService` (`check`, `heard`, `sweep`)
 * and `MainLinkAutoPickCron` (`pickAll`, `run`) return, write, log and send to
 * MongoDB, recorded on `origin/main` before their 8 model calls moved behind
 * `BrandPagesPort`, then replayed unchanged on the PR's moved code.
 *
 * The test module wires the real `BrandPagesService`, `BRAND_PAGES_PORT_PROVIDER`,
 * `ProgramTakeoverService`, `MainLinkAutoPickCron`, `AdminActivityService`,
 * `AdminScopeModule` and `CategoryIntegrityModule` (with the `MediaModule`
 * stand-in and an `AdminService` stand-in that records Top Brands calls), so it
 * boots both before and after the Part 40b move without changing a line.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const DIR = path.join(
  __dirname,
  '../../test-support/recorded/admin-brand-pages-takeover',
);

const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const ORDER_SET_AT = new Date('2026-11-10T05:00:00.000Z');
const LATER_SET_AT = new Date('2026-11-12T05:00:00.000Z');
const hex = (id: Types.ObjectId) => id.toHexString();

const topBrandCalls = callLog();
const adminServiceStandIn = {
  updateOffer: async (
    id: string,
    patch: Record<string, unknown>,
    access: { scope?: { kind?: string }; countrySet?: unknown },
  ) => {
    topBrandCalls.record({
      offer_id: id,
      patch,
      scope: access?.scope?.kind ?? null,
      country_set: access?.countrySet ?? null,
    });
    return undefined;
  },
};

@Module({
  imports: [
    AdminScopeModule,
    CategoryIntegrityModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: Brand.name, schema: BrandSchema },
      { name: Coupon.name, schema: CouponSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  providers: [
    BrandPagesService,
    BRAND_PAGES_PORT_PROVIDER,
    ProgramTakeoverService,
    MainLinkAutoPickCron,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    { provide: AdminService, useValue: adminServiceStandIn },
  ],
})
class TakeoverAutoPickRecordedModule {}

const SH = 1; // Synthetic Shopee
const LA = 2; // Synthetic Lazada
const GR = 3; // Synthetic Grab
const AG = 4; // Synthetic Agoda
const TW = 5; // Synthetic Twin (stale twin brand)
const EM = 6; // Synthetic Empty (empty program_orders)
const AB = 7; // Synthetic Absent (no program_orders)

const APP = 1;
const CPS = 2;
const KOL = 3;
const SG_APP = 4;
const LA_INV = 5;
const LA_AT = 6;
const GR_OPT_1 = 7;
const GR_OPT_2 = 8;
const AG_1 = 9;

const scrub = (text: string): string =>
  text.replace(/recorded_[a-z0-9_]+_\d+_\d+/g, '<database>');

const link = (n: number, row: Row = {}): Row => {
  const out = offerRow(n, {
    source: 'involve',
    offer_id: 9500 + n,
    offer_name: `Synthetic Link ${n}`,
    countries_iso: ['TH'],
    commission_store: 5,
    cashback_allowed: true,
    partner_last_sync_state: 'succeeded',
    validation_terms: 60,
    payment_terms: 45,
    ...row,
  });
  for (const key of Object.keys(out)) {
    if (out[key] === undefined) delete out[key];
  }
  return out;
};

const orderEntry = (
  country: string,
  offers: number[],
  inUse: number | null | undefined,
  extra: Row = {},
): Row => {
  const entry: Row = {
    country,
    offer_ids: offers.map((n) => offerId(n)),
    set_by: 'synthetic-admin@example.invalid',
    set_at: ORDER_SET_AT,
    ...extra,
  };
  if (inUse !== undefined) {
    entry.in_use_offer_id = inUse === null ? null : offerId(inUse);
  }
  for (const key of Object.keys(entry)) {
    if (entry[key] === undefined) delete entry[key];
  }
  return entry;
};

const pageBrand = (n: number, name: string, row: Row = {}): Row =>
  brandRow(n, name, {
    brand_slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    ...row,
  });

function baseOffers(): Row[] {
  return [
    link(APP, {
      brand_id: brandId(SH),
      offer_name: 'Shopee TH - App',
      commission_store: 3.5,
    }),
    link(CPS, {
      brand_id: brandId(SH),
      offer_name: 'Shopee TH - CPS',
      commission_store: 15,
    }),
    link(KOL, {
      brand_id: brandId(SH),
      offer_name: 'Shopee TH - KOL',
      commission_store: 12,
    }),
    link(SG_APP, {
      brand_id: brandId(SH),
      offer_name: 'Shopee SG - App',
      countries_iso: ['SG'],
      commission_store: 4,
    }),
  ];
}

function baseBrands(): Row[] {
  return [
    pageBrand(TW, 'Synthetic Twin', {
      program_orders: [orderEntry('TH', [APP, CPS, KOL], APP)],
    }),
    pageBrand(SH, 'Synthetic Shopee', {
      program_orders: [orderEntry('TH', [APP, CPS, KOL], APP)],
    }),
  ];
}

async function outcome(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const returned = await run();
    return { returned: returned === undefined ? null : returned };
  } catch (error) {
    const err = error as { name?: unknown; code?: unknown; message?: unknown };
    return {
      threw: typeof err.name === 'string' ? err.name : typeof error,
      code: typeof err.code === 'number' ? err.code : null,
      message: scrub(String(err.message ?? error)),
    };
  }
}

describeLocalMongo(
  'program takeover & main-link auto-pick cron, recorded (#6402 Part 40b)',
  () => {
    jest.setTimeout(180_000);
    const database = `recorded_brand_pages_takeover_${process.pid}_${Date.now()}`;
    let moduleRef: TestingModule | undefined;
    let connection: Connection;
    let side: Connection;
    let takeover: ProgramTakeoverService;
    let cron: MainLinkAutoPickCron;

    const conn = () => connection;
    const collectionOf = (model: string) =>
      connection.model(model).collection.collectionName;
    const collections = () => [
      collectionOf(Offer.name),
      collectionOf(Brand.name),
      collectionOf(Coupon.name),
      collectionOf(FeeRate.name),
      collectionOf(AdminActivityEvent.name),
    ];

    const replay = recordedServiceCalls(DIR, {
      effects: {
        wire: wireTexts(conn, collections),
        rows: rowChanges(() => side, collections),
        topBrands: topBrandCalls.source,
        logs: everyLogEffect(),
      },
    });

    beforeAll(async () => {
      jest.useFakeTimers({
        now: STEP_BASE,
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
      moduleRef = await Test.createTestingModule({
        imports: [
          MongooseModule.forRoot(
            localMongoDatabaseUri(baseMongoUri!, database),
            { retryAttempts: 0, monitorCommands: true },
          ),
          TakeoverAutoPickRecordedModule,
        ],
      })
        .overrideModule(MediaModule)
        .useModule(StoredMediaStandInModule)
        .compile();
      await moduleRef.init();
      connection = moduleRef.get<Connection>(getConnectionToken());
      await Promise.all(
        Object.values(connection.models).map((model) => model.init()),
      );
      takeover = moduleRef.get(ProgramTakeoverService);
      cron = moduleRef.get(MainLinkAutoPickCron);
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection.db.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      pinObjectIds();
    }, 70_000);

    afterAll(async () => {
      jest.restoreAllMocks();
      jest.useRealTimers();
      await connection?.dropDatabase().catch(() => undefined);
      await side?.close();
      await moduleRef?.close();
      checkEveryStepReplayed(replay.unreplayed(), DIR, jestRunFilter());
    }, 40_000);

    type World = {
      offers?: Row[];
      brands?: Row[];
      coupons?: Row[];
      fee?: Row[];
      activity?: Row[];
    };

    const patchById = (base: Row[], extra: Row[] = []) => {
      const ids = new Set(extra.map((row) => String(row._id)));
      return [...base.filter((row) => !ids.has(String(row._id))), ...extra];
    };

    async function seedWorld(name: string, world: World = {}): Promise<void> {
      await replaceRows(
        side,
        collectionOf(Offer.name),
        world.offers ?? baseOffers(),
      );
      await replaceRows(
        side,
        collectionOf(Brand.name),
        world.brands ?? baseBrands(),
      );
      await replaceRows(side, collectionOf(Coupon.name), world.coupons ?? []);
      await replaceRows(side, collectionOf(FeeRate.name), world.fee ?? []);
      await replaceRows(
        side,
        collectionOf(AdminActivityEvent.name),
        world.activity ?? [],
      );
      pinObjectIds();
      setStepClock(name, STEP_BASE);
    }

    async function runStep(
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      opts: { world?: World; around?: Around } = {},
    ): Promise<void> {
      const execute = () =>
        replay(
          name,
          call,
          () => outcome(run),
          () => seedWorld(name, opts.world),
        );
      await (opts.around ? opts.around(execute) : execute());
    }

    const withOffers = (...extra: Row[]): World => ({
      offers: patchById(baseOffers(), extra),
    });
    const withBrands = (...extra: Row[]): World => ({
      brands: patchById(baseBrands(), extra),
    });

    const raceWith =
      (competitor: () => Promise<unknown>): Around =>
      (go) =>
        atTheSeam(connection.model(Brand.name), 'updateOne', competitor, go);

    // -----------------------------------------------------------------------
    // ProgramTakeoverService.check
    // -----------------------------------------------------------------------

    describe('check', () => {
      it('01-check-paused-by-partner', () =>
        runStep(
          '01-check-paused-by-partner',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
          {
            world: withOffers(
              link(APP, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - App',
                partner_availability: 'unavailable',
                partner_hidden_reason: 'link_paused',
              }),
            ),
          },
        ));

      it('02-check-taps-failing-hidden-by-circuit', () =>
        runStep(
          '02-check-taps-failing-hidden-by-circuit',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
          {
            world: withOffers(
              link(APP, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - App',
                partner_availability: 'unavailable',
                partner_hidden_reason: 'mint_failures',
                consecutive_mint_failures: 10,
              }),
            ),
          },
        ));

      it('03-check-taps-failing-circuit-open-still-live', () =>
        runStep(
          '03-check-taps-failing-circuit-open-still-live',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
          {
            world: withOffers(
              link(APP, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - App',
                consecutive_mint_failures: 10,
                mint_circuit_last_failure_at: new Date(
                  STEP_BASE.getTime() - 60 * 60 * 1000,
                ),
              }),
            ),
          },
        ));

      it('04-check-taps-failing-and-second-paused-names-both', () =>
        runStep(
          '04-check-taps-failing-and-second-paused-names-both',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
          {
            world: withOffers(
              link(APP, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - App',
                consecutive_mint_failures: 10,
                mint_circuit_last_failure_at: new Date(
                  STEP_BASE.getTime() - 60 * 60 * 1000,
                ),
              }),
              link(CPS, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - CPS',
                partner_availability: 'unavailable',
                partner_hidden_reason: 'link_paused',
              }),
            ),
          },
        ));

      it('05-check-switched-off-and-unanswered-names-both', () =>
        runStep(
          '05-check-switched-off-and-unanswered-names-both',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
          {
            world: withOffers(
              link(APP, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - App',
                disabled: true,
              }),
              link(CPS, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - CPS',
                cashback_allowed: null,
              }),
            ),
          },
        ));

      it('06-check-cashback-not-allowed', () =>
        runStep(
          '06-check-cashback-not-allowed',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
          {
            world: withOffers(
              link(APP, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - App',
                cashback_allowed: false,
              }),
            ),
          },
        ));

      it('07-check-rejected-and-waiting-for-review', () =>
        runStep(
          '07-check-rejected-and-waiting-for-review',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
          {
            world: withOffers(
              link(APP, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - App',
                status: 'rejected',
              }),
              link(CPS, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - CPS',
                status: 'pending_review',
              }),
            ),
          },
        ));

      it('08-check-no-program-left-to-take-over', () =>
        runStep(
          '08-check-no-program-left-to-take-over',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
          {
            world: withOffers(
              link(APP, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - App',
                cashback_allowed: false,
              }),
              link(CPS, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - CPS',
                disabled: true,
              }),
              link(KOL, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - KOL',
                disabled: true,
              }),
            ),
          },
        ));

      it('09-check-primary-works-again', () =>
        runStep(
          '09-check-primary-works-again',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
          {
            world: withBrands(
              pageBrand(SH, 'Synthetic Shopee', {
                program_orders: [orderEntry('TH', [APP, CPS, KOL], CPS)],
              }),
            ),
          },
        ));

      it('10-check-primary-cooldown-passed-works-again', () =>
        runStep(
          '10-check-primary-cooldown-passed-works-again',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
          {
            world: {
              brands: patchById(baseBrands(), [
                pageBrand(SH, 'Synthetic Shopee', {
                  program_orders: [orderEntry('TH', [APP, CPS, KOL], CPS)],
                }),
              ]),
              offers: patchById(baseOffers(), [
                link(APP, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee TH - App',
                  consecutive_mint_failures: 10,
                  mint_circuit_last_failure_at: new Date(
                    STEP_BASE.getTime() - 7 * 60 * 60 * 1000,
                  ),
                }),
              ]),
            },
          },
        ));

      it('11-check-none-was-in-use', () =>
        runStep(
          '11-check-none-was-in-use',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
          {
            world: {
              brands: patchById(baseBrands(), [
                pageBrand(SH, 'Synthetic Shopee', {
                  program_orders: [orderEntry('TH', [APP, CPS, KOL], null)],
                }),
              ]),
              offers: patchById(baseOffers(), [
                link(APP, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee TH - App',
                  disabled: true,
                }),
              ]),
            },
          },
        ));

      it('12-check-quiet-first-snapshot-with-no-line', () =>
        runStep(
          '12-check-quiet-first-snapshot-with-no-line',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
          {
            world: {
              brands: patchById(baseBrands(), [
                pageBrand(SH, 'Synthetic Shopee', {
                  program_orders: [
                    orderEntry('TH', [APP, CPS, KOL], undefined),
                  ],
                }),
              ]),
              offers: patchById(baseOffers(), [
                link(APP, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee TH - App',
                  disabled: true,
                }),
              ]),
            },
          },
        ));

      it('13-check-nothing-changed-writes-nothing', () =>
        runStep(
          '13-check-nothing-changed-writes-nothing',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
        ));

      it('14-check-two-countries-and-stale-twin-brand', () =>
        runStep(
          '14-check-two-countries-and-stale-twin-brand',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
          {
            world: {
              brands: patchById(baseBrands(), [
                pageBrand(SH, 'Synthetic Shopee', {
                  program_orders: [
                    orderEntry('SG', [SG_APP], SG_APP),
                    orderEntry('TH', [APP, CPS, KOL], APP),
                  ],
                }),
              ]),
              offers: patchById(baseOffers(), [
                link(APP, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee TH - App',
                  disabled: true,
                }),
              ]),
            },
          },
        ));

      it('15-check-missing-brand-reads-no-offers', () =>
        runStep(
          '15-check-missing-brand-reads-no-offers',
          { method: 'check', brandId: hex(fixedId(2, 999)) },
          () => takeover.check(hex(fixedId(2, 999))),
        ));

      it('16-check-brand-with-empty-program-orders', () =>
        runStep(
          '16-check-brand-with-empty-program-orders',
          { method: 'check', brandId: hex(brandId(EM)) },
          () => takeover.check(hex(brandId(EM))),
          {
            world: withBrands(
              pageBrand(EM, 'Synthetic Empty', { program_orders: [] }),
            ),
          },
        ));

      it('17-check-brand-with-absent-program-orders', () =>
        runStep(
          '17-check-brand-with-absent-program-orders',
          { method: 'check', brandId: hex(brandId(AB)) },
          () => takeover.check(hex(brandId(AB))),
          {
            world: withBrands(pageBrand(AB, 'Synthetic Absent')),
          },
        ));

      it('18-check-bad-brand-id-throws-cast-error', () =>
        runStep(
          '18-check-bad-brand-id-throws-cast-error',
          { method: 'check', brandId: 'not-an-id' },
          () => takeover.check('not-an-id'),
        ));

      it('19-check-missing-and-null-set-at', () =>
        runStep(
          '19-check-missing-and-null-set-at',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
          {
            world: {
              brands: patchById(baseBrands(), [
                pageBrand(SH, 'Synthetic Shopee', {
                  program_orders: [
                    orderEntry('TH', [APP, CPS, KOL], APP, {
                      set_at: undefined,
                    }),
                    orderEntry('SG', [SG_APP], SG_APP, { set_at: null }),
                  ],
                }),
              ]),
              offers: patchById(baseOffers(), [
                link(APP, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee TH - App',
                  disabled: true,
                }),
                link(SG_APP, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee SG - App',
                  countries_iso: ['SG'],
                  disabled: true,
                }),
              ]),
            },
          },
        ));

      it('20-check-offer-brand-id-stored-as-text-is-not-matched', () =>
        runStep(
          '20-check-offer-brand-id-stored-as-text-is-not-matched',
          { method: 'check', brandId: hex(brandId(SH)) },
          () => takeover.check(hex(brandId(SH))),
          {
            world: withOffers(
              link(APP, {
                brand_id: hex(brandId(SH)),
                offer_name: 'Shopee TH - App',
              }),
            ),
          },
        ));

      it('40-check-no-snapshot-while-none-can-serve', () =>
        runStep(
          '40-check-no-snapshot-while-none-can-serve',
          {
            method: 'check',
            brandId: hex(brandId(SH)),
            snapshot: 'missing-none-serving',
          },
          () => takeover.check(hex(brandId(SH))),
          {
            world: {
              brands: patchById(baseBrands(), [
                pageBrand(SH, 'Synthetic Shopee', {
                  program_orders: [
                    orderEntry('TH', [APP, CPS, KOL], undefined),
                  ],
                }),
              ]),
              offers: patchById(baseOffers(), [
                link(APP, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee TH - App',
                  disabled: true,
                }),
                link(CPS, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee TH - CPS',
                  disabled: true,
                }),
                link(KOL, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee TH - KOL',
                  disabled: true,
                }),
              ]),
            },
          },
        ));

      it('41-check-no-snapshot-none-serving-then-second-returns', () =>
        runStep(
          '41-check-no-snapshot-none-serving-then-second-returns',
          {
            method: 'check',
            brandId: hex(brandId(SH)),
            sequence: 'none-serving-then-cps-returns',
          },
          async () => {
            await takeover.check(hex(brandId(SH)));
            await side
              .collection(collectionOf(Offer.name))
              .updateOne({ _id: offerId(CPS) }, { $set: { disabled: false } });
            await takeover.check(hex(brandId(SH)));
          },
          {
            world: {
              brands: patchById(baseBrands(), [
                pageBrand(SH, 'Synthetic Shopee', {
                  program_orders: [
                    orderEntry('TH', [APP, CPS, KOL], undefined),
                  ],
                }),
              ]),
              offers: patchById(baseOffers(), [
                link(APP, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee TH - App',
                  disabled: true,
                }),
                link(CPS, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee TH - CPS',
                  disabled: true,
                }),
                link(KOL, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee TH - KOL',
                  disabled: true,
                }),
              ]),
            },
          },
        ));
    });

    // -----------------------------------------------------------------------
    // Races at the snapshot write seam
    // -----------------------------------------------------------------------

    describe('races', () => {
      it('21-race-another-process-already-wrote-takeover', () =>
        runStep(
          '21-race-another-process-already-wrote-takeover',
          { method: 'check', brandId: hex(brandId(SH)), race: 'already-cps' },
          () => takeover.check(hex(brandId(SH))),
          {
            world: withOffers(
              link(APP, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - App',
                disabled: true,
              }),
            ),
            around: raceWith(() =>
              side.collection(collectionOf(Brand.name)).updateOne(
                { _id: brandId(SH), 'program_orders.country': 'TH' },
                {
                  $set: { 'program_orders.$.in_use_offer_id': offerId(CPS) },
                },
              ),
            ),
          },
        ));

      it('22-race-another-process-wrote-null-while-snapshot-was-missing', () =>
        runStep(
          '22-race-another-process-wrote-null-while-snapshot-was-missing',
          { method: 'check', brandId: hex(brandId(SH)), race: 'wrote-null' },
          () => takeover.check(hex(brandId(SH))),
          {
            world: {
              brands: patchById(baseBrands(), [
                pageBrand(SH, 'Synthetic Shopee', {
                  program_orders: [
                    orderEntry('TH', [APP, CPS, KOL], undefined),
                  ],
                }),
              ]),
              offers: patchById(baseOffers(), [
                link(APP, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee TH - App',
                  disabled: true,
                }),
              ]),
            },
            around: raceWith(() =>
              side
                .collection(collectionOf(Brand.name))
                .updateOne(
                  { _id: brandId(SH), 'program_orders.country': 'TH' },
                  { $set: { 'program_orders.$.in_use_offer_id': null } },
                ),
            ),
          },
        ));

      it('23-race-order-saved-again-meanwhile', () =>
        runStep(
          '23-race-order-saved-again-meanwhile',
          { method: 'check', brandId: hex(brandId(SH)), race: 'saved-again' },
          () => takeover.check(hex(brandId(SH))),
          {
            world: withOffers(
              link(APP, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - App',
                disabled: true,
              }),
            ),
            around: raceWith(() =>
              side
                .collection(collectionOf(Brand.name))
                .updateOne(
                  { _id: brandId(SH), 'program_orders.country': 'TH' },
                  { $set: { 'program_orders.$.set_at': LATER_SET_AT } },
                ),
            ),
          },
        ));

      it('24-race-order-cleared-meanwhile', () =>
        runStep(
          '24-race-order-cleared-meanwhile',
          { method: 'check', brandId: hex(brandId(SH)), race: 'order-cleared' },
          () => takeover.check(hex(brandId(SH))),
          {
            world: withOffers(
              link(APP, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - App',
                disabled: true,
              }),
            ),
            around: raceWith(() =>
              side
                .collection(collectionOf(Brand.name))
                .updateOne(
                  { _id: brandId(SH) },
                  { $set: { program_orders: [] } },
                ),
            ),
          },
        ));
    });

    // -----------------------------------------------------------------------
    // ProgramTakeoverService.heard
    // -----------------------------------------------------------------------

    describe('heard', () => {
      const hear = (event: TakeoverEvent) => async () => {
        takeover.heard(event);
        await takeover.idle();
      };

      it('25-heard-offer-updated-without-brand-in-metadata', () => {
        const event: TakeoverEvent = {
          action: 'offer.updated',
          entity_type: 'offer',
          entity_id: hex(offerId(APP)),
          metadata: {},
        };
        return runStep(
          '25-heard-offer-updated-without-brand-in-metadata',
          { method: 'heard', event },
          hear(event),
          {
            world: withOffers(
              link(APP, {
                brand_id: brandId(SH),
                offer_name: 'Shopee TH - App',
                disabled: true,
              }),
            ),
          },
        );
      });

      it('26-heard-deleted-offer-checks-brands-holding-it', () => {
        const event: TakeoverEvent = {
          action: 'offer.deleted',
          entity_type: 'offer',
          entity_id: hex(offerId(APP)),
        };
        return runStep(
          '26-heard-deleted-offer-checks-brands-holding-it',
          { method: 'heard', event },
          hear(event),
          {
            world: {
              brands: patchById(baseBrands(), [
                pageBrand(TW, 'Synthetic Twin', {
                  program_orders: [orderEntry('TH', [CPS, KOL], CPS)],
                }),
              ]),
              offers: baseOffers().filter(
                (o) => hex(o._id as Types.ObjectId) !== hex(offerId(APP)),
              ),
            },
          },
        );
      });

      it('27-heard-offer-with-no-brand-falls-back-to-orders', () => {
        const event: TakeoverEvent = {
          action: 'offer.updated',
          entity_type: 'offer',
          entity_id: hex(offerId(APP)),
        };
        return runStep(
          '27-heard-offer-with-no-brand-falls-back-to-orders',
          { method: 'heard', event },
          hear(event),
          {
            world: {
              brands: patchById(baseBrands(), [
                pageBrand(TW, 'Synthetic Twin', {
                  program_orders: [orderEntry('TH', [CPS, KOL], CPS)],
                }),
              ]),
              offers: withOffers(
                link(APP, {
                  brand_id: undefined,
                  offer_name: 'Shopee TH - App',
                }),
              ).offers,
            },
          },
        );
      });

      it('28-heard-grouping-undone-with-mixed-ids', () => {
        const event: TakeoverEvent = {
          action: 'brand.grouping.undone',
          entity_type: 'brand',
          entity_id: hex(brandId(LA)),
          metadata: {
            reverted: [hex(offerId(APP)), 'not-an-id'],
          },
        };
        return runStep(
          '28-heard-grouping-undone-with-mixed-ids',
          { method: 'heard', event },
          hear(event),
          {
            world: {
              brands: patchById(baseBrands(), [
                pageBrand(LA, 'Synthetic Lazada'),
              ]),
              offers: withOffers(
                link(APP, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee TH - App',
                  disabled: true,
                }),
              ).offers,
            },
          },
        );
      });

      it('29-heard-grouping-applied-checks-moved-from-brands', () => {
        const event: TakeoverEvent = {
          action: 'brand.grouping.applied',
          entity_type: 'brand',
          entity_id: hex(brandId(LA)),
          metadata: {
            moved_from: [
              { offer_id: hex(offerId(APP)), brand_id: hex(brandId(SH)) },
            ],
          },
        };
        return runStep(
          '29-heard-grouping-applied-checks-moved-from-brands',
          { method: 'heard', event },
          hear(event),
          {
            world: {
              brands: patchById(baseBrands(), [
                pageBrand(LA, 'Synthetic Lazada'),
              ]),
              offers: withOffers(
                link(APP, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee TH - App',
                  disabled: true,
                }),
              ).offers,
            },
          },
        );
      });

      it('30-heard-bad-offer-id-reads-nothing', () => {
        const event: TakeoverEvent = {
          action: 'offer.updated',
          entity_type: 'offer',
          entity_id: 'not-an-id',
        };
        return runStep(
          '30-heard-bad-offer-id-reads-nothing',
          { method: 'heard', event },
          hear(event),
        );
      });

      it('31-heard-non-trigger-event-reads-nothing', () => {
        const event: TakeoverEvent = {
          action: TAKEOVER_ACTION,
          entity_type: 'brand',
          entity_id: hex(brandId(SH)),
        };
        return runStep(
          '31-heard-non-trigger-event-reads-nothing',
          { method: 'heard', event },
          hear(event),
        );
      });

      it('42-heard-offer-updated-with-brand-in-metadata-checks-only-named-brand', () => {
        const event: TakeoverEvent = {
          action: 'offer.updated',
          entity_type: 'offer',
          entity_id: hex(offerId(LA_INV)),
          metadata: { brand_id: hex(brandId(SH)) },
        };
        return runStep(
          '42-heard-offer-updated-with-brand-in-metadata-checks-only-named-brand',
          { method: 'heard', event },
          hear(event),
          {
            world: {
              brands: [
                ...baseBrands(),
                pageBrand(LA, 'Synthetic Lazada', {
                  program_orders: [orderEntry('TH', [LA_INV, LA_AT], LA_INV)],
                }),
              ],
              offers: [
                ...withOffers(
                  link(APP, {
                    brand_id: brandId(SH),
                    offer_name: 'Shopee TH - App',
                    disabled: true,
                  }),
                ).offers!,
                link(LA_INV, {
                  brand_id: brandId(LA),
                  offer_name: 'Lazada TH - Involve',
                  disabled: true,
                }),
                link(LA_AT, {
                  brand_id: brandId(LA),
                  offer_name: 'Lazada TH - AT',
                }),
              ],
            },
          },
        );
      });
    });

    // -----------------------------------------------------------------------
    // ProgramTakeoverService.sweep
    // -----------------------------------------------------------------------

    describe('sweep', () => {
      it('32-sweep-checks-every-brand-with-saved-orders', () =>
        runStep(
          '32-sweep-checks-every-brand-with-saved-orders',
          { method: 'sweep', cronEnabled: 'true' },
          () => takeover.sweep(),
          {
            world: {
              brands: [
                pageBrand(EM, 'Synthetic Empty', { program_orders: [] }),
                pageBrand(AB, 'Synthetic Absent'),
                ...baseBrands(),
              ],
              offers: withOffers(
                link(APP, {
                  brand_id: brandId(SH),
                  offer_name: 'Shopee TH - App',
                  consecutive_mint_failures: 10,
                  mint_circuit_last_failure_at: new Date(
                    STEP_BASE.getTime() - 60 * 60 * 1000,
                  ),
                }),
              ).offers,
            },
            around: withEnv({ CRON_ENABLED: 'true' }),
          },
        ));

      it('33-sweep-with-cron-disabled-reads-nothing', () =>
        runStep(
          '33-sweep-with-cron-disabled-reads-nothing',
          { method: 'sweep', cronEnabled: 'false' },
          () => takeover.sweep(),
          {
            around: withEnv({ CRON_ENABLED: 'false' }),
          },
        ));
    });

    // -----------------------------------------------------------------------
    // MainLinkAutoPickCron
    // -----------------------------------------------------------------------

    describe('autoPick', () => {
      const autoPickWorld = (): World => ({
        brands: [
          pageBrand(SH, 'Synthetic Shopee'),
          pageBrand(LA, 'Synthetic Lazada'),
          pageBrand(GR, 'Synthetic Grab'),
          pageBrand(AG, 'Synthetic Agoda'),
        ],
        offers: [
          // Decoys that multiLinkAutoPickCandidates / multiLinkBrands must skip:
          link(21, {
            brand_id: undefined,
            offer_name: 'Loose Offer',
          }),
          link(22, {
            brand_id: brandId(SH),
            source: 'impact',
            offer_name: 'Shopee Impact',
          }),
          link(23, {
            brand_id: brandId(SH),
            disabled: true,
            offer_name: 'Shopee Disabled',
          }),
          link(24, {
            brand_id: brandId(SH),
            status: 'pending_review',
            offer_name: 'Shopee Pending',
          }),
          link(25, {
            brand_id: brandId(SH),
            status: 'rejected',
            offer_name: 'Shopee Rejected',
          }),
          link(26, {
            brand_id: brandId(SH),
            partner_availability: 'unavailable',
            offer_name: 'Shopee Hidden',
          }),
          link(27, {
            brand_id: brandId(SH),
            cashback_allowed: false,
            offer_name: 'Shopee No Cashback',
          }),
          // Shopee TH: two live Involve links (picks CPS with rate 15 over App 3.5).
          link(APP, {
            brand_id: brandId(SH),
            source: 'involve',
            offer_name: 'Shopee TH - App',
            commission_store: 3.5,
            extra_store: true,
          }),
          link(CPS, {
            brand_id: brandId(SH),
            source: 'involve',
            offer_name: 'Shopee TH - CPS',
            commission_store: 15,
          }),
          // Shopee SG: only one live link -> no choice to make.
          link(SG_APP, {
            brand_id: brandId(SH),
            source: 'involve',
            offer_name: 'Shopee SG - App',
            countries_iso: ['SG'],
            commission_store: 4,
          }),
          // Lazada TH: Involve + AccessTrade -> skipped (several_partners).
          link(LA_INV, {
            brand_id: brandId(LA),
            source: 'involve',
            offer_name: 'Lazada TH - Involve',
            commission_store: 6,
          }),
          link(LA_AT, {
            brand_id: brandId(LA),
            source: 'accesstrade',
            offer_name: 'Lazada TH - AT',
            commission_store: 8,
          }),
          // Grab TH: two live Optimise links -> picks GR_OPT_2 (rate 9 vs 4).
          link(GR_OPT_1, {
            brand_id: brandId(GR),
            source: 'optimise',
            offer_name: 'Grab TH - Optimise 1',
            commission_store: 4,
          }),
          link(GR_OPT_2, {
            brand_id: brandId(GR),
            source: 'optimise',
            offer_name: 'Grab TH - Optimise 2',
            commission_store: 9,
          }),
          // Agoda TH: one live link -> not multi-link.
          link(AG_1, {
            brand_id: brandId(AG),
            source: 'involve',
            offer_name: 'Agoda TH',
            commission_store: 5,
          }),
        ],
      });

      it('34-autopick-dry-run-across-partner-sources-and-decoys', () =>
        runStep(
          '34-autopick-dry-run-across-partner-sources-and-decoys',
          { method: 'pickAll', mode: 'dry-run' },
          () => cron.pickAll('dry-run', STEP_BASE),
          { world: autoPickWorld() },
        ));

      it('35-autopick-apply-saves-picks-and-activity-lines', () =>
        runStep(
          '35-autopick-apply-saves-picks-and-activity-lines',
          { method: 'pickAll', mode: 'apply' },
          () => cron.pickAll('apply', STEP_BASE),
          { world: autoPickWorld() },
        ));

      it('36-autopick-cron-run-when-disabled-reads-nothing', () =>
        runStep(
          '36-autopick-cron-run-when-disabled-reads-nothing',
          { method: 'run', cronEnabled: 'true', autoPickEnabled: '0' },
          () => cron.run(),
          {
            world: autoPickWorld(),
            around: withEnv({
              CRON_ENABLED: 'true',
              MAIN_LINK_AUTO_PICK_ENABLED: '0',
            }),
          },
        ));

      it('37-autopick-cron-run-dry-run-reads-candidates', () =>
        runStep(
          '37-autopick-cron-run-dry-run-reads-candidates',
          { method: 'run', cronEnabled: 'true', autoPickEnabled: 'dry-run' },
          () => cron.run(),
          {
            world: autoPickWorld(),
            around: withEnv({
              CRON_ENABLED: 'true',
              MAIN_LINK_AUTO_PICK_ENABLED: 'dry-run',
            }),
          },
        ));

      it('38-autopick-cron-run-apply-saves-picks', () =>
        runStep(
          '38-autopick-cron-run-apply-saves-picks',
          { method: 'run', cronEnabled: 'true', autoPickEnabled: '1' },
          () => cron.run(),
          {
            world: autoPickWorld(),
            around: withEnv({
              CRON_ENABLED: 'true',
              MAIN_LINK_AUTO_PICK_ENABLED: '1',
            }),
          },
        ));

      it('39-autopick-cron-run-when-cron-disabled-reads-nothing', () =>
        runStep(
          '39-autopick-cron-run-when-cron-disabled-reads-nothing',
          { method: 'run', cronEnabled: 'false', autoPickEnabled: '1' },
          () => cron.run(),
          {
            world: autoPickWorld(),
            around: withEnv({
              CRON_ENABLED: 'false',
              MAIN_LINK_AUTO_PICK_ENABLED: '1',
            }),
          },
        ));
    });
  },
);
