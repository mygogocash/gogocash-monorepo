import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { type Connection, type Types } from 'mongoose';

import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AdminService } from 'src/admin/admin.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { MediaModule } from 'src/media/media.module';
import { Coupon, CouponSchema } from 'src/offer/schemas/coupon.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { CategoryIntegrityModule } from 'src/policy/category-integrity.module';
import { PolicyIntegrityState } from 'src/policy/schemas/policy-integrity-state.schema';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import {
  READY_STATE,
  RECORDED_ENV,
  SEEDED_AT,
  StoredMediaStandInModule,
  brandId,
  brandRow,
  mediaUrl,
  offerId,
  offerRow,
  replaceRows,
} from '../brand-grouping/testing/brand-recording-rows';
import {
  RECORDING_ADMIN,
  commandLog,
  fixedId,
  pinObjectIds,
  rowChanges,
  type Row,
} from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  failCalls,
  failing,
  setStepClock,
  type Around,
} from '../brand-grouping/testing/recording-kit';
import { BrandPagesController } from './brand-pages.controller';
import { BRAND_PAGES_PORT_PROVIDER } from './brand-pages.mongo.adapter';
import { BrandPagesService } from './brand-pages.service';

/**
 * #6402 Part 35: what the six `admin/brand-pages` routes answer, recorded on
 * today's code before any call moves behind the data-access layer:
 * `GET /admin/brand-pages` (list), `GET .../summary`, `GET .../:brandId/:country`
 * (get), `PATCH .../:brandId/:country` (brand info), `PUT .../main-link` and
 * `PUT .../order`. The controller and the service are listed in `AdminModule`
 * and have no module of their own, so a small module here wires exactly them,
 * the real `AdminScopeModule`, the real `CategoryIntegrityModule` (with the
 * `MediaModule` stand-in) and the Offer, Brand, Coupon, FeeRate and
 * `AdminActivityEvent` models. Only `AuthAdminGuard` is replaced, so the real
 * `RolesGuard` runs and the role gate is recorded.
 *
 * The service also injects the root `AdminService` (about fifteen services the
 * harness cannot boot) and uses ONE method of it: `updateOffer(id, { extra_store },
 * access)`, to move Top Brands when a main link or an order changes. The
 * stand-in records `(id, patch, scope)` of each call, writes nothing and, for a
 * roll-back step, throws on the call named. A put-back it refuses is marked
 * `threw` in the log of that call: the route swallows that failure, so neither
 * the answer nor a log line shows it. So a Top Brands move shows in the
 * `topBrands` effect and never in `offers`: no seed depends on a Top Brands
 * write, and `extra_store` stays as seeded. `AdminService` belongs to Parts 42
 * and 43 (#6402).
 *
 * KEPT, per step: the request; the status, headers and body (byte for byte);
 * the driver commands on `offers`, `brands`, `coupons` and `feerates` as the
 * driver sent them, each with its transaction, and every commit and abort;
 * every row change in those collections (read through a second connection that
 * does not monitor commands); the new rows in `admin_activity_events`; the
 * calls the stand-in received; and every log line. The policy module's own
 * collections are NOT recorded: #6462 moves that code and records it.
 *
 * Worlds: only the Brand info save (`writeInfo`) reads the row `{ key:
 * 'category-integrity' }` of `policy_integrity_states`. The steps run in this
 * order and every step seeds the row it needs: (1) NO ROW, the legacy world;
 * (2) A READY ROW at version 2, the enforced world; (3) A ROW THAT IS NOT
 * READY. The reads and the main-link and order saves never read the row; their
 * steps in (2) and (3) show it.
 *
 * Seeds: every collection a step may change is emptied and filled again before
 * the step; ids are fixed (`35...`); the clock is 12:00 on 15 Nov 2026 in
 * Bangkok plus the step's own number in minutes. Everything is synthetic.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/**
 * What the `AdminService` stand-in does for the step that is running: the
 * calls in `failOn` are refused with "Top Brands is full", which the answer
 * shows; the calls in `putBackFailsOn` are put-backs it refuses, which the
 * route swallows (best effort), so only the log of the call shows them.
 */
const topBrandCalls = callLog();
const standIn: { failOn: number[]; putBackFailsOn: number[]; calls: number } = {
  failOn: [],
  putBackFailsOn: [],
  calls: 0,
};

const adminServiceStandIn = {
  updateOffer: async (
    id: string,
    patch: Record<string, unknown>,
    access: { scope?: { kind?: string }; countrySet?: unknown },
  ) => {
    standIn.calls += 1;
    const refusedPutBack = standIn.putBackFailsOn.includes(standIn.calls);
    topBrandCalls.record({
      call: standIn.calls,
      offer_id: id,
      patch,
      scope: access?.scope?.kind ?? null,
      country_set: access?.countrySet ?? null,
      // Only a swallowed failure is marked: a refused move is in the answer.
      ...(refusedPutBack ? { threw: 'A put-back is refused' } : {}),
    });
    if (standIn.failOn.includes(standIn.calls)) {
      throw new Error('Top Brands is full');
    }
    if (refusedPutBack) throw new Error('A put-back is refused');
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
  controllers: [BrandPagesController],
  providers: [
    BrandPagesService,
    // #6402 Part 40a: the service reads and writes through its port.
    BRAND_PAGES_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
    { provide: AdminService, useValue: adminServiceStandIn },
  ],
})
class BrandPagesRecordedModule {}

const ROUTE = '/admin/brand-pages';
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const hex = (id: Types.ObjectId) => id.toHexString();

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const list = (query = ''): RecordedRequest => get(`${ROUTE}${query}`);
const summary = (query = ''): RecordedRequest =>
  get(`${ROUTE}/summary${query}`);
const page = (b: number, view: string): RecordedRequest =>
  get(`${ROUTE}/${hex(brandId(b))}/${view}`);
const patch = (b: number, view: string, body: unknown): RecordedRequest => ({
  method: 'PATCH',
  path: `${ROUTE}/${hex(brandId(b))}/${view}`,
  body,
});
const mainLink = (
  b: number,
  view: string,
  offer: number | string,
): RecordedRequest => ({
  method: 'PUT',
  path: `${ROUTE}/${hex(brandId(b))}/${view}/main-link`,
  body: {
    offer_id: typeof offer === 'number' ? hex(offerId(offer)) : offer,
  },
});
const order = (
  b: number,
  view: string,
  offer: number | string,
  place: unknown,
): RecordedRequest => ({
  method: 'PUT',
  path: `${ROUTE}/${hex(brandId(b))}/${view}/order`,
  body: {
    offer_id: typeof offer === 'number' ? hex(offerId(offer)) : offer,
    place,
  },
});

const logoOf = (name: string) => mediaUrl(`${name}-logo.png`);

// ---------------------------------------------------------------------------
// The synthetic world
// ---------------------------------------------------------------------------

const AL = 1; // Synthetic Brand Alpha: TH links in every state, SG, worldwide
const BE = 2; // Synthetic Brand Beta: two TH links, the Top Brands holder
const GA = 3; // Synthetic Brand Gamma: Singapore only
const DE = 4; // Synthetic Brand Delta: one link
const EP = 5; // Synthetic Brand Epsilon: no link at all
const ZE = 6; // Synthetic Brand Zeta: holds a former slug
const HE = 7; // Synthetic Brand Eta: two live Thai links and no main link

/** A link, live in Thailand unless the row says otherwise. */
function link(n: number, row: Row = {}): Row {
  const out = offerRow(n, {
    source: 'accesstrade',
    offer_id: 9200 + n,
    offer_name: `Synthetic Link ${n}`,
    countries_iso: ['TH'],
    commission_store: 1.5 + (n % 4) * 2,
    cashback_allowed: true,
    ...row,
  });
  // A key left out is not the key stored as null.
  for (const key of Object.keys(out)) {
    if (out[key] === undefined) delete out[key];
  }
  return out;
}

