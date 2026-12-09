import { Module } from '@nestjs/common';
import mongoose, { Types, type Connection } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { CountriesService } from 'src/countries/countries.service';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { useAdminSlice } from 'src/test-support/admin-slice';
import { captureEveryLog } from 'src/test-support/capture-every-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import type {
  EffectSource,
  RecordedRequest,
} from 'src/test-support/recorded-response';
import {
  loggerWarningLog,
  mongoCommandLog,
} from 'src/test-support/recorded-service-call';

import { LandingRailMarketIndexReporter } from './landing-rail-market-index.reporter';
import { OfferModule } from './offer.module';
import { OfferService } from './offer.service';
import { SpecificPageBannerMarketIndexReporter } from './specific-page-banner-market-index.reporter';
import { exactCommandLog } from './testing/exact-command-log';
import { withAdminGuardAccounts } from 'src/admin/user-admin/testing/with-admin-guard-accounts';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/**
 * #6463 Part 13: the coupon reads that open no transaction, recorded on the
 * real OfferModule and a throwaway replica set before they move behind the
 * data-access layer (`npm run test:mongo`):
 *
 * - `GET /offer/get-coupon` -> `OfferService.getCoupon`, the admin list: the
 *   country scope (`Offer.distinct`), the name-or-code search, the page, the
 *   offer's name beside each coupon, and the count;
 * - `GET /offer/get-coupon-id/:offerId` -> `OfferService.getCouponId`, a
 *   shop's public coupons;
 * - `GET /offer/public-coupons` -> `OfferService.getPublicCoupons`, every live
 *   brand coupon, capped at 200 before eligibility;
 * - both public reads name the shop through `withCustomerCouponOfferNames`,
 *   which reads the linked brands;
 * - with `AUTO_BRAND_CARD_TAGS_ENABLED=1`, `GET /offer/:id` and
 *   `GET /offer/extra` read the live coupons of the offers they show
 *   (`withAutoBrandCardTags`).
 *
 * `offer-member.recorded.mongo.spec.ts` (Part 2, steps 01 to 07) and
 * `offer-admin.recorded.mongo.spec.ts` (Part 3, steps 08 and 29) record one
 * answer each. This file adds what a move could change and they do not pin:
 *
 * - the exact driver command of every step, whole and in the order its keys
 *   were sent (`exactCommandLog`), and the order the reads go out in;
 * - everything the service logs at any Nest level or through `console`;
 * - the awkward rows: a coupon whose offer is not stored, null, absent, text
 *   that is an id, text that is not an id, an offer whose name is a number, a
 *   coupon stored before its defaults, the ties of the sort, the query cap;
 * - the page values nobody clamps (0, none, a limit of 0);
 * - each read failing alone.
 *
 * The recorded clock is 15 Nov 2026 12:00 in Bangkok. The rate limit is off
 * (it has no part in the move, and Part 3 records it).
 */
@Module({
  imports: [LegalDocumentModule, OfferModule, MemberGuardAccountsModule],
})
class OfferCouponReadsRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);

const SHOP_A = idAt(1_700_400_010);
const SHOP_B = idAt(1_700_400_011);
const SHOP_C = idAt(1_700_400_012);
const SHOP_D = idAt(1_700_400_013);
const SHOP_E = idAt(1_700_400_014);
const SHOP_VN = idAt(1_700_400_015);
const SHOP_GLOBAL = idAt(1_700_400_016);
const SHOP_INTL = idAt(1_700_400_017);
const SHOP_NOLINK = idAt(1_700_400_018);
const SHOP_NO_COUPON = idAt(1_700_400_019);
const SHOP_ODD_NAME = idAt(1_700_400_020);
const MISSING_OFFER = idAt(1_700_400_098);

const BRAND_ON = idAt(1_700_400_030);
const BRAND_OFF = idAt(1_700_400_031);
const BRAND_BLANK = idAt(1_700_400_032);
const BRAND_NO_FLAG = idAt(1_700_400_033);
const BRAND_GONE = idAt(1_700_400_097);

const COMMANDS = ['offers', 'coupons', 'brands'] as const;

type Row = Record<string, unknown>;

const get = (path: string): RecordedRequest => ({ method: 'GET', path });

