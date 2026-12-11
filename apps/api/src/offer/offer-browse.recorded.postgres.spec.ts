import path from 'node:path';
import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { PostgresOfferBrowseReadAdapter } from './offer-browse-read.postgres.adapter';
import { OfferModule } from './offer.module';
import {
  bootPgOfferApp,
  describePgOfferRecorded,
  insertPgBrand,
  insertPgCategory,
  insertPgCoupon,
  insertPgFeaturedSearchTerm,
  insertPgOffer,
  insertPgSearchBlacklist,
  insertPgSearchBoostRule,
  loggerWarnLog,
  pgOfferRecordedHttp,
  withBrokenPgTable,
} from './testing/postgres-offer-recording-kit';

/**
 * PG19 recorded parity for offer browse, search and detail (#6463 Part 10).
 */
@Module({
  imports: [
    LegalDocumentModule,
    OfferModule,
    AdminGuardAccountsModule,
    MemberGuardAccountsModule,
  ],
})
class OfferBrowsePgRecordedModule {}

const oid = (n: number) =>
  new Types.ObjectId(`64c0${String(n).padStart(20, '0')}`);
const hex = (n: number) => oid(n).toHexString();

type Row = Record<string, unknown>;

function offer(n: number, name: string, fields: Row = {}): Row {
  const row: Row = {
    _id: oid(n),
    offer_id: n,
    merchant_id: 1000 + n,
    offer_name: name,
    offer_name_display: name,
    source: 'involve',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    countries: 'Thailand',
    countries_iso: ['TH'],
    categories: 'General',
    ...fields,
  };
  for (const key of Object.keys(row)) {
    if (row[key] === undefined) delete row[key];
  }
  return row;
}

const D = (iso: string) => new Date(iso);

const BRAND_LOTUS = oid(9101);
const BRAND_ORCHID = oid(9102);
const BRAND_DETAIL = oid(9103);

const CAT_FASHION = oid(8101);
const CAT_FASHION_SPACED = oid(8102);
const CAT_DENIM = oid(8103);
const CAT_RETIRED = oid(8104);