function offers(): Row[] {
  return [
    // Alpha, Thailand: live, live, inactive, waiting, rejected, hidden by the
    // partner, cashback not allowed, cashback unanswered.
    link(1, {
      brand_id: brandId(AL),
      logo: logoOf('l1'),
      commission_store: 6.5,
    }),
    link(2, {
      brand_id: brandId(AL),
      source: 'involve',
      commission_store: 5.5,
    }),
    link(3, { brand_id: brandId(AL), source: 'optimise', disabled: true }),
    link(4, {
      brand_id: brandId(AL),
      source: 'involve',
      status: 'pending_review',
    }),
    link(5, { brand_id: brandId(AL), status: 'rejected' }),
    link(6, {
      brand_id: brandId(AL),
      source: 'impact',
      partner_availability: 'unavailable',
    }),
    link(7, {
      brand_id: brandId(AL),
      source: undefined,
      cashback_allowed: false,
    }),
    link(8, {
      brand_id: brandId(AL),
      source: 'involve',
      cashback_allowed: undefined,
      commission_store: 3.5,
    }),
    // Alpha elsewhere: Singapore, and worldwide.
    link(9, { brand_id: brandId(AL), countries_iso: ['SG'] }),
    link(10, {
      brand_id: brandId(AL),
      source: 'involve',
      is_global: true,
      countries_iso: ['INTERNATIONAL'],
    }),
    // Beta: two live Thai links; the first holds Top Brands.
    link(11, {
      brand_id: brandId(BE),
      extra_store: true,
      commission_store: 4.5,
    }),
    link(12, { brand_id: brandId(BE), commission_store: 4.5 }),
    // Gamma: Singapore only.
    link(13, { brand_id: brandId(GA), countries_iso: ['SG'] }),
    // Delta: one link, so the list shows it as a programme.
    link(14, { brand_id: brandId(DE), commission_store: 7.5 }),
    // Links in no brand.
    link(15),
    link(16, { disabled: true }),
    link(17, { is_global: true, countries_iso: ['INTERNATIONAL'] }),
    // Eta: two live Thai links and nothing that decides between them.
    link(19, { brand_id: brandId(HE) }),
    link(20, { brand_id: brandId(HE), source: 'involve' }),
    // An upsize window that is live on 15 Nov 2026 and one that has ended.
    link(18, {
      brand_id: brandId(ZE),
      upsize_start_date: '2026-11-01',
      upsize_end_date: '2026-11-30',
      upsize_special_commission: 9,
    }),
  ];
}

/**
 * A brand as the Brands pages read it: the slug a typed one is compared with
 * is kebab (`synthetic-brand-alpha`), as a brand stored for the shop has it.
 */
function pageBrand(n: number, name: string, row: Row = {}): Row {
  return brandRow(n, name, {
    brand_slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    ...row,
  });
}

function brands(): Row[] {
  return [
    pageBrand(AL, 'Synthetic Brand Alpha', { logo: logoOf('alpha') }),
    pageBrand(BE, 'Synthetic Brand Beta'),
    pageBrand(GA, 'Synthetic Brand Gamma', { default_country: 'SG' }),
    pageBrand(DE, 'Synthetic Brand Delta'),
    pageBrand(EP, 'Synthetic Brand Epsilon'),
    pageBrand(ZE, 'Synthetic Brand Zeta', {
      former_slugs: ['synthetic-old-zeta'],
    }),
    pageBrand(HE, 'Synthetic Brand Eta'),
  ];
}