const RECORDED_ENV = {
  HOME_FEED_ENABLED: undefined,
  CF_EDGE_SECRET: 'recorded-cf-edge-secret',
  E2E_DISABLE_RATE_LIMIT: '1',
  AUTO_BRAND_CARD_TAGS_ENABLED: undefined,
  MISSING_ORDER_EVIDENCE_ENABLED: undefined,
};

const BOOTSTRAP_WORK: Array<[object, string]> = [
  [OfferService.prototype, 'migrateLegacyOfferIndex'],
  [LandingRailMarketIndexReporter.prototype, 'ensureMarketUniqueIndex'],
  [SpecificPageBannerMarketIndexReporter.prototype, 'ensureMarketUniqueIndex'],
  [CountriesService.prototype, 'seedCompiledCountries'],
];

const caller: {
  sub: string;
  username: string;
  email: string;
  role: string;
  scope: { kind: string; countryCodes?: string[]; regionIds?: string[] };
} = {
  sub: 'recorder-admin',
  username: 'recorder@gogocash.co',
  email: 'recorder@gogocash.co',
  role: 'superadmin',
  scope: { kind: 'hq' },
};

function resetCaller(): void {
  caller.sub = 'recorder-admin';
  caller.username = 'recorder@gogocash.co';
  caller.email = 'recorder@gogocash.co';
  caller.role = 'superadmin';
  caller.scope = { kind: 'hq' };
}

function asCountries(countryCodes: string[]): void {
  caller.scope = { kind: 'country', countryCodes };
}

/** An admin whose region is gone: a country scope that holds no country. */
function asGoneRegion(): void {
  caller.scope = { kind: 'region', regionIds: ['gone'] };
}

/** What the service logged during a step: every Nest level and `console`. */
function everyLog(): EffectSource {
  let capture: ReturnType<typeof captureEveryLog> | undefined;
  // A store error names the harness's database, which carries the process id
  // and the start time.
  const scrub = (text: string) =>
    text.replace(/recorded_\w+?_\d+_\d+/g, 'recorded_<database>');
  // The exception filter logs the stack as a second text argument. Its frames
  // hold this machine's paths and the service's line numbers, so only the
  // header line is kept.
  const plain = (value: unknown): unknown => {
    if (value instanceof Error) {
      return { error: value.name, message: scrub(value.message) };
    }
    if (typeof value === 'string') {
      // The filter writes `METHOD path -> status: message` with an arrow
      // character; the recordings keep ASCII.
      return scrub(value.split('\n    at ')[0]).replace(/\u2192/g, '->');
    }
    return JSON.parse(scrub(JSON.stringify(value ?? null)));
  };
  return {
    begin() {
      capture?.restore();
      capture = captureEveryLog();
    },
    end() {
      const calls = (capture?.calls ?? []).map((call) => ({
        via: call.via,
        args: call.args.map(plain),
      }));
      capture?.restore();
      capture = undefined;
      return calls;
    },
  };
}

/** An offer a customer may see, with the fields the coupon reads use. */
function offerRow(
  id: Types.ObjectId,
  providerId: number,
  name: string,
  extra: Row = {},
): Row {
  return {
    _id: id,
    offer_id: providerId,
    merchant_id: 700 + (providerId % 100),
    offer_name: name,
    offer_name_display: name,
    tracking_link: `https://example.com/${providerId}`,
    logo_circle: `https://cdn.example.com/${providerId}-circle.png`,
    source: 'involve',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    categories: 'Fashion',
    countries: ['Thailand'],
    countries_iso: ['TH'],
    ...extra,
  };
}

function offerWorld(): Row[] {
  const unlinked = offerRow(SHOP_NOLINK, 608, 'Shop Nolink', {});
  delete unlinked.tracking_link;
  delete unlinked.logo_circle;
  return [
    offerRow(SHOP_A, 601, 'Shop A', { brand_id: BRAND_ON }),
    offerRow(SHOP_B, 602, 'Shop B'),
    offerRow(SHOP_C, 603, 'Shop C', { brand_id: BRAND_OFF }),
    offerRow(SHOP_D, 604, 'Shop D', { brand_id: BRAND_BLANK }),
    offerRow(SHOP_E, 605, 'Shop E', { brand_id: BRAND_GONE }),
    offerRow(SHOP_VN, 606, 'Shop VN', {
      countries: ['Vietnam'],
      countries_iso: ['VN'],
      brand_id: BRAND_NO_FLAG,
    }),
    offerRow(SHOP_GLOBAL, 607, 'Shop Global', {
      countries: ['Vietnam'],
      countries_iso: ['VN'],
      is_global: true,
    }),
    offerRow(SHOP_INTL, 609, 'Shop International', {
      countries: [],
      countries_iso: ['INTERNATIONAL'],
    }),
    unlinked,
    offerRow(SHOP_NO_COUPON, 610, 'Shop Without Coupons'),
  ];
}