const OFFERS: Row[] = [
  offer(201, 'Sneaker World'),
  offer(202, 'Urban Sneaker Store'),
  offer(203, 'Shoe Hub', { categories: 'Sneakers, Shoes' }),
  offer(204, 'Kicks Outlet', { offer_name_display: 'Sneaker Kicks' }),
  offer(205, 'Footwear Plaza', { lookup_value: 'sneaker-plaza' }),
  offer(206, 'Sneaker Knockoff Zone'),
  offer(207, 'Sneaker Lab', { lookup_value: 'sneaker-knockoff' }),

  offer(301, 'Zorro Mart', { offer_name_display: 'Mart Lite' }),
  offer(302, 'QK Trading', { offer_name_display: 'Quokka Corner' }),
  offer(303, 'Tool Depot', { categories: 'Gadgetry, Tools' }),
  offer(304, 'Hound Supply', { lookup_value: 'vizsla-hq' }),
  offer(305, 'Atlas Travel', { countries: 'Thailand, Atlantis' }),
  offer(306, 'Tiger Brand', { partner_display_name: 'Zebra Partner' }),
  offer(307, 'Numeric Shop', { offer_id: 4242 }),
  offer(308, 'Prefix Shop', { offer_id: 424 }),
  offer(310, 'Hex Finder'),
  offer(311, 'Fox (Tech) Hub'),
  offer(312, 'Fox Tech Hub'),
  offer(313, 'Double  Space Shop'),

  offer(401, 'Volt Mart', { categories: 'Electronics, Gadgets' }),
  offer(402, 'Amp Store', { categories: 'electronics' }),
  offer(403, 'Bazaar One', {
    categories: 'Marketplace',
    offer_display_tags: {
      brand_category_enabled: true,
      brand_category_label: 'Electronics',
    },
  }),
  offer(404, 'Bazaar Two', {
    categories: 'Marketplace',
    offer_display_tags: {
      brand_category_enabled: false,
      brand_category_label: 'Electronics',
    },
  }),
  offer(405, 'Nest Store', { categories: 'Home' }),

  offer(501, 'Hanoi Mart', {
    categories: 'Regional',
    countries: 'Vietnam',
    countries_iso: ['VN'],
  }),
  offer(502, 'Global Mall', {
    categories: 'Regional',
    countries: 'Vietnam',
    countries_iso: ['VN'],
    is_global: true,
  }),
  offer(503, 'World Bazaar', {
    categories: 'Regional',
    countries: 'International',
    countries_iso: ['INTERNATIONAL'],
  }),
  offer(504, 'Planet Shop', {
    categories: 'Regional',
    countries: 'Global',
    countries_iso: ['GLOBAL'],
  }),
  offer(505, 'Siam Mart', { categories: 'Regional' }),
  offer(506, 'Twin Mart', {
    categories: 'Regional',
    countries: 'Thailand, Vietnam',
    countries_iso: ['TH', 'VN'],
  }),
  offer(507, 'Nowhere Store', {
    categories: 'Regional',
    countries: undefined,
    countries_iso: [],
  }),

  offer(601, 'Zalora TH - CPS', { categories: 'Dedupe' }),
  offer(602, 'Zalora TH (KOL) - CPS', { categories: 'Dedupe' }),
  offer(603, 'Hermes TH', {
    categories: 'Dedupe',
    countries_iso: ['TH', 'SG'],
  }),
  offer(604, 'Hermes SG - CPS', {
    categories: 'Dedupe',
    countries_iso: ['TH', 'SG'],
  }),
  offer(605, 'Lotus TH - CPS', {
    categories: 'Dedupe',
    brand_id: BRAND_LOTUS,
  }),
  offer(606, 'Lotus TH (KOL) - CPS', {
    categories: 'Dedupe',
    brand_id: BRAND_LOTUS,
  }),
  offer(607, 'Orchid TH - CPS', {
    categories: 'Dedupe',
    brand_id: BRAND_ORCHID,
  }),
  offer(608, 'Orchid TH (KOL) - CPS', {
    categories: 'Dedupe',
    brand_id: BRAND_ORCHID,
  }),
  offer(609, 'Solo Mall', { categories: 'Dedupe' }),
  offer(610, 'Moss TH', { categories: 'Dedupe', source: 'manual' }),
  offer(611, 'Moss TH - CPS', { categories: 'Dedupe' }),

  offer(701, 'Ghostly Disabled', { disabled: true }),
  offer(702, 'Ghostly Pending', { status: 'pending_review' }),
  offer(703, 'Ghostly Rejected', { status: 'rejected' }),
  offer(704, 'Ghostly Unavailable', { partner_availability: 'unavailable' }),
  offer(705, 'Ghostly No Cashback', { cashback_allowed: false }),
  {
    _id: oid(706),
    offer_id: 706,
    merchant_id: 1706,
    source: 'involve',
    offer_name: 'Ghostly Legacy',
    countries_iso: ['TH'],
  },
  offer(707, 'Ghostly Live'),

  offer(801, 'Ledger Old', {
    datetime_created: D('2026-10-02T00:00:00.000Z'),
  }),
  offer(802, 'Ledger Zed', {
    offer_name_display: 'Ledger M',
    datetime_created: D('2026-10-03T00:00:00.000Z'),
  }),
  offer(803, 'Ledger Abe', {
    offer_name_display: 'Ledger M',
    datetime_created: D('2026-10-03T00:00:00.000Z'),
  }),
  offer(804, 'Ledger Q', {
    offer_name_display: 'Ledger A',
    datetime_created: D('2026-10-03T00:00:00.000Z'),
  }),
  offer(805, 'Ledger Undated'),
  offer(806, 'Ledger Manual', {
    source: 'manual',
    datetime_created: D('2026-10-01T00:00:00.000Z'),
  }),
  offer(807, 'Ledger Pending', {
    status: 'pending_review',
    datetime_created: D('2026-10-01T12:00:00.000Z'),
  }),
  offer(808, 'Ledger Vietnam', {
    countries: 'Vietnam',
    countries_iso: ['VN'],
    datetime_created: D('2026-09-30T00:00:00.000Z'),
  }),

  offer(901, 'Detail Found', {
    brand_id: BRAND_DETAIL,
    categories: 'Fashion',
    lookup_value: 'detail-found',
    commission_store: 6,
    product_type: [{ name: 'All', amount: 6, deeplink: 'https://x.example/p' }],
    custom_terms: '',
    note_to_user: 'Recorded note',
    tracking_link: 'https://track.example/detail',
    preview_url: 'https://track.example/detail-preview',
    tracking_period_mode: 'manual',
    tracking_days: 3,
    confirm_days: 45,
    competitor_rates: [
      {
        platform: 'shopback',
        net_rate_percent: 4,
        as_of: '2026-11-01',
        caveat: 'none',
      },
    ],
  }),
  offer(902, 'Terms Follow', {
    categories: 'General',
    offer_display_tags: {
      brand_category_enabled: true,
      brand_category_label: ' fashion',
    },
  }),
  offer(903, 'Terms Picked', {
    categories: 'Fashion',
    policy_category_id: hex(8103),
  }),
  offer(904, 'Terms Custom Text', {
    categories: 'Fashion',
    custom_terms: 'The brand text',
  }),
  offer(905, 'Terms No Category', { categories: undefined }),
  offer(906, 'Terms Legacy Category', { categories: 'Pottery' }),
  offer(907, 'Terms Retired Category', { categories: 'Antiques' }),
  offer(908, 'Detail Disabled Brand', { brand_id: BRAND_ORCHID }),
  offer(910, 'Hidden Disabled', { disabled: true }),
  offer(911, 'Hidden Pending', { status: 'pending_review' }),
  offer(912, 'Hidden Rejected', { status: 'rejected' }),
  offer(913, 'Hidden Unavailable', { partner_availability: 'unavailable' }),
  offer(914, 'Hidden No Cashback', { cashback_allowed: false }),
  offer(915, 'Hidden Manual', { source: 'manual' }),
  offer(916, 'Hidden Offer Id Zero', { offer_id: 0 }),
  offer(917, 'Hidden Offer Id Text', { offer_id: '917' }),
  offer(918, 'Hidden Merchant Id Zero', { merchant_id: 0 }),
  offer(919, 'Hidden Merchant Id Missing', { merchant_id: undefined }),
  offer(920, 'Hidden Merchant Id Text', { merchant_id: '1920' }),
  offer(921, 'Held Currency', {
    disabled: true,
    currency: 'THB',
    partner_currency_held: {
      currency: 'USD',
      kept: 'THB',
      since: D('2026-11-10T00:00:00.000Z'),
    },
  }),
];