function coupon(n: number, offer: number, row: Row = {}): Row {
  return {
    _id: fixedId(7, n),
    name: `Synthetic Coupon ${n}`,
    code: `FAKE${n}`,
    offer_id: offerId(offer),
    start_date: '2026-11-01',
    end_date: '2026-11-30',
    discount: 10,
    discount_type: 'percent',
    quantity: 0,
    quantity_used: 0,
    disabled: false,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

function coupons(): Row[] {
  return [
    coupon(1, 1),
    coupon(2, 1),
    coupon(3, 2),
    // Not counted: archived, expired, disabled, another brand's link.
    coupon(4, 1, { archived_at: SEEDED_AT }),
    coupon(5, 1, { end_date: '2026-10-31' }),
    coupon(6, 2, { disabled: true }),
    coupon(7, 11),
  ];
}

const feeRate = (system: unknown): Row => ({
  _id: fixedId(8, 1),
  system,
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
});

const stamp = (by = 'seed-admin', at = '2026-11-10T05:00:00.000Z') => ({
  set_by: by,
  set_at: new Date(at),
});

const PI = 8; // Synthetic Brand Pi: two links, both switched off
const OM = 9; // Synthetic Brand Omicron: no name, two live links
const XI = 10; // Synthetic Brand Xi: Japan, Korea and Thailand
const RHO = 11; // no name and no link
const TW = 12; // Synthetic Brand Twin: two links with one name and one rate

/** Pi and its two switched-off links, for the steps that read or order them. */
const piWorld: { brands: Row[]; offers: Row[] } = {
  brands: [pageBrand(PI, 'Synthetic Brand Pi')],
  offers: [
    link(43, { brand_id: brandId(PI), disabled: true }),
    link(44, { brand_id: brandId(PI), disabled: true }),
  ],
};

const caller: Row = structuredClone(RECORDING_ADMIN);
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const REGION = { scope: { kind: 'region', regionIds: ['sea'] } };

describeLocalMongo(
  'admin brand pages, recorded responses (#6402 Part 35)',
  () => {
    jest.setTimeout(180_000);
    let side: Connection;
    const sideConnection = (): Connection => side;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const collections = () => [
      collectionOf(Offer.name),
      collectionOf(Brand.name),
      collectionOf(Coupon.name),
      collectionOf(FeeRate.name),
    ];

    const { replay, connection } = useAdminSlice(
      'admin-brand-pages',
      baseMongoUri!,
      {
        module: BrandPagesRecordedModule,
        guards: [AuthAdminGuard],
        user: caller,
        standIns: [[MediaModule, StoredMediaStandInModule]],
        env: RECORDED_ENV,
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(() => connection(), collections),
          rows: rowChanges(sideConnection, collections),
          topBrands: topBrandCalls.source,
          logs: everyLogEffect(),
        },
      },
    );

    type SwitchState = 'none' | 'ready' | 'applying';
    type World = {
      offers?: Row[];
      brands?: Row[];
      coupons?: Row[];
      fee?: Row[];
    };

    /** The seeds, plus rows a step adds or replaces. Run before the step. */
    async function world(
      more: World = {},
      name = '',
      state: SwitchState = 'none',
    ): Promise<void> {
      const byId = (base: Row[], extra: Row[] = []) => {
        const ids = new Set(extra.map((row) => String(row._id)));
        return [...base.filter((row) => !ids.has(String(row._id))), ...extra];
      };
      await replaceRows(
        side,
        collectionOf(Offer.name),
        byId(offers(), more.offers),
      );
      await replaceRows(
        side,
        collectionOf(Brand.name),
        byId(brands(), more.brands),
      );
      await replaceRows(
        side,
        collectionOf(Coupon.name),
        byId(coupons(), more.coupons),
      );
      await replaceRows(side, collectionOf(FeeRate.name), more.fee ?? []);
      await replaceRows(
        side,
        collectionOf(PolicyIntegrityState.name),
        state === 'none'
          ? []
          : [
              state === 'ready'
                ? READY_STATE
                : { ...READY_STATE, status: state },
            ],
      );
      standIn.calls = 0;
      standIn.failOn = [];
      standIn.putBackFailsOn = [];
      pinObjectIds();
      setStepClock(name, STEP_BASE);
    }

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      // The integrity schemas ship with `autoIndex: false`: without their
      // indexes a write answers 503 once the switch is on.
      await Promise.all(
        Object.values(connection().models).map((model) =>
          model.createIndexes(),
        ),
      );
      pinObjectIds();
    });

    afterAll(async () => {
      await side?.close();
    });

    async function runStep(
      name: string,
      req: RecordedRequest | (() => Promise<RecordedRequest> | RecordedRequest),
      opts: {
        more?: World;
        as?: Row;
        around?: Around;
        state?: SwitchState;
        failTopBrandsOn?: number[];
        failPutBackOn?: number[];
      } = {},
    ): Promise<void> {
      await world(opts.more, name, opts.state ?? 'none');
      standIn.failOn = opts.failTopBrandsOn ?? [];
      standIn.putBackFailsOn = opts.failPutBackOn ?? [];
      await asCaller(caller, opts.as ?? {}, async () => {
        const request = typeof req === 'function' ? await req() : req;
        const go = () => replay(name, request);
        await (opts.around ? opts.around(go) : go());
      });
    }

    const step = (
      name: string,
      req: RecordedRequest,
      opts: Parameters<typeof runStep>[2] = {},
    ) => it(name, () => runStep(name, req, opts));

    // -----------------------------------------------------------------------
    // (1) NO ROW in policy_integrity_states. Reads first: they never read it.
    // -----------------------------------------------------------------------

    describe('gates', () => {
      step('01-viewer-reads-the-list', list('?country=TH'), {
        as: { role: 'viewer' },
      });
      step('02-viewer-reads-a-brand-page', page(AL, 'TH'), {
        as: { role: 'viewer' },
      });
    });

    describe('list', () => {
      const steps: Array<[string, string]> = [
        ['10-list-needs-a-country', ''],
        ['11-list-one-country-keeps-its-programmes-and-brands', '?country=TH'],
        [
          '12-list-country-spelled-in-lower-case-reads-as-its-code',
          '?country=th',
        ],
        ['13-list-country-spelled-out-reads-as-its-code', '?country=Thailand'],
        ['14-list-worldwide-tab-keeps-worldwide-links', '?country=GLOBAL'],
        [
          '15-list-a-country-with-no-link-of-its-own-shows-the-worldwide-links',
          '?country=MY',
        ],
        ['16-list-country-that-is-not-a-market-is-refused', '?country=12'],
        ['17-list-search-reads-the-brand-name', '?country=TH&search=alpha'],
        [
          '18-list-search-reads-a-programme-name',
          '?country=TH&search=link%207',
        ],
        ['19-list-search-reads-the-partner-name', '?country=TH&search=impact'],
        [
          '20-list-search-with-no-match-is-empty',
          '?country=TH&search=nothing-matches',
        ],
        ['21-list-several-programmes-only', '?country=TH&multi=true'],
        ['22-list-multi-false-keeps-every-row', '?country=TH&multi=false'],
        ['23-list-live-brands-only', '?country=TH&status=live'],
        ['24-list-inactive-brands-only', '?country=TH&status=inactive'],
        [
          '25-list-brands-with-a-pending-programme',
          '?country=TH&state=pending_review',
        ],
        [
          '26-list-brands-with-a-programme-hidden-by-the-partner',
          '?country=TH&state=hidden_by_partner',
        ],
        [
          '27-list-brands-with-a-rejected-programme',
          '?country=TH&state=rejected',
        ],
        [
          '28-list-brands-with-a-programme-cashback-not-allowed',
          '?country=TH&state=cashback_not_allowed',
        ],
        [
          '29-list-brands-with-an-inactive-programme',
          '?country=TH&state=inactive',
        ],
        ['30-list-partner-involve', '?country=TH&partner=involve'],
        [
          '31-list-partner-manual-reads-a-link-with-no-source',
          '?country=TH&partner=manual',
        ],
        ['32-list-sort-live-then-rate', '?country=TH&sort=live_rate'],
        ['33-list-second-page-of-two', '?country=TH&page=2&limit=2'],
        ['34-list-limit-1', '?country=TH&limit=1'],
        ['35-list-limit-100-is-allowed', '?country=TH&limit=100'],
        ['36-list-limit-0-is-refused', '?country=TH&limit=0'],
        ['37-list-limit-101-is-refused', '?country=TH&limit=101'],
        ['38-list-page-0-is-refused', '?country=TH&page=0'],
        ['39-list-page-over-the-maximum-is-refused', '?country=TH&page=100001'],
        ['40-list-state-outside-the-list-is-refused', '?country=TH&state=gone'],
        [
          '41-list-partner-outside-the-list-is-refused',
          '?country=TH&partner=ebay',
        ],
        ['42-list-sort-outside-the-list-is-refused', '?country=TH&sort=random'],
        [
          '43-list-multi-that-is-not-true-or-false-is-refused',
          '?country=TH&multi=maybe',
        ],
        ['44-list-unknown-key-is-refused', '?country=TH&colour=red'],
        [
          '45-list-search-over-100-characters-is-refused',
          `?country=TH&search=${'s'.repeat(101)}`,
        ],
        [
          '46-list-all-filters-together',
          '?country=TH&search=synthetic&multi=true&status=live&state=live&partner=involve&sort=live_rate&page=1&limit=5',
        ],
      ];
      it.each(steps)('%s', (name, query) => runStep(name, list(query)));

      it('47-list-with-no-programmes-at-all-is-empty', () =>
        runStep(
          '47-list-with-no-programmes-at-all-is-empty',
          list('?country=TH'),
          {
            around: async (go) => {
              await side.collection(collectionOf(Offer.name)).deleteMany({});
              await go();
            },
          },
        ));

      // `sort=live_rate` puts live rows first, then the higher rate (none
      // last), then A to Z. Step 32 gives each key no row that needs it: its
      // one inactive row has no rate and a name that sorts last anyway, and its
      // tied rows were inserted in name order. Here an inactive row sorts first
      // by name, and two live rows of one rate are inserted against name order
      // (#6812 review, L1).
      step(
        '32b-list-sort-live-then-rate-puts-an-inactive-row-last-and-breaks-a-tie-by-name',
        list('?country=TH&sort=live_rate'),
        {
          more: {
            offers: [
              link(51, {
                disabled: true,
                offer_name: 'Synthetic Aardvark Link',
              }),
              link(52, {
                offer_name: 'Synthetic Zulu Link',
                commission_store: 9.5,
              }),
              link(53, {
                offer_name: 'Synthetic Yankee Link',
                commission_store: 9.5,
              }),
            ],
          },
        },
      );

      const team: Array<[string, string, Row]> = [
        ['50-country-team-lists-its-market', '?country=TH', THAILAND],
        ['51-country-team-is-refused-another-market', '?country=SG', THAILAND],
        [
          '52-country-team-is-refused-the-worldwide-tab',
          '?country=GLOBAL',
          THAILAND,
        ],
        [
          '53-country-assignment-with-no-country-is-refused',
          '?country=TH',
          { scope: { kind: 'country', countryCodes: [] } },
        ],
        ['54-region-team-lists-a-market-of-its-region', '?country=TH', REGION],
      ];
      it.each(team)('%s', (name, query, as) =>
        runStep(name, list(query), { as }),
      );
    });

    describe('summary', () => {
      const steps: Array<[string, string]> = [
        ['60-summary-needs-a-country', ''],
        ['61-summary-counts-one-country-and-lists-the-tabs', '?country=TH'],
        ['62-summary-worldwide-tab', '?country=GLOBAL'],
        ['63-summary-country-served-only-by-worldwide-links', '?country=MY'],
        ['64-summary-country-that-is-not-a-market-is-refused', '?country=12'],
        ['65-summary-unknown-key-is-refused', '?country=TH&page=2'],
      ];
      it.each(steps)('%s', (name, query) => runStep(name, summary(query)));

      const team: Array<[string, string, Row]> = [
        ['66-country-team-summary-lists-its-own-tabs', '?country=TH', THAILAND],
        ['67-country-team-is-refused-another-market', '?country=SG', THAILAND],
      ];
      it.each(team)('%s', (name, query, as) =>
        runStep(name, summary(query), { as }),
      );
    });

    describe('get', () => {
      step('70-brand-page-for-a-country-tab', page(AL, 'TH'));
      step('71-brand-page-for-the-all-tab', page(AL, 'ALL'));
      step('72-brand-page-all-tab-spelled-global', page(AL, 'GLOBAL'));
      step('73-brand-page-for-another-country-tab', page(AL, 'SG'));
      step('74-brand-page-country-spelled-in-lower-case', page(AL, 'th'));
      step('75-brand-page-of-a-brand-with-two-programmes', page(BE, 'TH'));
      step('76-brand-page-of-a-brand-with-one-programme', page(DE, 'TH'));
      step('77-brand-page-with-an-upsize-window-that-is-live', page(ZE, 'TH'));
      step('78-brand-page-unknown-brand-is-not-found', page(99, 'TH'));
      step(
        '79-brand-page-bad-brand-id-is-refused',
        get(`${ROUTE}/not-an-id/TH`),
      );
      step(
        '80-brand-page-country-served-only-by-a-worldwide-link-is-found',
        page(AL, 'MY'),
      );
      step(
        '80b-brand-page-country-the-brand-has-no-programme-in-is-not-found',
        page(BE, 'SG'),
      );
      step(
        '81-brand-page-of-a-brand-with-no-programme-in-the-country-is-not-found',
        page(EP, 'TH'),
      );
      step(
        '81b-brand-page-all-tab-of-a-brand-with-no-programme-is-not-found',
        page(EP, 'ALL'),
      );
      step(
        '82-brand-page-country-that-is-not-a-market-is-refused',
        page(AL, '12'),
      );
      step(
        '83-brand-page-without-a-fee-row-uses-the-default-fee',
        page(AL, 'TH'),
      );
      step('84-brand-page-with-a-fee-row', page(AL, 'TH'), {
        more: { fee: [feeRate(20)] },
      });
      step(
        '85-brand-page-with-a-fee-row-out-of-range-uses-the-default-fee',
        page(AL, 'TH'),
        {
          more: { fee: [feeRate(120)] },
        },
      );
      step('86-brand-page-with-a-stored-main-link', page(AL, 'TH'), {
        more: {
          brands: [
            pageBrand(AL, 'Synthetic Brand Alpha', {
              logo: logoOf('alpha'),
              main_links: [{ country: 'TH', offer_id: offerId(1), ...stamp() }],
            }),
          ],
        },
      });
      step('87-brand-page-with-a-stored-all-tab-pick', page(AL, 'ALL'), {
        more: {
          brands: [
            pageBrand(AL, 'Synthetic Brand Alpha', {
              logo: logoOf('alpha'),
              main_links: [
                { country: 'ALL', offer_id: offerId(2), ...stamp() },
              ],
            }),
          ],
        },
      });
      step('88-brand-page-with-a-saved-order', page(AL, 'TH'), {
        more: {
          brands: [
            pageBrand(AL, 'Synthetic Brand Alpha', {
              logo: logoOf('alpha'),
              program_orders: [
                {
                  country: 'TH',
                  offer_ids: [offerId(2), offerId(1), offerId(8)],
                  in_use_offer_id: offerId(2),
                  ...stamp(),
                },
              ],
            }),
          ],
        },
      });
      step('89-brand-page-of-the-top-brands-holder', page(BE, 'TH'));
    });

    describe('get by a country team', () => {
      step('90-country-team-reads-a-page-of-its-market', page(AL, 'TH'), {
        as: THAILAND,
      });
      step('91-country-team-is-refused-another-market', page(AL, 'SG'), {
        as: THAILAND,
      });
      step('92-country-team-is-refused-the-all-tab', page(AL, 'ALL'), {
        as: THAILAND,
      });
      step(
        '93-country-team-reads-a-brand-wholly-in-its-market',
        page(BE, 'TH'),
        {
          as: THAILAND,
        },
      );
      step(
        '95-country-team-reads-a-page-where-top-brands-would-move-outside-its-market',
        page(AL, 'TH'),
        {
          as: THAILAND,
          more: {
            // A Singapore link holds Top Brands and is the main link nowhere.
            offers: [
              link(9, {
                brand_id: brandId(AL),
                countries_iso: ['SG'],
                extra_store: true,
              }),
            ],
          },
        },
      );
      step('94-region-team-is-refused-the-all-tab', page(AL, 'ALL'), {
        as: REGION,
      });
    });

    // What the base seeds do not reach: each step brings the rows it needs.
    describe('reads of rows the base seeds do not hold', () => {
      const bare = (row: Row, ...keys: string[]): Row => {
        const copy = { ...row };
        for (const key of keys) delete copy[key];
        return copy;
      };
      const inAlpha = (n: number, row: Row = {}): Row =>
        link(n, { brand_id: brandId(AL), ...row });

      step(
        '55-list-shows-the-first-category-of-a-link-in-no-brand',
        list('?country=TH&search=link%2015'),
        { more: { offers: [link(15, { categories: 'Fashion, Beauty' })] } },
      );
      step(
        '55b-list-shows-the-category-an-admin-turned-on-for-a-link-in-no-brand',
        list('?country=TH&search=link%2015'),
        {
          more: {
            offers: [
              link(15, {
                categories: 'Beauty',
                offer_display_tags: {
                  brand_category_enabled: true,
                  brand_category_label: 'Synthetic Label',
                },
              }),
            ],
          },
        },
      );
      step(
        '56-list-brand-with-only-switched-off-programmes-is-inactive',
        list('?country=TH&status=inactive'),
        { more: piWorld },
      );
      step(
        '57-list-brand-with-no-name-is-shown-by-the-name-of-its-first-programme',
        list('?country=TH&search=link%2045'),
        {
          more: {
            brands: [
              bare(
                pageBrand(OM, '', { brand_slug: 'synthetic-omicron' }),
                'brand_name',
              ),
            ],
            offers: [
              link(45, { brand_id: brandId(OM) }),
              link(46, { brand_id: brandId(OM), source: 'involve' }),
            ],
          },
        },
      );
      step(
        '59-list-shows-links-in-no-brand-by-their-display-name-or-id',
        list('?country=TH'),
        {
          more: {
            offers: [
              link(21, {
                source: 'zeta_net',
                offer_name: undefined,
                offer_name_display: 'Synthetic Display 21',
              }),
              link(22, { offer_name: undefined }),
              link(23, { source: undefined }),
            ],
          },
        },
      );

      step('68-summary-with-no-programmes-at-all', summary('?country=TH'), {
        around: async (go) => {
          await side.collection(collectionOf(Offer.name)).deleteMany({});
          await go();
        },
      });
      step(
        '69-summary-counts-a-brand-with-only-switched-off-programmes',
        summary('?country=TH'),
        { more: piWorld },
      );

      step('96-brand-page-shows-a-cap-in-its-own-currency', page(AL, 'TH'), {
        more: {
          offers: [
            inAlpha(1, {
              logo: logoOf('l1'),
              commission_store: 6.5,
              max_cap: 1500,
              cap_currency: 'USD',
            }),
            inAlpha(2, {
              source: 'involve',
              commission_store: 5.5,
              max_cap: 800,
              currency: 'USD',
            }),
            inAlpha(8, {
              source: 'involve',
              cashback_allowed: undefined,
              commission_store: 3.5,
              flow_type: 'two_step',
            }),
          ],
        },
      });
      step(
        '97-brand-page-shows-when-a-partner-hid-a-programme-given-as-text',
        page(AL, 'TH'),
        {
          more: {
            offers: [
              inAlpha(6, {
                source: 'impact',
                partner_availability: 'unavailable',
                partner_hidden_at: '2026-11-12T03:00:00.000Z',
              }),
            ],
          },
        },
      );
      step(
        '97b-brand-page-shows-when-a-partner-hid-a-programme-given-as-a-date',
        page(AL, 'TH'),
        {
          more: {
            offers: [
              inAlpha(6, {
                source: 'impact',
                partner_availability: 'unavailable',
                partner_hidden_at: new Date('2026-11-12T03:00:00.000Z'),
              }),
            ],
          },
        },
      );
      const file = (url: string, name: string): Row => ({
        provider: 'legacy-unverified',
        ownership: 'legacy-unverified',
        url,
        original_name: name,
        uploaded_at: new Date('2026-11-05T05:00:00.000Z'),
        width: 64,
        height: 64,
        size_bytes: 1024,
      });
      step(
        '98-brand-page-shows-the-file-facts-of-the-brand-logo-and-cover',
        page(AL, 'TH'),
        {
          more: {
            brands: [
              pageBrand(AL, 'Synthetic Brand Alpha', {
                logo: logoOf('alpha'),
                logo_asset: file(logoOf('alpha'), 'alpha-logo.png'),
                banner: mediaUrl('alpha-cover.png'),
                banner_asset: file(
                  mediaUrl('alpha-cover.png'),
                  'alpha-cover.png',
                ),
              }),
            ],
          },
        },
      );
      step(
        '96b-brand-page-reads-its-category-from-the-link-the-all-tab-picked',
        page(AL, 'TH'),
        {
          more: {
            brands: [
              pageBrand(AL, 'Synthetic Brand Alpha', {
                logo: logoOf('alpha'),
                main_links: [
                  { country: 'ALL', offer_id: offerId(2), ...stamp() },
                ],
              }),
            ],
            offers: [
              inAlpha(2, {
                source: 'involve',
                commission_store: 5.5,
                categories: 'Fashion, Beauty',
              }),
            ],
          },
        },
      );
      step(
        '96c-brand-page-shows-the-category-label-an-admin-turned-on',
        page(AL, 'TH'),
        {
          more: {
            brands: [
              pageBrand(AL, 'Synthetic Brand Alpha', {
                logo: logoOf('alpha'),
                main_links: [
                  { country: 'ALL', offer_id: offerId(2), ...stamp() },
                ],
              }),
            ],
            offers: [
              inAlpha(2, {
                source: 'involve',
                commission_store: 5.5,
                categories: 'Beauty',
                offer_display_tags: {
                  brand_category_enabled: true,
                  brand_category_label: 'Synthetic Label',
                },
              }),
            ],
          },
        },
      );
      step(
        '96d-brand-page-country-tabs-follow-the-markets-then-a-to-z',
        page(XI, 'TH'),
        {
          more: {
            brands: [pageBrand(XI, 'Synthetic Brand Xi')],
            // Japan, Thailand, Korea: the sort puts the tabs in the order of the
            // markets (Thailand first), then the others from A to Z.
            offers: [
              link(40, { brand_id: brandId(XI), countries_iso: ['JP'] }),
              link(42, { brand_id: brandId(XI) }),
              link(41, { brand_id: brandId(XI), countries_iso: ['KR'] }),
            ],
          },
        },
      );
      const logoRecord = (extra: Row): Row => ({
        provider: 'legacy-unverified',
        ownership: 'legacy-unverified',
        ...extra,
      });
      const withLogoRecord = (record: Row): World => ({
        brands: [
          pageBrand(AL, 'Synthetic Brand Alpha', {
            logo: logoOf('alpha'),
            logo_asset: record,
          }),
        ],
      });
      step(
        '98b-brand-page-names-the-logo-file-from-its-address-when-the-record-has-no-name',
        page(AL, 'TH'),
        {
          more: withLogoRecord(logoRecord({ url: logoOf('alpha') })),
        },
      );
      step(
        '98c-brand-page-names-the-logo-file-from-a-short-address-when-the-saved-name-is-a-folder',
        page(AL, 'TH'),
        {
          more: withLogoRecord(
            logoRecord({ url: 'alpha-short.png', original_name: 'folder/' }),
          ),
        },
      );
      step(
        '98d-brand-page-shows-no-logo-file-when-the-record-has-an-address-that-is-not-one',
        page(AL, 'TH'),
        { more: withLogoRecord(logoRecord({ url: 'https://' })) },
      );
      step(
        '98e-brand-page-leaves-out-file-facts-that-are-not-whole-positive-numbers-or-a-date',
        page(AL, 'TH'),
        {
          more: withLogoRecord(
            logoRecord({
              url: logoOf('alpha'),
              original_name: 'alpha-logo.png',
              width: 0,
              height: 'tall',
              size_bytes: 1.5,
              uploaded_at: 'not a date',
            }),
          ),
        },
      );
      step(
        '98f-brand-page-shows-no-logo-file-when-the-record-has-no-address-and-no-name',
        page(AL, 'TH'),
        { more: withLogoRecord(logoRecord({})) },
      );
      step(
        '98g-brand-page-shows-no-logo-file-when-the-address-ends-in-a-slash',
        page(AL, 'TH'),
        { more: withLogoRecord(logoRecord({ url: mediaUrl('') })) },
      );
      step(
        '96e-brand-page-shows-no-rate-for-links-with-no-commission',
        page(AL, 'TH'),
        {
          more: {
            offers: [
              inAlpha(1, { logo: logoOf('l1'), commission_store: 0 }),
              inAlpha(2, { source: 'involve', commission_store: undefined }),
            ],
          },
        },
      );
      step(
        '96f-brand-page-takes-its-info-from-the-first-link-when-none-is-live',
        page(PI, 'TH'),
        { more: piWorld },
      );
      step(
        '99d-brand-page-answers-500-when-a-stored-main-link-has-a-save-time-that-is-not-a-date',
        page(AL, 'TH'),
        {
          more: {
            brands: [
              pageBrand(AL, 'Synthetic Brand Alpha', {
                logo: logoOf('alpha'),
                main_links: [
                  { country: 'TH', offer_id: offerId(1) },
                  {
                    country: 'TH',
                    offer_id: offerId(2),
                    set_by: 'seed-admin',
                    set_at: 'not a date',
                  },
                ],
              }),
            ],
          },
        },
      );
      step(
        '99g-brand-page-reads-stored-main-links-that-have-no-save-time-and-takes-the-later-one',
        page(AL, 'TH'),
        {
          more: {
            brands: [
              pageBrand(AL, 'Synthetic Brand Alpha', {
                logo: logoOf('alpha'),
                main_links: [
                  { country: 'TH', offer_id: offerId(1) },
                  { country: 'TH', offer_id: offerId(2) },
                ],
              }),
            ],
          },
        },
      );
      step(
        '99e-brand-page-all-tab-of-a-brand-with-no-name-and-no-programme-is-not-found',
        page(RHO, 'ALL'),
        {
          more: {
            brands: [
              bare(
                pageBrand(RHO, '', { brand_slug: 'synthetic-rho' }),
                'brand_name',
              ),
            ],
          },
        },
      );
      step(
        '99f-brand-page-with-four-saved-orders-for-one-country-reads-the-latest',
        page(AL, 'TH'),
        {
          more: {
            brands: [
              pageBrand(AL, 'Synthetic Brand Alpha', {
                logo: logoOf('alpha'),
                program_orders: [
                  // A save time that is not a date, an older one, the latest
                  // and none at all: the latest decides.
                  {
                    country: 'TH',
                    offer_ids: [1, 2, 8, 10, 3, 4, 5, 6, 7].map((n) =>
                      offerId(n),
                    ),
                    in_use_offer_id: offerId(1),
                    set_by: 'seed-admin',
                    set_at: 'not a date',
                  },
                  {
                    country: 'TH',
                    offer_ids: [8, 1, 2, 10, 3, 4, 5, 6, 7].map((n) =>
                      offerId(n),
                    ),
                    in_use_offer_id: offerId(8),
                    ...stamp('seed-admin', '2026-11-10T05:00:00.000Z'),
                  },
                  {
                    country: 'TH',
                    offer_ids: [2, 1, 8, 10, 3, 4, 5, 6, 7].map((n) =>
                      offerId(n),
                    ),
                    in_use_offer_id: offerId(2),
                    ...stamp('seed-admin', '2026-11-12T05:00:00.000Z'),
                  },
                  {
                    country: 'TH',
                    offer_ids: [10, 8, 1, 2, 3, 4, 5, 6, 7].map((n) =>
                      offerId(n),
                    ),
                    in_use_offer_id: offerId(10),
                    set_by: 'seed-admin',
                  },
                ],
              }),
            ],
          },
        },
      );
      step(
        '96g-brand-page-orders-two-programmes-of-the-same-name-and-rate-by-their-ids',
        page(TW, 'TH'),
        {
          more: {
            brands: [pageBrand(TW, 'Synthetic Brand Twin')],
            // The higher id is inserted first: only the sort by id puts the
            // lower one first.
            offers: [47, 46].map((n) =>
              link(n, {
                brand_id: brandId(TW),
                offer_name: 'Synthetic Twin Link',
                commission_store: 4.5,
              }),
            ),
          },
        },
      );
      step(
        '96h-brand-page-with-a-saved-order-of-programmes-that-cannot-serve-has-no-primary-in-use',
        page(PI, 'TH'),
        {
          more: {
            brands: [
              pageBrand(PI, 'Synthetic Brand Pi', {
                program_orders: [
                  {
                    country: 'TH',
                    offer_ids: [offerId(43), offerId(44)],
                    in_use_offer_id: null,
                    ...stamp(),
                  },
                ],
              }),
            ],
            offers: piWorld.offers,
          },
        },
      );
      step(
        '99-brand-page-with-three-stored-main-links-for-one-country-reads-the-latest',
        page(AL, 'TH'),
        {
          more: {
            brands: [
              pageBrand(AL, 'Synthetic Brand Alpha', {
                logo: logoOf('alpha'),
                main_links: [
                  {
                    country: 'TH',
                    offer_id: offerId(1),
                    ...stamp('seed-admin', '2026-11-12T05:00:00.000Z'),
                  },
                  {
                    country: 'TH',
                    offer_id: offerId(2),
                    ...stamp('seed-admin', '2026-11-10T05:00:00.000Z'),
                  },
                  {
                    country: 'TH',
                    offer_id: offerId(8),
                    ...stamp('seed-admin', '2026-11-14T05:00:00.000Z'),
                  },
                ],
              }),
            ],
          },
        },
      );
      step(
        '99b-brand-page-with-a-saved-order-that-lists-no-link',
        page(AL, 'TH'),
        {
          more: {
            brands: [
              pageBrand(AL, 'Synthetic Brand Alpha', {
                logo: logoOf('alpha'),
                program_orders: [
                  { country: 'TH', in_use_offer_id: null, ...stamp() },
                ],
              }),
            ],
          },
        },
      );
      step(
        '99c-brand-page-of-a-brand-with-no-name-and-no-programme-is-not-found',
        page(RHO, 'TH'),
        {
          more: {
            brands: [
              bare(
                pageBrand(RHO, '', { brand_slug: 'synthetic-rho' }),
                'brand_name',
              ),
            ],
          },
        },
      );
    });

    // -----------------------------------------------------------------------
    // The write routes: brand info, main link and order, in each world
    // -----------------------------------------------------------------------

    const modelOf = (name: string) =>
      connection().model(name) as unknown as object;
    const rows = (model: string) => side.collection(collectionOf(model));
    const alpha = (extra: Row = {}): Row =>
      pageBrand(AL, 'Synthetic Brand Alpha', {
        logo: logoOf('alpha'),
        ...extra,
      });
    const beta = (extra: Row = {}): Row =>
      pageBrand(BE, 'Synthetic Brand Beta', extra);
    const mains = (...pairs: Array<[string, number]>) =>
      pairs.map(([country, o]) => ({
        country,
        offer_id: offerId(o),
        ...stamp(),
      }));
    const savedOrder = (
      country: string,
      offerNumbers: number[],
      inUse: number | null,
    ) => ({
      country,
      offer_ids: offerNumbers.map((o) => offerId(o)),
      in_use_offer_id: inUse === null ? null : offerId(inUse),
      ...stamp(),
    });
    /** Alpha's Thai order, saved: the two live links first. */
    const ALPHA_ORDER = [2, 1, 8, 10, 3, 4, 5, 6, 7];

    /** The writes of a route, each as the spy that makes it fail. */
    const writes = {
      offersMany: () => failCalls(modelOf(Offer.name), 'updateMany', [1]),
      brandById: () => failCalls(modelOf(Brand.name), 'findByIdAndUpdate', [1]),
      brandUpdate: () => failCalls(modelOf(Brand.name), 'updateOne', [1]),
      activity: () => failCalls(AdminActivityService.prototype, 'append', [1]),
    };

    function writeSteps(label: 'legacy' | 'enforced', base: number): void {
      const once = label === 'legacy';
      const name = (k: number, what: string) =>
        `${String(base + k)}-${label}-${what}`;
      const it1 = (
        k: number,
        what: string,
        req:
          RecordedRequest | (() => Promise<RecordedRequest> | RecordedRequest),
        opts: Omit<NonNullable<Parameters<typeof runStep>[2]>, 'state'> = {},
      ) => {
        const full = name(k, what);
        it(full, () =>
          runStep(full, req, {
            ...opts,
            state: label === 'enforced' ? 'ready' : 'none',
          }),
        );
      };

      describe(`brand info (${label})`, () => {
        it1(
          1,
          'name-is-written-into-every-link-of-the-brand',
          patch(AL, 'TH', { name: 'Synthetic Brand Alpha Renamed' }),
        );
        it1(
          2,
          'platform-flag-is-written-into-every-link',
          patch(AL, 'TH', { platform: true }),
        );
        it1(
          3,
          'display-tags-are-written-into-every-link',
          patch(AL, 'TH', {
            offer_display_tags: {
              brand_category_enabled: true,
              brand_category_label: 'Synthetic Category',
            },
          }),
        );
        it1(
          4,
          'slug-alone-is-written-on-the-brand-and-the-old-one-is-kept',
          patch(AL, 'TH', { slug: 'synthetic-new-slug' }),
        );
        it1(
          5,
          'slug-and-name-together',
          patch(AL, 'TH', {
            slug: 'synthetic-new-slug',
            name: 'Synthetic Brand Alpha Renamed',
          }),
        );
        it1(
          6,
          'slug-unchanged-with-a-name-writes-only-the-name',
          patch(AL, 'TH', {
            slug: 'synthetic-brand-alpha',
            name: 'Synthetic Brand Alpha Renamed',
          }),
        );
        it1(
          7,
          'slug-spelled-with-capitals-and-spaces-is-normalized',
          patch(AL, 'TH', { slug: '  Synthetic New Slug ' }),
        );
        it1(
          8,
          'all-tab-writes-the-same-brand-info',
          patch(AL, 'ALL', { name: 'Synthetic Brand Alpha Renamed' }),
        );
        it1(
          9,
          'top-brands-on-with-a-main-link-moves-the-holder',
          patch(AL, 'TH', { top_brands: true }),
          { more: { brands: [alpha({ main_links: mains(['TH', 1]) })] } },
        );
        it1(
          10,
          'top-brands-on-with-no-main-link-is-refused',
          patch(HE, 'TH', { top_brands: true }),
        );
        it1(
          11,
          'top-brands-off-releases-the-holder',
          patch(BE, 'TH', { top_brands: false }),
        );
        it1(
          12,
          'top-brands-on-follows-the-main-link-of-a-brand-in-top-brands',
          patch(BE, 'TH', { top_brands: true }),
          { more: { brands: [beta({ main_links: mains(['TH', 12]) })] } },
        );
        it1(
          13,
          'top-brands-and-name-together',
          patch(BE, 'TH', {
            name: 'Synthetic Brand Beta Renamed',
            top_brands: true,
          }),
          { more: { brands: [beta({ main_links: mains(['TH', 12]) })] } },
        );
        it1(
          14,
          'top-brands-full-puts-back-the-moves-already-made',
          patch(BE, 'TH', { top_brands: true }),
          {
            more: { brands: [beta({ main_links: mains(['TH', 12]) })] },
            failTopBrandsOn: [2],
          },
        );
        it1(15, 'nothing-to-save-is-refused', patch(AL, 'TH', {}));
        it1(16, 'blank-name-is-refused', patch(AL, 'TH', { name: '   ' }));
        it1(
          17,
          'slug-with-no-letter-or-number-is-refused',
          patch(AL, 'TH', { slug: '!!!' }),
        );
        it1(
          18,
          'slug-held-by-another-brand-is-refused',
          patch(AL, 'TH', { slug: 'synthetic-brand-beta' }),
        );
        it1(
          19,
          'slug-held-as-a-former-slug-is-refused',
          patch(AL, 'TH', { slug: 'synthetic-old-zeta' }),
        );
        it1(
          20,
          'country-team-is-refused-a-brand-with-links-outside-its-market',
          patch(AL, 'TH', { name: 'Synthetic Brand Alpha Renamed' }),
          { as: THAILAND },
        );
        it1(
          21,
          'country-team-saves-a-brand-wholly-in-its-market',
          patch(BE, 'TH', { name: 'Synthetic Brand Beta Renamed' }),
          { as: THAILAND },
        );
        it1(
          22,
          'country-team-is-refused-the-all-tab',
          patch(BE, 'ALL', { name: 'Synthetic Brand Beta Renamed' }),
          { as: THAILAND },
        );
        it1(
          23,
          'top-brands-on-for-a-brand-already-in-top-brands-with-no-main-link-writes-only-the-name',
          patch(BE, 'TH', {
            name: 'Synthetic Brand Beta Renamed',
            top_brands: true,
          }),
        );
        if (once) {
          const refused: Array<[number, string, RecordedRequest]> = [
            [
              30,
              'viewer-is-refused-on-a-superadmin-route',
              patch(AL, 'TH', { name: 'X' }),
            ],
            [
              31,
              'name-over-120-characters-is-refused',
              patch(AL, 'TH', { name: 'S'.repeat(121) }),
            ],
            [
              32,
              'slug-over-120-characters-is-refused',
              patch(AL, 'TH', { slug: 's'.repeat(121) }),
            ],
            [
              33,
              'top-brands-that-is-not-a-boolean-is-refused',
              patch(AL, 'TH', { top_brands: 'yes' }),
            ],
            [
              34,
              'platform-that-is-not-a-boolean-is-refused',
              patch(AL, 'TH', { platform: 'yes' }),
            ],
            [
              35,
              'tags-that-are-a-list-are-refused',
              patch(AL, 'TH', { offer_display_tags: [] }),
            ],
            [36, 'unknown-key-is-refused', patch(AL, 'TH', { colour: 'red' })],
            [37, 'unknown-brand-is-not-found', patch(99, 'TH', { name: 'X' })],
            [
              38,
              'brand-id-that-is-not-an-id-is-refused',
              {
                method: 'PATCH',
                path: `${ROUTE}/not-an-id/TH`,
                body: { name: 'X' },
              },
            ],
            [
              39,
              'country-the-brand-has-no-programme-in-is-not-found',
              patch(BE, 'SG', { name: 'X' }),
            ],
          ];
          it.each(
            refused.map(
              ([k, what, req]) =>
                [name(k, what), req, what.startsWith('viewer')] as const,
            ),
          )('%s', (full, req, viewer) =>
            runStep(full, req, viewer ? { as: { role: 'viewer' } } : {}),
          );
        }
      });

      describe(`brand info, every write failing alone (${label})`, () => {
        it1(
          50,
          'info-write-fails-and-nothing-else-runs',
          patch(AL, 'TH', {
            name: 'Synthetic Brand Alpha Renamed',
            slug: 'synthetic-new-slug',
          }),
          { around: failing(writes.offersMany) },
        );
        it1(
          51,
          'slug-write-fails-after-the-info-was-written',
          patch(AL, 'TH', {
            name: 'Synthetic Brand Alpha Renamed',
            slug: 'synthetic-new-slug',
          }),
          { around: failing(writes.brandById) },
        );
        it1(
          52,
          'brand-gone-before-the-slug-write-answers-not-found',
          patch(AL, 'TH', { slug: 'synthetic-new-slug' }),
          {
            around: async (go) => {
              // The brand is deleted after the slug was checked and just
              // before it is written: the write finds no brand.
              const brandModel = modelOf(Brand.name) as Record<
                string,
                (...args: unknown[]) => { exec: () => Promise<unknown> }
              >;
              const original = brandModel.findByIdAndUpdate;
              const spy = jest
                .spyOn(brandModel, 'findByIdAndUpdate')
                .mockImplementation(function (this: unknown, ...args) {
                  return {
                    exec: async () => {
                      await rows(Brand.name).deleteOne({ _id: brandId(AL) });
                      return original.apply(this, args).exec();
                    },
                  };
                });
              try {
                await go();
              } finally {
                spy.mockRestore();
              }
            },
          },
        );
        it1(
          53,
          'top-brands-call-fails-after-the-info-and-the-slug-were-written',
          patch(BE, 'TH', {
            name: 'Synthetic Brand Beta Renamed',
            slug: 'synthetic-beta-new',
            top_brands: true,
          }),
          {
            more: { brands: [beta({ main_links: mains(['TH', 12]) })] },
            failTopBrandsOn: [1],
          },
        );
        it1(
          54,
          'history-line-fails-after-the-writes-and-the-writes-stay',
          patch(AL, 'TH', { name: 'Synthetic Brand Alpha Renamed' }),
          { around: failing(writes.activity) },
        );
        it1(
          55,
          'top-brands-full-and-a-put-back-fails-too',
          patch(BE, 'TH', { top_brands: true }),
          {
            more: {
              brands: [beta({ main_links: mains(['TH', 12]) })],
              // A second link of Beta in Top Brands: two links let go, so two
              // moves are made before the third is refused, and two are put
              // back. One put-back would not show that the rest still run.
              offers: [
                link(48, {
                  brand_id: brandId(BE),
                  extra_store: true,
                  commission_store: 4.5,
                }),
              ],
            },
            // Calls 1 and 2 let links 11 and 48 go; call 3 takes link 12 and is
            // refused. The put-backs run newest first: call 4 (link 48) is
            // refused and swallowed, call 5 (link 11) still goes out.
            failTopBrandsOn: [3],
            failPutBackOn: [4],
          },
        );
      });

      describe(`main link (${label})`, () => {
        it1(
          60,
          'country-tab-pick-saves-the-main-link-and-a-history-line',
          mainLink(AL, 'TH', 2),
        );
        it1(
          61,
          'country-pick-replaces-the-countrys-own-pick',
          mainLink(AL, 'TH', 2),
          { more: { brands: [alpha({ main_links: mains(['TH', 1]) })] } },
        );
        it1(
          62,
          'all-tab-pick-saves-the-brand-wide-pick',
          mainLink(AL, 'ALL', 1),
        );
        it1(
          63,
          'all-tab-pick-of-a-worldwide-link-covers-every-country',
          mainLink(AL, 'ALL', 10),
        );
        it1(
          64,
          'all-tab-pick-keeps-the-old-pick-where-it-still-decides',
          mainLink(AL, 'ALL', 1),
          { more: { brands: [alpha({ main_links: mains(['ALL', 10]) })] } },
        );
        it1(
          65,
          'pick-in-a-country-with-a-saved-order-leads-that-order',
          mainLink(AL, 'TH', 1),
          {
            more: {
              brands: [
                alpha({ program_orders: [savedOrder('TH', ALPHA_ORDER, 2)] }),
              ],
            },
          },
        );
        it1(66, 'pick-moves-top-brands-with-it', mainLink(BE, 'TH', 12));
        it1(
          67,
          'top-brands-move-fails-and-the-moves-made-are-put-back',
          mainLink(BE, 'TH', 12),
          { failTopBrandsOn: [2] },
        );
        it1(
          68,
          'brand-write-fails-after-top-brands-moved-and-top-brands-is-put-back',
          mainLink(BE, 'TH', 12),
          { around: failing(writes.brandUpdate) },
        );
        it1(
          69,
          'history-line-fails-and-the-pick-stays',
          mainLink(AL, 'TH', 2),
          { around: failing(writes.activity) },
        );
        it1(70, 'country-team-picks-in-its-market', mainLink(BE, 'TH', 12), {
          as: THAILAND,
        });
        if (once) {
          it1(
            71,
            'pick-of-a-link-that-is-not-live-is-refused',
            mainLink(AL, 'TH', 3),
          );
          it1(
            72,
            'pick-of-a-link-the-partner-gave-no-cashback-is-refused',
            mainLink(AL, 'TH', 7),
          );
          it1(
            73,
            'pick-of-a-link-with-cashback-unanswered-is-refused-with-a-code',
            mainLink(AL, 'TH', 8),
          );
          it1(74, 'pick-of-a-waiting-link-is-refused', mainLink(AL, 'TH', 4));
          it1(
            75,
            'pick-of-a-link-of-another-brand-is-not-found',
            mainLink(AL, 'TH', 11),
          );
          it1(
            76,
            'pick-of-a-link-outside-the-country-is-not-found',
            mainLink(AL, 'TH', 9),
          );
          it1(
            77,
            'pick-of-an-unknown-link-is-not-found',
            mainLink(AL, 'TH', hex(offerId(99))),
          );
          it1(
            78,
            'pick-of-an-id-that-is-not-an-id-is-refused',
            mainLink(AL, 'TH', 'not-an-id'),
          );
          it1(
            79,
            'viewer-is-refused-on-a-superadmin-route',
            mainLink(AL, 'TH', 2),
            { as: { role: 'viewer' } },
          );
          it1(
            80,
            'country-team-is-refused-a-worldwide-link',
            mainLink(AL, 'TH', 10),
            { as: THAILAND },
          );
          it1(
            81,
            'country-team-is-refused-the-all-tab',
            mainLink(BE, 'ALL', 12),
            { as: THAILAND },
          );
          it1(
            82,
            'country-team-is-refused-when-top-brands-would-move-outside-its-markets',
            mainLink(AL, 'TH', 2),
            {
              as: THAILAND,
              more: {
                // A Singapore link holds Top Brands and is the main link
                // nowhere: the save would take it away, outside the team's
                // market.
                offers: [
                  link(9, {
                    brand_id: brandId(AL),
                    countries_iso: ['SG'],
                    extra_store: true,
                  }),
                ],
                brands: [alpha({ main_links: mains(['TH', 1]) })],
              },
            },
          );
        }
        if (once) {
          it1(
            83,
            'pick-of-an-unknown-link-on-the-all-tab-is-not-found',
            mainLink(AL, 'ALL', hex(offerId(99))),
          );
        }
      });

      describe(`order (${label})`, () => {
        const saved = (extra: Row = {}) => ({
          brands: [
            alpha({
              program_orders: [savedOrder('TH', ALPHA_ORDER, 2)],
              ...extra,
            }),
          ],
        });
        it1(100, 'first-move-must-pick-the-primary', order(AL, 'TH', 2, 1));
        it1(
          101,
          'first-order-is-saved-by-making-a-program-primary',
          order(AL, 'TH', 1, 0),
        );
        it1(
          102,
          'moving-a-program-keeps-the-primary-and-saves-the-order',
          order(AL, 'TH', 8, 1),
          { more: saved() },
        );
        it1(
          103,
          'moving-a-program-to-primary-changes-the-main-link-too',
          order(AL, 'TH', 1, 0),
          { more: saved() },
        );
        it1(
          104,
          'program-kept-in-its-place-changes-nothing',
          order(AL, 'TH', 2, 0),
          { more: saved() },
        );
        it1(105, 'moving-a-program-to-the-last-place', order(AL, 'TH', 1, 8), {
          more: saved(),
        });
        it1(
          106,
          'moving-the-primary-away-hands-over-to-the-next-program',
          order(AL, 'TH', 2, 2),
          { more: saved() },
        );
        it1(107, 'top-brands-follows-the-new-primary', order(BE, 'TH', 12, 0), {
          more: {
            brands: [
              beta({ program_orders: [savedOrder('TH', [11, 12], 11)] }),
            ],
          },
        });
        it1(
          108,
          'top-brands-move-fails-and-the-moves-made-are-put-back',
          order(BE, 'TH', 12, 0),
          {
            more: {
              brands: [
                beta({ program_orders: [savedOrder('TH', [11, 12], 11)] }),
              ],
            },
            failTopBrandsOn: [2],
          },
        );
        it1(
          109,
          'brand-write-fails-after-top-brands-moved-and-top-brands-is-put-back',
          order(BE, 'TH', 12, 0),
          {
            more: {
              brands: [
                beta({ program_orders: [savedOrder('TH', [11, 12], 11)] }),
              ],
            },
            around: failing(writes.brandUpdate),
          },
        );
        it1(
          110,
          'order-write-fails-when-the-primary-stays',
          order(AL, 'TH', 8, 1),
          { more: saved(), around: failing(writes.brandUpdate) },
        );
        it1(
          111,
          'history-line-fails-and-the-order-stays',
          order(AL, 'TH', 8, 1),
          { more: saved(), around: failing(writes.activity) },
        );
        it1(
          112,
          'country-team-reorders-in-its-market',
          order(BE, 'TH', 12, 0),
          {
            more: {
              brands: [
                beta({ program_orders: [savedOrder('TH', [11, 12], 11)] }),
              ],
            },
            as: THAILAND,
          },
        );
        if (once) {
          it1(113, 'place-over-the-last-is-refused', order(AL, 'TH', 2, 50));
          it1(
            114,
            'all-tab-is-refused-because-an-order-is-per-country',
            order(AL, 'ALL', 2, 0),
          );
          it1(
            115,
            'program-of-another-brand-is-not-found',
            order(AL, 'TH', 11, 0),
            { more: saved() },
          );
          it1(
            116,
            'new-primary-that-is-not-live-is-refused-with-its-name',
            order(AL, 'TH', 2, 1),
            {
              more: {
                brands: [
                  alpha({
                    program_orders: [
                      savedOrder('TH', [2, 3, 1, 8, 10, 4, 5, 6, 7], 2),
                    ],
                  }),
                ],
              },
            },
          );
          it1(
            117,
            'program-moved-to-primary-that-is-not-live-is-refused',
            order(AL, 'TH', 3, 0),
            { more: saved() },
          );
          it1(118, 'place-below-zero-is-refused', order(AL, 'TH', 2, -1));
          it1(
            119,
            'place-that-is-not-a-whole-number-is-refused',
            order(AL, 'TH', 2, 1.5),
          );
          it1(120, 'place-over-99-is-refused', order(AL, 'TH', 2, 100));
          it1(
            121,
            'place-that-is-not-a-number-is-refused',
            order(AL, 'TH', 2, 'first'),
          );
          it1(
            122,
            'program-id-that-is-not-an-id-is-refused',
            order(AL, 'TH', 'not-an-id', 0),
          );
          it1(
            123,
            'viewer-is-refused-on-a-superadmin-route',
            order(AL, 'TH', 2, 0),
            { as: { role: 'viewer' } },
          );
          it1(
            124,
            'country-team-is-refused-a-worldwide-program',
            order(AL, 'TH', 10, 0),
            { more: saved(), as: THAILAND },
          );
        }
        it1(
          125,
          'first-order-is-saved-by-keeping-the-only-live-program-in-its-place',
          order(DE, 'TH', 14, 0),
        );
        it1(
          128,
          'moving-a-program-to-the-12th-place-says-12th',
          order(AL, 'TH', 1, 11),
          {
            more: {
              brands: [
                alpha({
                  program_orders: [
                    savedOrder('TH', [...ALPHA_ORDER, 24, 25, 26], 2),
                  ],
                }),
              ],
              offers: [24, 25, 26].map((n) =>
                link(n, { brand_id: brandId(AL) }),
              ),
            },
          },
        );
        if (once) {
          it1(
            127,
            'first-order-is-refused-when-the-primary-it-keeps-has-no-cashback-answer',
            order(DE, 'TH', 45, 1),
            {
              more: {
                offers: [
                  link(14, {
                    brand_id: brandId(DE),
                    commission_store: 7.5,
                    cashback_allowed: undefined,
                  }),
                  link(45, { brand_id: brandId(DE), disabled: true }),
                ],
              },
            },
          );
          it1(
            126,
            'country-team-is-refused-when-the-next-program-would-become-primary-outside-its-market',
            order(AL, 'TH', 2, 2),
            {
              more: {
                brands: [
                  alpha({
                    program_orders: [
                      savedOrder('TH', [2, 10, 1, 8, 3, 4, 5, 6, 7], 2),
                    ],
                  }),
                ],
              },
              as: THAILAND,
            },
          );
        }
      });
    }

    // (1) NO ROW in policy_integrity_states: the legacy world.
    writeSteps('legacy', 100);

    // (2) A READY ROW at version 2: the enforced world. Only the Brand info
    // save reads the row; the main-link and order saves run as before.
    writeSteps('enforced', 600);

    // (3) A ROW THAT IS NOT READY: the brand info save that writes the links
    // answers 503; the saves that do not use the switch answer as before.
    describe('the integrity switch is not ready', () => {
      const step3 = (
        n: number,
        what: string,
        req: RecordedRequest,
        opts: Omit<NonNullable<Parameters<typeof runStep>[2]>, 'state'> = {},
      ) => {
        const full = `${n}-not-ready-${what}`;
        it(full, () => runStep(full, req, { ...opts, state: 'applying' }));
      };
      step3(
        900,
        'brand-info-name-answers-503',
        patch(AL, 'TH', { name: 'Synthetic Brand Alpha Renamed' }),
      );
      step3(
        901,
        'brand-info-slug-alone-does-not-read-the-switch',
        patch(AL, 'TH', { slug: 'synthetic-new-slug' }),
      );
      step3(
        902,
        'brand-info-top-brands-alone-does-not-read-the-switch',
        patch(AL, 'TH', { top_brands: true }),
        { more: { brands: [alpha({ main_links: mains(['TH', 1]) })] } },
      );
      step3(903, 'main-link-does-not-read-the-switch', mainLink(AL, 'TH', 2));
      step3(904, 'order-does-not-read-the-switch', order(AL, 'TH', 1, 0));
      step3(905, 'a-brand-page-reads-as-before', page(AL, 'TH'));
    });
  },
);