function brandWorld(): Row[] {
  const stamp = new Date('2026-10-01T00:00:00.000Z');
  return [
    {
      _id: BRAND_ON,
      brand_name: 'Recorded Brand',
      disabled: false,
      createdAt: stamp,
      updatedAt: stamp,
    },
    {
      _id: BRAND_OFF,
      brand_name: 'Hidden Brand',
      disabled: true,
      createdAt: stamp,
      updatedAt: stamp,
    },
    {
      _id: BRAND_BLANK,
      brand_name: '   ',
      disabled: false,
      createdAt: stamp,
      updatedAt: stamp,
    },
    // No `disabled` key at all: an enabled brand.
    {
      _id: BRAND_NO_FLAG,
      brand_name: '  Padded Brand  ',
      createdAt: stamp,
      updatedAt: stamp,
    },
  ];
}

const COUPON_ID_BASE = 1_700_400_000;

/** Later `n` is a later `createdAt`, one minute apart. */
const stampAt = (n: number) => new Date(Date.UTC(2026, 9, 1) + n * 60_000);

function couponRow(
  n: number,
  offer: unknown,
  name: string,
  extra: Row = {},
): Row {
  const row: Row = {
    _id: idAt(COUPON_ID_BASE + n),
    name,
    code: '',
    code_enabled: false,
    offer_id: offer,
    start_date: '2026-11-01',
    end_date: '2026-12-31',
    discount: 10,
    discount_type: 'percent',
    quantity: 0,
    quantity_used: 0,
    disabled: false,
    createdAt: stampAt(n),
    updatedAt: stampAt(n),
    ...extra,
  };
  if (offer === undefined) delete row.offer_id;
  return row;
}

/**
 * A coupon stored before its schema had defaults: no `quantity_used`, no
 * `disabled`, and a field the schema does not declare.
 */
function legacyCouponRow(n: number, offer: unknown): Row {
  return {
    _id: idAt(COUPON_ID_BASE + n),
    name: 'Legacy 150',
    offer_id: offer,
    start_date: '2026-11-01',
    end_date: '2026-12-31',
    legacy_flag: true,
  };
}

const BASE_COUPONS: Row[] = [
  couponRow(101, SHOP_A, 'Alpha 10', {
    code: 'ALPHA10',
    code_enabled: true,
    end_date: '2026-12-31',
  }),
  couponRow(102, SHOP_A, 'Beta 20', {
    code: 'BETA20',
    code_enabled: true,
    end_date: '2026-12-01',
  }),
  couponRow(103, SHOP_B, 'Gamma 30', { end_date: '2026-12-01' }),
  couponRow(104, SHOP_B, 'Delta [new]', {
    code: 'D.4',
    code_enabled: true,
    end_date: '2026-11-20',
  }),
  couponRow(105, SHOP_A, 'Archived 99', {
    archived_at: new Date('2026-11-10T00:00:00.000Z'),
  }),
  couponRow(106, SHOP_A, 'Disabled 40', { disabled: true }),
  couponRow(107, SHOP_B, 'Expired 50', {
    start_date: '2026-10-01',
    end_date: '2026-11-01',
  }),
  couponRow(108, SHOP_B, 'Not started 60', {
    start_date: '2026-12-20',
    end_date: '2027-01-31',
  }),
  couponRow(109, SHOP_A, 'Used up 70', { quantity: 5, quantity_used: 5 }),
  couponRow(110, SHOP_VN, 'Vietnam 80'),
  couponRow(111, SHOP_GLOBAL, 'Global 90'),
  couponRow(112, SHOP_INTL, 'International 100'),
  couponRow(113, SHOP_C, 'Hidden brand 110'),
  couponRow(114, SHOP_D, 'Blank brand 120'),
  couponRow(115, SHOP_E, 'Gone brand 130'),
  legacyCouponRow(116, SHOP_A),
  couponRow(117, SHOP_B, 'Dash 140', { code: 'DX4', code_enabled: true }),
  // Ties Beta 20 on the end date and is newer, so it sorts first.
  couponRow(118, SHOP_A, 'Alpha tie', { end_date: '2026-12-01' }),
  couponRow(119, SHOP_NOLINK, 'No link 160', {
    code: 'NOLINK',
    code_enabled: true,
  }),
];