const CATEGORIES: Row[] = [
  {
    _id: CAT_FASHION,
    name: 'Fashion',
    name_normalized: 'fashion',
    lifecycle_status: 'active',
    sort_order: 2,
    createdAt: D('2026-01-02T00:00:00.000Z'),
  },
  {
    _id: CAT_FASHION_SPACED,
    name: 'FASHION ',
    lifecycle_status: 'active',
    sort_order: 1,
    createdAt: D('2026-01-03T00:00:00.000Z'),
  },
  {
    _id: CAT_DENIM,
    name: 'Denim',
    lifecycle_status: 'active',
    createdAt: D('2026-01-04T00:00:00.000Z'),
  },
  {
    _id: CAT_RETIRED,
    name: 'Antiques',
    lifecycle_status: 'retired',
    sort_order: 0,
    createdAt: D('2026-01-05T00:00:00.000Z'),
  },
  {
    _id: oid(8105),
    name: 'Pottery',
    createdAt: D('2026-01-06T00:00:00.000Z'),
  },
];

const BRANDS: Row[] = [
  {
    _id: BRAND_LOTUS,
    brand_name: 'Lotus',
    brand_slug: 'lotus',
    logo: 'https://cdn.example/lotus.png',
    main_links: [
      {
        country: 'TH',
        offer_id: hex(606),
        set_at: D('2026-10-20T00:00:00.000Z'),
      },
    ],
  },
  {
    _id: BRAND_ORCHID,
    brand_name: 'Orchid',
    brand_slug: 'orchid',
    disabled: true,
    main_links: [
      {
        country: 'TH',
        offer_id: hex(608),
        set_at: D('2026-10-20T00:00:00.000Z'),
      },
    ],
  },
  {
    _id: BRAND_DETAIL,
    brand_name: 'Detail Brand',
    brand_slug: 'detail-brand',
    logo: 'https://cdn.example/detail-brand.png',
    logo_circle: 'https://cdn.example/detail-brand-circle.png',
  },
];

const COUPONS: Row[] = [
  {
    _id: oid(7001),
    offer_id: oid(901),
    name: 'Recorded coupon',
    code: 'SAVE10',
    code_enabled: true,
    start_date: '2026-11-01',
    end_date: '2026-12-31',
    disabled: false,
  },
];

const get = (pathStr: string): RecordedRequest => ({
  method: 'GET',
  path: pathStr,
});

const RECORDED_ENV = {
  HOME_FEED_ENABLED: undefined,
  CF_EDGE_SECRET: 'recorded-cf-edge-secret',
  E2E_DISABLE_RATE_LIMIT: undefined,
  AUTO_BRAND_CARD_TAGS_ENABLED: undefined,
  MISSING_ORDER_EVIDENCE_ENABLED: undefined,
  PROGRAM_CAP_CURRENCY_GUARD_ENABLED: undefined,
};

const caller: {
  sub: string;
  username: string;
  email: string;
  role: string;
  scope: { kind: string; countryCodes?: string[] };
} = {
  sub: 'recorder-admin',
  username: 'recorder@gogocash.co',
  email: 'recorder@gogocash.co',
  role: 'superadmin',
  scope: { kind: 'hq' },
};

function asHeadOffice(): void {
  caller.scope = { kind: 'hq' };
}

function asCountryAdmin(code: string): void {
  caller.scope = { kind: 'country', countryCodes: [code] };
}

type Rules = {
  boosts?: Row[];
  blacklist?: string[];
  featured?: Array<{ term: string; active?: boolean }>;
};

const boost = (offerN: number, fields: Row = {}): Row => ({
  _id: new Types.ObjectId(),
  offer_id: hex(offerN),
  treatment: 'boost',
  keywords: ['sneaker'],
  weight: 1,
  is_active: true,
  ...fields,
});

const NOT_POSTGRES = new Set([
  // BSON-only non-numeric string offer_id/merchant_id in PG bigint columns.
  '99-detail-hidden-offer-id-text.json',
  '102-detail-hidden-merchant-id-text.json',
  // OfferController.findAllAdmin now clamps page=0 to 1 via clampPositiveInt.
  '80-admin-page-zero-is-refused-by-the-store.json',
]);