async function reseed(connection: Connection): Promise<void> {
  for (const name of ['offers', 'coupons', 'brands']) {
    await connection.collection(name).deleteMany({});
  }
  await connection.collection('offers').insertMany(offerWorld());
  await connection.collection('brands').insertMany(brandWorld());
  await connection.collection('coupons').insertMany(BASE_COUPONS);
}

async function storeDown(
  target: object,
  method: string,
  replay: (name: string, req: RecordedRequest) => Promise<void>,
  name: string,
  req: RecordedRequest,
): Promise<void> {
  const spy = jest
    .spyOn(target as Record<string, () => unknown>, method)
    .mockImplementation(() => {
      throw new Error('mongo down');
    });
  try {
    await replay(name, req);
  } finally {
    spy.mockRestore();
  }
}

describeLocalMongo(
  'offer coupon reads, recorded with the exact commands (#6463 Part 13)',
  () => {
    jest.setTimeout(120_000);
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    // A second connection reads the rows each step changed, so the harness's
    // own reads are not in the step's commands.
    let quiet: Connection | undefined;
    const started = useAdminSlice('offer-coupon-reads', baseMongoUri!, {
      module: withAdminGuardAccounts(OfferCouponReadsRecordedModule),
      guards: [AuthAdminGuard],
      user: caller,
      mongo: { monitorCommands: true },
      bootstrapWork: BOOTSTRAP_WORK,
      env: RECORDED_ENV,
      newRowsIn: [],
      effects: {
        warnings: loggerWarningLog(),
        logs: everyLog(),
        commands: mongoCommandLog(() => connection(), COMMANDS),
        exact: exactCommandLog(() => connection(), COMMANDS),
        coupons: changedRowsIn(() => quiet!, 'coupons'),
        offers: changedRowsIn(() => quiet!, 'offers'),
      },
    });
    connection = started.connection;
    const { replay } = started;

    const model = (name: string) => connection().model(name);
    const insertCoupons = (rows: Row[]) =>
      connection().collection('coupons').insertMany(rows);
    const insertOffers = (rows: Row[]) =>
      connection().collection('offers').insertMany(rows);
    const list = (query = 'page=1&limit=50&search=') =>
      get(`/offer/get-coupon?${query}`);
    const ofShop = (shop: Types.ObjectId) =>
      get(`/offer/get-coupon-id/${shop.toHexString()}`);
    const PUBLIC = get('/offer/public-coupons');

    beforeAll(async () => {
      quiet = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db!.databaseName),
        )
        .asPromise();
    });

    afterAll(async () => {
      await quiet?.close();
    });

    beforeEach(async () => {
      resetCaller();
      await reseed(connection());
    });

    describe('GET /offer/get-coupon: the admin list', () => {
      it('01-admin-list-shows-every-live-coupon-with-its-offer-and-none-archived', () =>
        replay(
          '01-admin-list-shows-every-live-coupon-with-its-offer-and-none-archived',
          list(),
        ));

      it('02-admin-list-pages-by-skip-and-limit', () =>
        replay(
          '02-admin-list-pages-by-skip-and-limit',
          list('page=2&limit=4&search='),
        ));

      it('03-admin-list-past-the-last-page-is-empty-and-reads-no-offer', () =>
        replay(
          '03-admin-list-past-the-last-page-is-empty-and-reads-no-offer',
          list('page=9&limit=50&search='),
        ));

      it('04-admin-list-search-reads-the-name-in-any-case', () =>
        replay(
          '04-admin-list-search-reads-the-name-in-any-case',
          list('page=1&limit=50&search=ALPHA'),
        ));

      it('05-admin-list-search-reads-the-code-in-any-case', () =>
        replay(
          '05-admin-list-search-reads-the-code-in-any-case',
          list('page=1&limit=50&search=beta20'),
        ));

      it('06-admin-list-search-reads-regex-characters-as-text', () =>
        replay(
          '06-admin-list-search-reads-regex-characters-as-text',
          list('page=1&limit=50&search=%5Bnew%5D'),
        ));

      it('07-admin-list-search-does-not-let-a-dot-stand-for-any-character', () =>
        replay(
          '07-admin-list-search-does-not-let-a-dot-stand-for-any-character',
          list('page=1&limit=50&search=D.4'),
        ));

      it('08-admin-list-search-matches-inside-the-name', () =>
        replay(
          '08-admin-list-search-matches-inside-the-name',
          list('page=1&limit=50&search=mma'),
        ));

      it('09-admin-list-search-is-not-trimmed-so-a-leading-space-finds-nothing', () =>
        replay(
          '09-admin-list-search-is-not-trimmed-so-a-leading-space-finds-nothing',
          list('page=1&limit=50&search=%20Alpha'),
        ));

      it('10-admin-list-blank-search-is-no-filter', () =>
        replay(
          '10-admin-list-blank-search-is-no-filter',
          list('page=1&limit=50&search=%20%20'),
        ));

      it('11-admin-list-shows-null-for-an-offer-that-is-not-stored-or-is-null-and-nothing-for-no-offer', async () => {
        await insertCoupons([
          couponRow(131, MISSING_OFFER, 'Ghost one'),
          couponRow(132, null, 'Ghost two'),
          couponRow(133, undefined, 'Ghost three'),
          couponRow(134, SHOP_A.toHexString(), 'Ghost four'),
        ]);
        await replay(
          '11-admin-list-shows-null-for-an-offer-that-is-not-stored-or-is-null-and-nothing-for-no-offer',
          list('page=1&limit=50&search=ghost'),
        );
      });

      it('12-admin-list-leaves-the-offer-out-of-a-coupon-whose-offer-id-is-not-an-id-and-reads-no-offer', async () => {
        await insertCoupons([couponRow(135, 'not-an-id', 'Ghost five')]);
        await replay(
          '12-admin-list-leaves-the-offer-out-of-a-coupon-whose-offer-id-is-not-an-id-and-reads-no-offer',
          list('page=1&limit=50&search=ghost'),
        );
      });

      it('13-admin-list-fills-the-defaults-a-legacy-coupon-lacks-and-keeps-its-undeclared-field', () =>
        replay(
          '13-admin-list-fills-the-defaults-a-legacy-coupon-lacks-and-keeps-its-undeclared-field',
          list('page=1&limit=50&search=legacy'),
        ));

      it('14-admin-list-shows-an-offer-name-that-was-stored-as-a-number-as-text', async () => {
        await insertOffers([
          offerRow(SHOP_ODD_NAME, 611, 'x', { offer_name: 12345 }),
        ]);
        await insertCoupons([couponRow(136, SHOP_ODD_NAME, 'Odd name')]);
        await replay(
          '14-admin-list-shows-an-offer-name-that-was-stored-as-a-number-as-text',
          list('page=1&limit=50&search=odd'),
        );
      });

      it('15-admin-list-limit-zero-reads-every-coupon-and-has-no-total-pages', () =>
        replay(
          '15-admin-list-limit-zero-reads-every-coupon-and-has-no-total-pages',
          list('page=1&limit=0&search='),
        ));

      it('16-admin-list-page-zero-is-refused-by-the-store', () =>
        replay(
          '16-admin-list-page-zero-is-refused-by-the-store',
          list('page=0&limit=10&search='),
        ));

      it('17-admin-list-without-page-and-limit-reads-every-coupon', () =>
        replay(
          '17-admin-list-without-page-and-limit-reads-every-coupon',
          get('/offer/get-coupon?search='),
        ));

      it('18-admin-list-without-a-search-fails-before-any-coupon-read', () =>
        replay(
          '18-admin-list-without-a-search-fails-before-any-coupon-read',
          get('/offer/get-coupon?page=1&limit=10'),
        ));
    });

    describe('GET /offer/get-coupon: a country scope', () => {
      it('19-admin-list-in-a-country-scope-lists-the-coupons-of-offers-listed-there-or-global-or-international', () => {
        asCountries(['TH']);
        return replay(
          '19-admin-list-in-a-country-scope-lists-the-coupons-of-offers-listed-there-or-global-or-international',
          list(),
        );
      });

      it('20-admin-list-in-a-country-scope-with-a-search-keeps-both', () => {
        asCountries(['TH']);
        return replay(
          '20-admin-list-in-a-country-scope-with-a-search-keeps-both',
          list('page=1&limit=50&search=alpha'),
        );
      });

      it('21-admin-list-in-a-country-scope-pages-by-skip-and-limit', () => {
        asCountries(['TH']);
        return replay(
          '21-admin-list-in-a-country-scope-pages-by-skip-and-limit',
          list('page=2&limit=3&search='),
        );
      });

      it('22-admin-list-in-a-country-scope-with-no-offer-reads-no-coupon', async () => {
        asCountries(['SG']);
        await connection()
          .collection('offers')
          .deleteMany({
            $or: [{ is_global: true }, { countries_iso: 'INTERNATIONAL' }],
          });
        await replay(
          '22-admin-list-in-a-country-scope-with-no-offer-reads-no-coupon',
          list(),
        );
      });

      it('23-admin-list-for-an-admin-with-no-country-reads-no-coupon', () => {
        asGoneRegion();
        return replay(
          '23-admin-list-for-an-admin-with-no-country-reads-no-coupon',
          list(),
        );
      });

      it('24-admin-list-in-a-country-scope-without-a-search-fails-after-the-offer-read', () => {
        asCountries(['TH']);
        return replay(
          '24-admin-list-in-a-country-scope-without-a-search-fails-after-the-offer-read',
          get('/offer/get-coupon?page=1&limit=10'),
        );
      });
    });

    describe('GET /offer/get-coupon: each read down', () => {
      it('25-admin-list-with-the-coupon-read-down', () =>
        storeDown(
          model('Coupon'),
          'find',
          replay,
          '25-admin-list-with-the-coupon-read-down',
          list(),
        ));

      it('26-admin-list-with-the-offer-lookup-down', () =>
        storeDown(
          model('Offer'),
          'find',
          replay,
          '26-admin-list-with-the-offer-lookup-down',
          list(),
        ));

      it('27-admin-list-with-the-count-down', () =>
        storeDown(
          model('Coupon'),
          'countDocuments',
          replay,
          '27-admin-list-with-the-count-down',
          list(),
        ));

      it('28-admin-list-in-a-country-scope-with-the-scope-read-down', () => {
        asCountries(['TH']);
        return storeDown(
          model('Offer'),
          'distinct',
          replay,
          '28-admin-list-in-a-country-scope-with-the-scope-read-down',
          list(),
        );
      });
    });

    describe('GET /offer/public-coupons', () => {
      it('30-public-coupons-list-the-live-ones-by-expiry-then-newest-with-each-shop-named-by-its-enabled-brand', () =>
        replay(
          '30-public-coupons-list-the-live-ones-by-expiry-then-newest-with-each-shop-named-by-its-enabled-brand',
          PUBLIC,
        ));

      it('32-public-coupons-stop-at-the-query-cap-before-eligibility-is-applied', async () => {
        const stuffing = Array.from({ length: 200 }, (_, index) =>
          couponRow(500 + index, SHOP_B, `Stuffing ${index}`, {
            disabled: true,
            end_date: '2026-11-02',
          }),
        );
        await insertCoupons(stuffing);
        await replay(
          '32-public-coupons-stop-at-the-query-cap-before-eligibility-is-applied',
          PUBLIC,
        );
      });

      it('33-public-coupons-of-an-offer-that-is-not-stored-null-no-offer-or-an-id-as-text', async () => {
        await insertCoupons([
          couponRow(141, MISSING_OFFER, 'Ghost one'),
          couponRow(142, null, 'Ghost two'),
          couponRow(143, undefined, 'Ghost three'),
          couponRow(144, SHOP_A.toHexString(), 'Ghost four'),
        ]);
        await replay(
          '33-public-coupons-of-an-offer-that-is-not-stored-null-no-offer-or-an-id-as-text',
          PUBLIC,
        );
      });

      it('34-public-coupons-fail-whole-for-an-offer-id-that-is-not-an-id', async () => {
        await insertCoupons([couponRow(145, 'not-an-id', 'Ghost five')]);
        await replay(
          '34-public-coupons-fail-whole-for-an-offer-id-that-is-not-an-id',
          PUBLIC,
        );
      });

      it('35-public-coupons-show-an-offer-name-stored-as-a-number-and-no-link-for-a-shop-without-one', async () => {
        await insertOffers([
          offerRow(SHOP_ODD_NAME, 611, 'x', { offer_name: 12345 }),
        ]);
        await insertCoupons([couponRow(146, SHOP_ODD_NAME, 'Odd name')]);
        await replay(
          '35-public-coupons-show-an-offer-name-stored-as-a-number-and-no-link-for-a-shop-without-one',
          PUBLIC,
        );
      });

      it('36-public-coupons-with-the-coupon-read-down', () =>
        storeDown(
          model('Coupon'),
          'find',
          replay,
          '36-public-coupons-with-the-coupon-read-down',
          PUBLIC,
        ));

      it('37-public-coupons-with-the-offer-lookup-down', () =>
        storeDown(
          model('Offer'),
          'find',
          replay,
          '37-public-coupons-with-the-offer-lookup-down',
          PUBLIC,
        ));

      it('38-public-coupons-with-the-brand-lookup-down', () =>
        storeDown(
          model('Brand'),
          'find',
          replay,
          '38-public-coupons-with-the-brand-lookup-down',
          PUBLIC,
        ));

      it('39-public-coupons-with-no-coupon-stored-reads-no-offer-and-no-brand', async () => {
        await connection().collection('coupons').deleteMany({});
        await replay(
          '39-public-coupons-with-no-coupon-stored-reads-no-offer-and-no-brand',
          PUBLIC,
        );
      });
    });

    describe('GET /offer/get-coupon-id/:offerId', () => {
      it('40-coupon-id-lists-the-live-coupons-of-the-shop-and-none-of-another', () =>
        replay(
          '40-coupon-id-lists-the-live-coupons-of-the-shop-and-none-of-another',
          ofShop(SHOP_A),
        ));

      it('41-coupon-id-names-the-shop-by-its-brand-with-the-brand-padding-trimmed', () =>
        replay(
          '41-coupon-id-names-the-shop-by-its-brand-with-the-brand-padding-trimmed',
          ofShop(SHOP_VN),
        ));

      it('42-coupon-id-ignores-a-disabled-brand-and-names-the-shop-by-its-own-name', async () => {
        await replay(
          '42-coupon-id-ignores-a-disabled-brand-and-names-the-shop-by-its-own-name',
          ofShop(SHOP_C),
        );
      });

      it('43-coupon-id-of-a-shop-with-no-coupon-is-empty-and-reads-no-offer', () =>
        replay(
          '43-coupon-id-of-a-shop-with-no-coupon-is-empty-and-reads-no-offer',
          ofShop(SHOP_NO_COUPON),
        ));

      it('44-coupon-id-of-an-offer-that-is-not-stored-is-empty', () =>
        replay(
          '44-coupon-id-of-an-offer-that-is-not-stored-is-empty',
          ofShop(MISSING_OFFER),
        ));

      it('45-coupon-id-with-an-id-that-is-not-an-id-is-refused-before-any-read', () =>
        replay(
          '45-coupon-id-with-an-id-that-is-not-an-id-is-refused-before-any-read',
          get('/offer/get-coupon-id/not-an-objectid'),
        ));

      it('46-coupon-id-does-not-find-a-coupon-that-stores-its-offer-id-as-text', async () => {
        await insertCoupons([
          couponRow(151, SHOP_NO_COUPON.toHexString(), 'Stored as text'),
        ]);
        await replay(
          '46-coupon-id-does-not-find-a-coupon-that-stores-its-offer-id-as-text',
          ofShop(SHOP_NO_COUPON),
        );
      });

      it('47-coupon-id-with-the-coupon-read-down', () =>
        storeDown(
          model('Coupon'),
          'find',
          replay,
          '47-coupon-id-with-the-coupon-read-down',
          ofShop(SHOP_A),
        ));

      it('48-coupon-id-with-the-offer-lookup-down', () =>
        storeDown(
          model('Offer'),
          'find',
          replay,
          '48-coupon-id-with-the-offer-lookup-down',
          ofShop(SHOP_A),
        ));

      it('49-coupon-id-with-the-brand-lookup-down', () =>
        storeDown(
          model('Brand'),
          'find',
          replay,
          '49-coupon-id-with-the-brand-lookup-down',
          ofShop(SHOP_A),
        ));
    });
  },
);

/**
 * The live coupons `withAutoBrandCardTags` reads for the offers of a response.
 * The switch is read per request, so this is a second app with it on.
 */
describeLocalMongo(
  'offer brand card tags read the live coupons of the offers shown (#6463 Part 13)',
  () => {
    jest.setTimeout(120_000);
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    let quiet: Connection | undefined;
    const started = useAdminSlice('offer-coupon-reads-tags', baseMongoUri!, {
      module: withAdminGuardAccounts(OfferCouponReadsRecordedModule),
      guards: [AuthAdminGuard],
      user: caller,
      mongo: { monitorCommands: true },
      bootstrapWork: BOOTSTRAP_WORK,
      env: { ...RECORDED_ENV, AUTO_BRAND_CARD_TAGS_ENABLED: '1' },
      newRowsIn: [],
      effects: {
        warnings: loggerWarningLog(),
        logs: everyLog(),
        commands: mongoCommandLog(() => connection(), COMMANDS),
        exact: exactCommandLog(() => connection(), COMMANDS),
        coupons: changedRowsIn(() => quiet!, 'coupons'),
        offers: changedRowsIn(() => quiet!, 'offers'),
      },
    });
    connection = started.connection;
    const { replay } = started;
    const model = (name: string) => connection().model(name);
    const insertCoupons = (rows: Row[]) =>
      connection().collection('coupons').insertMany(rows);
    const detail = (shop: Types.ObjectId) =>
      get(`/offer/${shop.toHexString()}`);

    beforeAll(async () => {
      quiet = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db!.databaseName),
        )
        .asPromise();
    });

    afterAll(async () => {
      await quiet?.close();
    });

    beforeEach(async () => {
      resetCaller();
      await reseed(connection());
    });

    it('60-shop-page-tags-a-shop-with-a-live-coupon-that-has-a-code', () =>
      replay(
        '60-shop-page-tags-a-shop-with-a-live-coupon-that-has-a-code',
        detail(SHOP_A),
      ));

    it('61-shop-page-does-not-tag-a-shop-whose-coupons-are-archived-disabled-used-up-or-without-a-code', async () => {
      // Shop A keeps: an archived coupon, a disabled one, a used-up one and
      // two that have no code. The two live coupons with a code are taken away.
      await connection()
        .collection('coupons')
        .deleteOne({ offer_id: SHOP_A, code: 'ALPHA10' });
      await connection()
        .collection('coupons')
        .updateOne(
          { offer_id: SHOP_A, code: 'BETA20' },
          { $set: { disabled: true } },
        );
      await replay(
        '61-shop-page-does-not-tag-a-shop-whose-coupons-are-archived-disabled-used-up-or-without-a-code',
        detail(SHOP_A),
      );
    });

    it('62-shop-page-of-a-shop-with-no-coupon-is-not-tagged', () =>
      replay(
        '62-shop-page-of-a-shop-with-no-coupon-is-not-tagged',
        detail(SHOP_NO_COUPON),
      ));

    it('63-extra-store-list-reads-the-coupons-of-the-offers-it-shows-in-one-query', async () => {
      await connection()
        .collection('offers')
        .updateMany(
          { _id: { $in: [SHOP_A, SHOP_B, SHOP_NO_COUPON] } },
          { $set: { extra_store: true } },
        );
      await replay(
        '63-extra-store-list-reads-the-coupons-of-the-offers-it-shows-in-one-query',
        get('/offer/extra'),
      );
    });

    it('64-extra-store-list-with-no-offer-reads-no-coupon', async () => {
      await replay(
        '64-extra-store-list-with-no-offer-reads-no-coupon',
        get('/offer/extra'),
      );
    });

    it('65-shop-page-does-not-count-a-coupon-that-stores-its-offer-id-as-text', async () => {
      await connection()
        .collection('coupons')
        .deleteMany({ offer_id: SHOP_NO_COUPON });
      await insertCoupons([
        couponRow(161, SHOP_NO_COUPON.toHexString(), 'Stored as text', {
          code: 'TEXTID',
          code_enabled: true,
        }),
      ]);
      await replay(
        '65-shop-page-does-not-count-a-coupon-that-stores-its-offer-id-as-text',
        detail(SHOP_NO_COUPON),
      );
    });

    it('66-shop-page-with-the-coupon-read-down', () =>
      storeDown(
        model('Coupon'),
        'find',
        replay,
        '66-shop-page-with-the-coupon-read-down',
        detail(SHOP_A),
      ));
  },
);