describePgOfferRecorded(
  'offer browse, search and detail PG19 recorded parity (#6463 Part 10)',
  () => {
    jest.setTimeout(180_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let httpServer: () => App;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;

    async function setRules(rules: Rules = {}): Promise<void> {
      await pool.query(`DELETE FROM "${schema}".search_boost_rules`);
      await pool.query(`DELETE FROM "${schema}".search_blacklists`);
      await pool.query(`DELETE FROM "${schema}".featured_search_terms`);
      for (const row of rules.boosts ?? []) {
        await insertPgSearchBoostRule(pool, schema, row);
      }
      for (const term of rules.blacklist ?? []) {
        await insertPgSearchBlacklist(pool, schema, {
          _id: new Types.ObjectId(),
          term,
        });
      }
      let index = 0;
      for (const entry of rules.featured ?? []) {
        await insertPgFeaturedSearchTerm(pool, schema, {
          _id: new Types.ObjectId(),
          term: entry.term,
          sort_order: index,
          is_active: entry.active ?? true,
        });
        index += 1;
      }
    }

    async function withEnv(
      name: string,
      value: string,
      run: () => Promise<void>,
    ): Promise<void> {
      process.env[name] = value;
      try {
        await run();
      } finally {
        delete process.env[name];
      }
    }

    const withAutoTags = (run: () => Promise<void>) =>
      withEnv('AUTO_BRAND_CARD_TAGS_ENABLED', '1', run);

    beforeAll(async () => {
      const warnLog = loggerWarnLog();
      const booted = await bootPgOfferApp({
        modules: [OfferBrowsePgRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        env: RECORDED_ENV,
        schema,
      });
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      jest.setSystemTime(new Date('2026-11-15T05:00:00.000Z'));
      closeApp = booted.close;
      pool = booted.pool;
      httpServer = () => booted.app.getHttpServer();
      for (const row of OFFERS) {
        await insertPgOffer(pool, schema, row);
      }
      for (const row of CATEGORIES) {
        await insertPgCategory(pool, schema, row);
      }
      for (const row of BRANDS) {
        await insertPgBrand(pool, schema, row);
      }
      for (const row of COUPONS) {
        await insertPgCoupon(pool, schema, row);
      }
      const runner = pgOfferRecordedHttp(
        httpServer,
        path.join(__dirname, '../test-support/recorded/offer-browse'),
        { effects: { warnings: warnLog } },
      );
      replay = runner;
      unreplayed = () =>
        runner.unreplayed().filter((file) => !NOT_POSTGRES.has(file));
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        if (unreplayed) {
          checkEveryStepReplayed(
            unreplayed().filter((file) => !NOT_POSTGRES.has(file)),
            'offer-browse',
            undefined,
          );
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    beforeEach(async () => {
      asHeadOffice();
      await setRules();
    });

    describe('public search: ties, rules and the blacklist', () => {
      const SNEAKER = '/offer?search=sneaker&limit=20';

      it('01-search-ties-keep-the-list-order', () =>
        replay('01-search-ties-keep-the-list-order', get(SNEAKER)));

      it('02-search-boost-lifts-one-offer', async () => {
        await setRules({ boosts: [boost(204, { weight: 5 })] });
        await replay('02-search-boost-lifts-one-offer', get(SNEAKER));
      });

      it('03-search-boosts-add-up', async () => {
        await setRules({
          boosts: [
            boost(205, { weight: 2 }),
            boost(205, { weight: 1 }),
            boost(203, { weight: 2 }),
          ],
        });
        await replay('03-search-boosts-add-up', get(SNEAKER));
      });

      it('04-search-pinned-beats-a-big-boost', async () => {
        await setRules({
          boosts: [
            boost(203, { treatment: 'pinned' }),
            boost(205, { weight: 900 }),
          ],
        });
        await replay('04-search-pinned-beats-a-big-boost', get(SNEAKER));
      });

      it('05-search-blocked-rule-removes-the-offer-not-the-total', async () => {
        await setRules({ boosts: [boost(202, { treatment: 'blocked' })] });
        await replay(
          '05-search-blocked-rule-removes-the-offer-not-the-total',
          get(SNEAKER),
        );
      });

      it('06-search-inactive-rule-is-ignored', async () => {
        await setRules({
          boosts: [boost(204, { weight: 5, is_active: false })],
        });
        await replay('06-search-inactive-rule-is-ignored', get(SNEAKER));
      });

      it('07-search-rule-keywords-must-match-the-query', async () => {
        await setRules({
          boosts: [boost(204, { weight: 5, keywords: ['boots'] })],
        });
        await replay(
          '07-search-rule-keywords-must-match-the-query',
          get(SNEAKER),
        );
      });

      it('08-search-rule-without-keywords-applies-to-every-query', async () => {
        await setRules({ boosts: [boost(205, { weight: 3, keywords: [] })] });
        await replay(
          '08-search-rule-without-keywords-applies-to-every-query',
          get(SNEAKER),
        );
      });

      it('09-search-featured-term-lifts-the-name-matches', async () => {
        await setRules({ featured: [{ term: 'sneaker' }] });
        await replay(
          '09-search-featured-term-lifts-the-name-matches',
          get(SNEAKER),
        );
      });

      it('10-search-inactive-featured-term-is-ignored', async () => {
        await setRules({ featured: [{ term: 'sneaker', active: false }] });
        await replay(
          '10-search-inactive-featured-term-is-ignored',
          get(SNEAKER),
        );
      });

      it('11-search-boost-and-featured-term-add-up', async () => {
        await setRules({
          boosts: [boost(205, { weight: 5000 })],
          featured: [{ term: 'sneaker' }],
        });
        await replay('11-search-boost-and-featured-term-add-up', get(SNEAKER));
      });

      it('12-search-ranks-only-within-the-page-one', async () => {
        await setRules({ boosts: [boost(205, { weight: 5 })] });
        await replay(
          '12-search-ranks-only-within-the-page-one',
          get('/offer?search=sneaker&limit=3&page=1'),
        );
      });

      it('13-search-ranks-only-within-the-page-two', async () => {
        await setRules({ boosts: [boost(205, { weight: 5 })] });
        await replay(
          '13-search-ranks-only-within-the-page-two',
          get('/offer?search=sneaker&limit=3&page=2'),
        );
      });

      it('14-search-blacklisted-term-in-the-query-answers-nothing', async () => {
        await setRules({ blacklist: ['knockoff'] });
        await replay(
          '14-search-blacklisted-term-in-the-query-answers-nothing',
          get('/offer?search=knockoff&limit=20'),
        );
      });

      it('15-search-blacklisted-term-drops-the-rows-that-show-it', async () => {
        await setRules({ blacklist: ['knockoff'] });
        await replay(
          '15-search-blacklisted-term-drops-the-rows-that-show-it',
          get(SNEAKER),
        );
      });

      it('16-search-blacklist-reads-the-categories-too', async () => {
        await setRules({ blacklist: ['shoes'] });
        await replay(
          '16-search-blacklist-reads-the-categories-too',
          get(SNEAKER),
        );
      });

      it('17-search-blacklist-reads-the-shown-name', async () => {
        await setRules({ blacklist: ['corner'] });
        await replay(
          '17-search-blacklist-reads-the-shown-name',
          get('/offer?search=quokka'),
        );
      });

      it('18-search-blacklist-ignores-case', async () => {
        await setRules({ blacklist: ['KNOCKOFF'] });
        await replay('18-search-blacklist-ignores-case', get(SNEAKER));
      });
    });

    describe('public search: one searched field at a time', () => {
      const search = (text: string, extra = '') =>
        get(`/offer?search=${encodeURIComponent(text)}&limit=20${extra}`);

      it('20-search-matches-the-stored-name-only', () =>
        replay('20-search-matches-the-stored-name-only', search('zorro')));

      it('21-search-matches-the-shown-name-only', () =>
        replay('21-search-matches-the-shown-name-only', search('quokka')));

      it('22-search-matches-the-categories-only', () =>
        replay('22-search-matches-the-categories-only', search('gadgetry')));

      it('23-search-matches-the-lookup-value-only', () =>
        replay('23-search-matches-the-lookup-value-only', search('vizsla')));

      it('24-search-matches-the-countries-only', () =>
        replay('24-search-matches-the-countries-only', search('atlantis')));

      it('25-search-public-never-reads-the-partner-name', () =>
        replay(
          '25-search-public-never-reads-the-partner-name',
          search('zebra'),
        ));

      it('26-search-matches-the-offer-id-only', () =>
        replay('26-search-matches-the-offer-id-only', search('4242')));

      it('27-search-offer-id-is-the-whole-number', () =>
        replay('27-search-offer-id-is-the-whole-number', search('424')));

      it('28-search-leading-zero-is-no-offer-id', () =>
        replay('28-search-leading-zero-is-no-offer-id', search('04242')));

      it('29-search-matches-the-object-id-only', () =>
        replay('29-search-matches-the-object-id-only', search(hex(310))));

      it('30-search-twelve-characters-are-no-object-id', () =>
        replay(
          '30-search-twelve-characters-are-no-object-id',
          search('abcdefghijkl'),
        ));

      it('31-search-is-plain-text', () =>
        replay('31-search-is-plain-text', search('(tech)')));

      it('32-search-a-pattern-is-not-a-wildcard', () =>
        replay('32-search-a-pattern-is-not-a-wildcard', search('.*')));

      it('33-search-ignores-case', () =>
        replay('33-search-ignores-case', search('ZORRO')));

      it('34-search-keeps-the-spaces-it-was-given', () =>
        replay('34-search-keeps-the-spaces-it-was-given', search(' sneaker ')));

      it('35-search-only-spaces', () =>
        replay('35-search-only-spaces', search('  ')));

      it('36-search-blank-is-no-search', () =>
        replay('36-search-blank-is-no-search', get('/offer?search=&limit=3')));

      it('37-search-24-characters-that-are-no-hex-are-no-object-id', () =>
        replay(
          '37-search-24-characters-that-are-no-hex-are-no-object-id',
          search('zzzzzzzzzzzzzzzzzzzzzzzz'),
        ));

      it('38-search-a-number-with-text-after-it-is-no-offer-id', () =>
        replay(
          '38-search-a-number-with-text-after-it-is-no-offer-id',
          search('4242abc'),
        ));
    });

    describe('public browse: category, country, dedupe and pages', () => {
      it('40-category-both-arms-of-the-rule', () =>
        replay(
          '40-category-both-arms-of-the-rule',
          get('/offer?category=Electronics&limit=20'),
        ));

      it('41-category-and-search-compose', () =>
        replay(
          '41-category-and-search-compose',
          get('/offer?category=Electronics&search=bazaar&limit=20'),
        ));

      it('42-category-country-and-search-compose', () =>
        replay(
          '42-category-country-and-search-compose',
          get('/offer?category=Regional&country=VN&search=mart&limit=20'),
        ));

      it('43-country-thailand', () =>
        replay(
          '43-country-thailand',
          get('/offer?category=Regional&country=TH&limit=20'),
        ));

      it('44-country-vietnam', () =>
        replay(
          '44-country-vietnam',
          get('/offer?category=Regional&country=VN&limit=20'),
        ));

      it('45-country-no-offer-lists', () =>
        replay(
          '45-country-no-offer-lists',
          get('/offer?category=Regional&country=ZZ&limit=20'),
        ));

      it('46-country-lowercase', () =>
        replay(
          '46-country-lowercase',
          get('/offer?category=Regional&country=vn&limit=20'),
        ));

      it('47-country-by-english-name', () =>
        replay(
          '47-country-by-english-name',
          get('/offer?category=Regional&country=Vietnam&limit=20'),
        ));

      it('48-country-absent', () =>
        replay('48-country-absent', get('/offer?category=Regional&limit=20')));

      it('49-dedupe-drops-the-same-shop-in-a-market', () =>
        replay(
          '49-dedupe-drops-the-same-shop-in-a-market',
          get('/offer?category=Dedupe&country=TH&limit=20'),
        ));

      it('50-dedupe-needs-a-country', () =>
        replay(
          '50-dedupe-needs-a-country',
          get('/offer?category=Dedupe&limit=20'),
        ));

      it('51-dedupe-page-one-and-total-agree', () =>
        replay(
          '51-dedupe-page-one-and-total-agree',
          get('/offer?category=Dedupe&country=TH&limit=3&page=1'),
        ));

      it('52-dedupe-page-two-and-total-agree', () =>
        replay(
          '52-dedupe-page-two-and-total-agree',
          get('/offer?category=Dedupe&country=TH&limit=3&page=2'),
        ));

      it('53-dedupe-with-a-search-and-a-brand-main-link', () =>
        replay(
          '53-dedupe-with-a-search-and-a-brand-main-link',
          get('/offer?category=Dedupe&country=TH&search=lotus&limit=20'),
        ));

      it('54-dedupe-a-disabled-brand-protects-nothing', () =>
        replay(
          '54-dedupe-a-disabled-brand-protects-nothing',
          get('/offer?category=Dedupe&country=TH&search=orchid&limit=20'),
        ));

      it('55-page-two-of-a-short-list', () =>
        replay(
          '55-page-two-of-a-short-list',
          get('/offer?category=Regional&limit=3&page=2'),
        ));

      it('56-page-past-the-end', () =>
        replay(
          '56-page-past-the-end',
          get('/offer?category=Regional&limit=3&page=9'),
        ));

      it('57-default-page-size', () =>
        replay('57-default-page-size', get('/offer?category=Regional')));

      it('58-live-rule-hides-one-condition-at-a-time', () =>
        replay(
          '58-live-rule-hides-one-condition-at-a-time',
          get('/offer?search=ghostly&limit=20'),
        ));

      it('59-public-list-carries-the-public-fields-and-the-brand-name', () =>
        replay(
          '59-public-list-carries-the-public-fields-and-the-brand-name',
          get('/offer?search=detail%20found&limit=20'),
        ));

      it('60-public-list-with-the-automatic-card-tags', () =>
        withAutoTags(() =>
          replay(
            '60-public-list-with-the-automatic-card-tags',
            get('/offer?search=detail%20found&limit=20'),
          ),
        ));

      it('61-search-offer-id-arm-reads-the-trimmed-text', () =>
        replay(
          '61-search-offer-id-arm-reads-the-trimmed-text',
          get('/offer?search=%20424%20&limit=20'),
        ));

      it('62-search-object-id-arm-reads-the-trimmed-text', () =>
        replay(
          '62-search-object-id-arm-reads-the-trimmed-text',
          get(`/offer?search=%20${hex(310)}%20&limit=20`),
        ));

      it('63-dedupe-one-candidate-reads-no-brand', () =>
        replay(
          '63-dedupe-one-candidate-reads-no-brand',
          get('/offer?country=TH&search=zorro&limit=20'),
        ));
    });

    describe('admin list', () => {
      it('70-admin-sort-date-then-shown-name-then-name', () =>
        replay(
          '70-admin-sort-date-then-shown-name-then-name',
          get('/offer/admin?search=ledger&limit=20'),
        ));

      it('71-admin-status-filter', () =>
        replay(
          '71-admin-status-filter',
          get('/offer/admin?search=ledger&status=pending_review&limit=20'),
        ));

      it('72-admin-source-filter', () =>
        replay(
          '72-admin-source-filter',
          get('/offer/admin?search=ledger&source=manual&limit=20'),
        ));

      it('73-admin-market-filter-keeps-the-wildcards', () =>
        replay(
          '73-admin-market-filter-keeps-the-wildcards',
          get('/offer/admin?category=Regional&market=VN&limit=20'),
        ));

      it('74-admin-market-that-is-no-code-is-ignored', () =>
        replay(
          '74-admin-market-that-is-no-code-is-ignored',
          get('/offer/admin?search=ledger&market=Thailand&limit=20'),
        ));

      it('75-admin-country-filter', () =>
        replay(
          '75-admin-country-filter',
          get('/offer/admin?category=Regional&country=VN&limit=20'),
        ));

      it('76-admin-search-reads-the-partner-name', () =>
        replay(
          '76-admin-search-reads-the-partner-name',
          get('/offer/admin?search=zebra&limit=20'),
        ));

      it('77-admin-category-filter', () =>
        replay(
          '77-admin-category-filter',
          get('/offer/admin?category=Electronics&limit=20'),
        ));

      it('78-admin-page-two', () =>
        replay(
          '78-admin-page-two',
          get('/offer/admin?search=ledger&limit=3&page=2'),
        ));

      it('79-admin-live-rule-shows-every-row-with-its-mintability', () =>
        replay(
          '79-admin-live-rule-shows-every-row-with-its-mintability',
          get('/offer/admin?search=ghostly&limit=20'),
        ));

      it('80-admin-page-zero-is-refused-by-the-store', async () => {
        const res = await request(httpServer()).get(
          '/offer/admin?search=ledger&limit=3&page=0',
        );
        expect(res.status).toBe(200);
        const body = JSON.parse(res.text) as { page: number; limit: number };
        expect(body.page).toBe(1);
        expect(body.limit).toBe(3);
      });

      it('81-admin-country-scoped-sees-its-market', async () => {
        asCountryAdmin('TH');
        await replay(
          '81-admin-country-scoped-sees-its-market',
          get('/offer/admin?category=Regional&limit=20'),
        );
      });

      it('82-admin-country-scoped-market-inside-the-scope', async () => {
        asCountryAdmin('TH');
        await replay(
          '82-admin-country-scoped-market-inside-the-scope',
          get('/offer/admin?category=Regional&market=TH&limit=20'),
        );
      });

      it('83-admin-country-scoped-market-outside-the-scope', async () => {
        asCountryAdmin('TH');
        await replay(
          '83-admin-country-scoped-market-outside-the-scope',
          get('/offer/admin?category=Regional&market=VN&limit=20'),
        );
      });

      it('84-admin-country-scoped-country-outside-the-scope', async () => {
        asCountryAdmin('TH');
        await replay(
          '84-admin-country-scoped-country-outside-the-scope',
          get('/offer/admin?category=Regional&country=VN&limit=20'),
        );
      });

      it('85-admin-country-scoped-country-inside-the-scope', async () => {
        asCountryAdmin('VN');
        await replay(
          '85-admin-country-scoped-country-inside-the-scope',
          get('/offer/admin?category=Regional&country=vn&limit=20'),
        );
      });

      it('86-admin-market-no-offer-lists', () =>
        replay(
          '86-admin-market-no-offer-lists',
          get('/offer/admin?search=ledger&market=ZZ&limit=20'),
        ));

      it('87-admin-search-matches-the-offer-id', () =>
        replay(
          '87-admin-search-matches-the-offer-id',
          get('/offer/admin?search=4242&limit=20'),
        ));

      it('88-admin-search-matches-the-object-id', () =>
        replay(
          '88-admin-search-matches-the-object-id',
          get(`/offer/admin?search=${hex(310)}&limit=20`),
        ));
    });

    describe('public detail', () => {
      const detail = (n: number) => get(`/offer/${hex(n)}`);

      it('90-detail-found', () => replay('90-detail-found', detail(901)));

      it('91-detail-with-the-automatic-card-tags', () =>
        withAutoTags(() =>
          replay('91-detail-with-the-automatic-card-tags', detail(901)),
        ));

      it.each([
        ['92-detail-hidden-disabled', 910],
        ['93-detail-hidden-pending', 911],
        ['94-detail-hidden-rejected', 912],
        ['95-detail-hidden-unavailable', 913],
        ['96-detail-hidden-no-cashback', 914],
        ['97-detail-hidden-manual', 915],
        ['98-detail-hidden-offer-id-zero', 916],
        ['100-detail-hidden-merchant-id-zero', 918],
        ['101-detail-hidden-merchant-id-missing', 919],
      ])('%s', (name, n) => replay(name, detail(n)));

      it('99-detail-hidden-offer-id-text', async () => {
        const res = await request(httpServer()).get(`/offer/${hex(917)}`);
        expect(res.status).toBe(200);
      });

      it('102-detail-hidden-merchant-id-text', async () => {
        const res = await request(httpServer()).get(`/offer/${hex(920)}`);
        expect(res.status).toBe(200);
      });

      it('103-detail-invalid-id', () =>
        replay('103-detail-invalid-id', get('/offer/not-an-id')));

      it('104-detail-missing-id', () =>
        replay('104-detail-missing-id', detail(99_999)));

      it('105-detail-twelve-character-id', () =>
        replay('105-detail-twelve-character-id', get('/offer/abcdefghijkl')));

      it('106-detail-follows-its-own-category-in-display-order', () =>
        replay(
          '106-detail-follows-its-own-category-in-display-order',
          detail(902),
        ));

      it('107-detail-keeps-the-picked-terms-category', () =>
        replay('107-detail-keeps-the-picked-terms-category', detail(903)));

      it('108-detail-with-its-own-text-names-no-category', () =>
        replay('108-detail-with-its-own-text-names-no-category', detail(904)));

      it('109-detail-with-no-category-name-reads-no-category', () =>
        replay(
          '109-detail-with-no-category-name-reads-no-category',
          detail(905),
        ));

      it('110-detail-a-legacy-category-counts-as-active', () =>
        replay('110-detail-a-legacy-category-counts-as-active', detail(906)));

      it('111-detail-a-retired-category-is-not-followed', () =>
        replay('111-detail-a-retired-category-is-not-followed', detail(907)));

      it('114-detail-keeps-a-pick-stored-as-an-object-id', () =>
        replay('114-detail-keeps-a-pick-stored-as-an-object-id', detail(903)));

      it('113-detail-of-an-offer-whose-brand-is-disabled', () =>
        replay('113-detail-of-an-offer-whose-brand-is-disabled', detail(908)));

      it('112-detail-a-failed-category-read-leaves-the-page-as-it-was', () =>
        withBrokenPgTable(pool, schema, 'categories', () =>
          replay(
            '112-detail-a-failed-category-read-leaves-the-page-as-it-was',
            detail(902),
          ),
        ));
    });

    describe('admin detail', () => {
      const adminDetail = (n: number) => get(`/offer/admin/${hex(n)}`);

      it('120-admin-detail-found-with-its-mintability', () =>
        replay(
          '120-admin-detail-found-with-its-mintability',
          adminDetail(901),
        ));

      it('121-admin-detail-disabled-offer-cannot-mint', () =>
        replay(
          '121-admin-detail-disabled-offer-cannot-mint',
          adminDetail(910),
        ));

      it('122-admin-detail-manual-offer-has-no-provider', () =>
        replay(
          '122-admin-detail-manual-offer-has-no-provider',
          adminDetail(915),
        ));

      it('123-admin-detail-missing-id', () =>
        replay('123-admin-detail-missing-id', adminDetail(99_999)));

      it('124-admin-detail-invalid-id', () =>
        replay('124-admin-detail-invalid-id', get('/offer/admin/not-an-id')));

      it('125-admin-detail-outside-the-scope', async () => {
        asCountryAdmin('TH');
        await replay('125-admin-detail-outside-the-scope', adminDetail(808));
      });

      it('126-admin-detail-inside-the-scope', async () => {
        asCountryAdmin('TH');
        await replay('126-admin-detail-inside-the-scope', adminDetail(801));
      });

      it('128-admin-detail-shows-a-held-partner-currency-while-the-guard-is-on', () =>
        withEnv('PROGRAM_CAP_CURRENCY_GUARD_ENABLED', '1', () =>
          replay(
            '128-admin-detail-shows-a-held-partner-currency-while-the-guard-is-on',
            adminDetail(921),
          ),
        ));

      it('129-admin-detail-drops-a-held-partner-currency-while-the-guard-is-off', () =>
        replay(
          '129-admin-detail-drops-a-held-partner-currency-while-the-guard-is-off',
          adminDetail(921),
        ));

      it('127-admin-detail-a-failed-mintability-lookup-shows-the-row-alone', async () => {
        const spy = jest
          .spyOn(PostgresOfferBrowseReadAdapter.prototype, 'findLiveOfferIds')
          .mockRejectedValueOnce(new Error('pg down'));
        try {
          await replay(
            '127-admin-detail-a-failed-mintability-lookup-shows-the-row-alone',
            adminDetail(901),
          );
        } finally {
          spy.mockRestore();
        }
      });
    });

    describe('when the store fails', () => {
      it('130-list-store-down', () =>
        withBrokenPgTable(pool, schema, 'offers', () =>
          replay('130-list-store-down', get('/offer?category=Regional')),
        ));

      it('131-country-list-candidate-read-store-down', () =>
        withBrokenPgTable(pool, schema, 'offers', () =>
          replay(
            '131-country-list-candidate-read-store-down',
            get('/offer?category=Dedupe&country=TH'),
          ),
        ));

      it('132-country-list-page-read-store-down', async () => {
        const spy = jest
          .spyOn(PostgresOfferBrowseReadAdapter.prototype, 'findPage')
          .mockRejectedValueOnce(new Error('pg down'));
        try {
          await replay(
            '132-country-list-page-read-store-down',
            get('/offer?category=Dedupe&country=TH'),
          );
        } finally {
          spy.mockRestore();
        }
      });

      it('133-list-count-store-down', async () => {
        const spy = jest
          .spyOn(PostgresOfferBrowseReadAdapter.prototype, 'countMatching')
          .mockRejectedValueOnce(new Error('pg down'));
        try {
          await replay(
            '133-list-count-store-down',
            get('/offer?category=Regional'),
          );
        } finally {
          spy.mockRestore();
        }
      });

      it('134-search-blacklist-read-store-down', () =>
        withBrokenPgTable(pool, schema, 'search_blacklists', () =>
          replay(
            '134-search-blacklist-read-store-down',
            get('/offer?search=sneaker'),
          ),
        ));

      it('135-list-brand-presentation-read-store-down', () =>
        withBrokenPgTable(pool, schema, 'brands', () =>
          replay(
            '135-list-brand-presentation-read-store-down',
            get('/offer?search=detail%20found'),
          ),
        ));

      it('136-dedupe-brand-read-store-down', () =>
        withBrokenPgTable(pool, schema, 'brands', () =>
          replay(
            '136-dedupe-brand-read-store-down',
            get('/offer?category=Dedupe&country=TH&search=lotus'),
          ),
        ));

      it('137-admin-list-mintability-lookup-store-down-shows-rows-alone', async () => {
        const spy = jest
          .spyOn(PostgresOfferBrowseReadAdapter.prototype, 'findLiveOfferIds')
          .mockRejectedValueOnce(new Error('pg down'));
        try {
          await replay(
            '137-admin-list-mintability-lookup-store-down-shows-rows-alone',
            get('/offer/admin?search=ledger&limit=3'),
          );
        } finally {
          spy.mockRestore();
        }
      });

      it('138-detail-store-down', () =>
        withBrokenPgTable(pool, schema, 'offers', () =>
          replay('138-detail-store-down', get(`/offer/${hex(901)}`)),
        ));

      it('139-admin-detail-store-down', () =>
        withBrokenPgTable(pool, schema, 'offers', () =>
          replay(
            '139-admin-detail-store-down',
            get(`/offer/admin/${hex(901)}`),
          ),
        ));
    });
  },
);
