import path from 'node:path';

import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  checkEveryStepReplayed,
  hexOf,
  installAdminF7AppGlobals,
  replayAdminF7Http,
  startAdminF7Pg,
  type AdminF7PgContext,
} from 'src/admin/admin-f7-pg.kit';
import { insertAdminF7OfferRow } from 'src/admin/admin-f7-offers.kit';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminRoleService } from 'src/admin/roles/admin-role.service';
import { AdminRolesPort } from 'src/admin/roles/admin-roles.port';
import { PostgresAdminRolesAdapter } from 'src/admin/roles/admin-roles.postgres.adapter';
import { AdminScopePort } from 'src/admin/scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from 'src/admin/scope/admin-scope.postgres.adapter';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AdminAccountsPort } from 'src/admin/user-admin/admin-accounts.port';
import { PostgresAdminAccountsAdapter } from 'src/admin/user-admin/admin-accounts.postgres.adapter';
import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesPort } from 'src/countries/countries.port';
import { PostgresCountriesAdapter } from 'src/countries/countries.postgres.adapter';
import { CountriesService } from 'src/countries/countries.service';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { TransactionPort } from 'src/data-access/transaction.port';
import {
  INVOLVE_SHOP_MARKETPLACE,
  INVOLVE_SHOP_SOURCE,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { ShopLinksController } from './shop-links.controller';
import { ShopLinksXtraImportService } from './shop-links-xtra-import.service';
import { ShopLinksPort } from './shop-links.port';
import { PostgresShopLinksAdapter } from './shop-links.postgres.adapter';
import { ShopLinksService } from './shop-links.service';

const skipReason = postgresTestSkipReason();
const describePg = skipReason ? describe.skip : describe;

const ROUTE = '/admin/shop-links';
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (iso: string) => new Date(iso);
const STAMP = at('2026-11-01T00:00:00.000Z');

/** A fixed ObjectId: kind 1 programmes, 2 shops, 3 feed rows, 4 misc. */
const idOf = (kind: number, n: number) =>
  new Types.ObjectId(`66a4${kind}000000000000${String(n).padStart(7, '0')}`);
const offerId = (n: number) => idOf(1, n);
const shopId = (n: number) => idOf(2, n);

/** The programmes, by the case each one stands for. */
const O = {
  shopeeTh: offerId(1),
  shopeeSg: offerId(2),
  lazadaTh: offerId(3),
  otherDomain: offerId(4),
  noCashback: offerId(5),
  worldwide: offerId(6),
  paused: offerId(7),
  waiting: offerId(8),
  noDomains: offerId(9),
  gone: offerId(99),
};

const caller: Record<string, unknown> = structuredClone(RECORDED_HQ_ADMIN);
const resetCaller = () => {
  for (const key of Object.keys(caller)) delete caller[key];
  Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN));
};
const thaiAdmin = { scope: { kind: 'country', countryCodes: ['TH'] } };
const viewer = { role: 'viewer' };

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const post = (path: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path,
  body,
});
const patch = (
  id: Types.ObjectId | string,
  body: unknown,
): RecordedRequest => ({
  method: 'PATCH',
  path: `${ROUTE}/${String(id)}`,
  body,
});
const create = (over: Record<string, unknown> = {}): RecordedRequest =>
  post(ROUTE, { ...NEW_SHOP, ...over });
const preview = (country = 'TH') =>
  post(`${ROUTE}/xtra-import/preview`, { country });
const apply = (hash: string, over: Record<string, unknown> = {}) =>
  post(`${ROUTE}/xtra-import`, {
    country: 'TH',
    plan_hash: hash,
    confirm: true,
    ...over,
  });

/** A valid new Thai Shopee shop; each step changes what it needs. */
const NEW_SHOP = {
  shop_name: ' Synthetic New Shop ',
  marketplace: 'shopee',
  country: 'th',
  shop_url: ' https://www.shopee.co.th/Synthetic-New-Shop/?utm_source=x ',
  cashback_rate: 2.5,
  offer_id: String(O.shopeeTh),
  logo_url: ' https://example.invalid/logo.png ',
  xtra_valid_from: '2026-11-01T00:00:00.000Z',
  xtra_valid_until: '2026-12-31T00:00:00.000Z',
  enabled: true,
};

const programme = (
  n: number,
  name: string | undefined,
  over: Record<string, unknown>,
) => ({
  _id: offerId(n),
  source: 'involve',
  offer_id: 6000 + n,
  ...(name === undefined ? {} : { offer_name: name }),
  countries: 'Thailand',
  countries_iso: ['TH'],
  merchant_domains: ['shopee.co.th'],
  disabled: false,
  createdAt: STAMP,
  updatedAt: STAMP,
  ...over,
});

const PROGRAMMES = [
  programme(1, 'Synthetic Shopee TH', {}),
  programme(2, 'Synthetic Shopee SG', {
    countries: 'Singapore',
    countries_iso: ['SG'],
    merchant_domains: ['shopee.sg'],
  }),
  programme(3, 'Synthetic Lazada TH', { merchant_domains: ['lazada.co.th'] }),
  // Covers Thailand, but its reviewed domains do not name the marketplace.
  programme(4, 'Synthetic Domainless TH', {
    merchant_domains: ['example.invalid'],
  }),
  programme(5, 'Synthetic No Cashback TH', { cashback_allowed: false }),
  programme(6, 'Synthetic Worldwide', {
    is_global: true,
    countries_iso: [],
    merchant_domains: ['shopee.co.th', 'shopee.sg'],
  }),
  programme(7, 'Synthetic Paused TH', { disabled: true }),
  programme(8, 'Synthetic Waiting TH', { status: 'pending_review' }),
  // Never listed: it names no domain at all.
  programme(9, 'Synthetic No Domains', { merchant_domains: [] }),
  // Legacy rows: no `source` (read as Involve) and no stored name, only a
  // display name; and one with neither name, so its id stands in.
  {
    ...programme(10, undefined, { offer_name_display: 'Synthetic Display TH' }),
    source: undefined,
  },
  programme(11, undefined, { source: 'optimise' }),
  // Reviewed for a subdomain of the marketplace only: it covers no shop link.
  programme(12, 'Synthetic Subdomain TH', {
    merchant_domains: ['seller.shopee.co.th'],
  }),
];

const shop = (n: number, over: Record<string, unknown>) => ({
  _id: shopId(n),
  marketplace: 'shopee',
  country: 'TH',
  offer_id: O.shopeeTh,
  cashback_rate: 2,
  logo_url: null,
  source: 'admin',
  xtra_valid_from: null,
  xtra_valid_until: null,
  enabled: true,
  admin_edited_at: null,
  imported_at: null,
  created_by: 'admin-seed',
  updated_by: 'admin-seed',
  createdAt: STAMP,
  updatedAt: STAMP,
  ...over,
});

/** A shop's stored link and the key built from it, as the rules write them. */
const link = (host: string, path: string, key: string) => ({
  shop_url: `https://${host}${path}`,
  shop_key: key,
});

const SHOPS = [
  shop(1, {
    shop_name: 'Synthetic Shop A',
    cashback_rate: 2.5,
    ...link(
      'shopee.co.th',
      '/synthetic-shop-a',
      'shopee.co.th/synthetic-shop-a',
    ),
  }),
  // A numbered shop with orders in the window.
  shop(2, {
    shop_name: 'Synthetic Shop B',
    cashback_rate: 3,
    // A legacy row that stored its Xtra start as text.
    xtra_valid_from: '2026-10-01T00:00:00.000Z',
    ...link('shopee.co.th', '/shop/1000001', 'shopee.co.th/shop/1000001'),
  }),
  // A numbered shop with none; its name holds a dot, and shop 4 is the decoy.
  shop(3, {
    shop_name: 'Synthetic Shop C.1',
    enabled: false,
    // A legacy row whose Xtra end is not a date at all.
    xtra_valid_until: 'not a date',
    ...link('shopee.co.th', '/shop/1000002', 'shopee.co.th/shop/1000002'),
  }),
  shop(4, {
    shop_name: 'Synthetic Shop C21',
    ...link(
      'shopee.co.th',
      '/synthetic-shop-c21',
      'shopee.co.th/synthetic-shop-c21',
    ),
  }),
  shop(5, {
    shop_name: 'Synthetic Shop D',
    country: 'SG',
    offer_id: O.shopeeSg,
    cashback_rate: 4,
    ...link('shopee.sg', '/synthetic-shop-d', 'shopee.sg/synthetic-shop-d'),
  }),
  shop(6, {
    shop_name: 'Synthetic Shop E',
    marketplace: 'lazada',
    offer_id: O.lazadaTh,
    ...link(
      'www.lazada.co.th',
      '/shop/synthetic-shop-e',
      'lazada.co.th/shop/synthetic-shop-e',
    ),
  }),
  // Its programme has no row.
  shop(7, {
    shop_name: 'Synthetic Shop F',
    offer_id: O.gone,
    enabled: false,
    ...link(
      'shopee.co.th',
      '/synthetic-shop-f',
      'shopee.co.th/synthetic-shop-f',
    ),
  }),
  // Imported from the Xtra feed: the import changes it (feed row 7001).
  shop(8, {
    shop_name: 'Synthetic Xtra One',
    source: 'involve_xtra',
    involve_shop_id: 7001,
    cashback_rate: 1.5,
    logo_url: 'https://example.invalid/xtra-old.png',
    enabled: false,
    imported_at: STAMP,
    ...link(
      'shopee.co.th',
      '/synthetic-xtra-1',
      'shopee.co.th/synthetic-xtra-1',
    ),
  }),
  // Imported and already as the feed has it (7002).
  shop(9, {
    shop_name: 'Synthetic Xtra Two',
    source: 'involve_xtra',
    involve_shop_id: 7002,
    cashback_rate: 1.5,
    enabled: false,
    imported_at: STAMP,
    ...link(
      'shopee.co.th',
      '/synthetic-xtra-2',
      'shopee.co.th/synthetic-xtra-2',
    ),
  }),
  // Imported, then edited by an admin (7003): the import leaves it alone.
  shop(10, {
    shop_name: 'Synthetic Xtra Three',
    source: 'involve_xtra',
    involve_shop_id: 7003,
    cashback_rate: 1.5,
    enabled: false,
    imported_at: STAMP,
    admin_edited_at: at('2026-11-05T00:00:00.000Z'),
    ...link(
      'shopee.co.th',
      '/synthetic-xtra-3',
      'shopee.co.th/synthetic-xtra-3',
    ),
  }),
  // Imported and not in the feed: the update steps edit it.
  shop(11, {
    shop_name: 'Synthetic Xtra Four',
    source: 'involve_xtra',
    involve_shop_id: 7004,
    cashback_rate: 1.5,
    enabled: false,
    imported_at: STAMP,
    ...link(
      'shopee.co.th',
      '/synthetic-xtra-4',
      'shopee.co.th/synthetic-xtra-4',
    ),
  }),
];

/**
 * Orders of the last 30 days for shop 1000001: two lines of one order (one of
 * them in the same shop), an order named only by its conversion id, an order
 * from 31 days ago, and another shop's. Shop 1000002 has none.
 */
function conversions(now: number) {
  const row = (
    n: number,
    over: Record<string, unknown>,
  ): Record<string, unknown> => ({
    _id: idOf(4, n),
    conversion_id: 9000 + n,
    provider_shop_id: '1000001',
    adv_sub1: `order-${n}`,
    provider_same_shop: false,
    datetime_conversion: new Date(now - 5 * DAY),
    ...over,
  });
  return [
    row(1, { adv_sub1: 'order-A', provider_same_shop: true }),
    row(2, { adv_sub1: 'order-A' }),
    row(3, { adv_sub1: '' }),
    row(4, { datetime_conversion: new Date(now - 31 * DAY) }),
    row(5, { provider_shop_id: '1999999' }),
  ];
}

const feed = (n: number, over: Record<string, unknown> = {}) => ({
  _id: idOf(3, n),
  source: INVOLVE_SHOP_SOURCE,
  marketplace: INVOLVE_SHOP_MARKETPLACE,
  shopId: n,
  shopName: `Synthetic Feed ${n}`,
  shopLink: `https://shopee.co.th/synthetic-feed-${n}`,
  country: 'TH',
  cashbackRate: 0.015,
  trackingLink: `https://example.invalid/xtra/${n}`,
  offerId: O.shopeeTh,
  active: true,
  createdAt: STAMP,
  updatedAt: STAMP,
  ...over,
});

/** Every way a feed row is created, changed or left alone (see the preview). */
const FEED = [
  feed(8001, {
    shopImage: ' https://example.invalid/logo-8001.png ',
    periodStart: at('2026-11-01T00:00:00.000Z'),
    periodEnd: at('2026-12-31T00:00:00.000Z'),
  }),
  // Its logo is over http, so it is dropped.
  feed(8002, {
    cashbackRate: 0.02,
    shopImage: 'http://example.invalid/logo-8002.png',
  }),
  // Changes the name, the rate, the logo (gone) and the window (now set).
  feed(7001, {
    shopName: 'Synthetic Xtra One Renamed',
    shopLink: 'https://shopee.co.th/synthetic-xtra-1',
    cashbackRate: 0.025,
    periodStart: at('2026-11-01T00:00:00.000Z'),
    periodEnd: at('2026-12-31T00:00:00.000Z'),
  }),
  feed(7002, {
    shopName: 'Synthetic Xtra Two',
    shopLink: 'https://shopee.co.th/synthetic-xtra-2',
  }),
  feed(7003, {
    shopName: 'Synthetic Xtra Three',
    shopLink: 'https://shopee.co.th/synthetic-xtra-3',
  }),
  feed(8006, { periodEnd: at('2026-11-01T00:00:00.000Z') }),
  feed(8007, { shopLink: 'not a link' }),
  feed(8008, { shopLink: 'https://user:pw@shopee.co.th/synthetic-feed-8008' }),
  feed(8009, { shopLink: 'http://shopee.co.th/synthetic-feed-8009' }),
  feed(8010, { shopLink: 'https://shopee.sg/synthetic-feed-8010' }),
  feed(8011, { shopLink: 'https://shopee.co.th/product/1/2' }),
  feed(8012, { shopLink: 'https://shopee.co.th/cart' }),
  feed(8013, { offerId: null }),
  feed(8014, { offerId: O.noCashback }),
  feed(8015, { offerId: O.paused }),
  feed(8016, { offerId: O.waiting }),
  feed(8017, { offerId: O.shopeeSg }),
  feed(8018, { cashbackRate: 1.5 }),
  feed(8019, { cashbackRate: 'x' }),
  feed(8020, {
    periodStart: at('2026-12-31T00:00:00.000Z'),
    periodEnd: at('2026-12-01T00:00:00.000Z'),
  }),
  feed(8021, { shopLink: 'https://shopee.co.th/synthetic-shop-a' }),
  feed(8022, { shopLink: 'https://shopee.co.th/synthetic-feed-dup' }),
  feed(8023, { shopLink: 'https://shopee.co.th/synthetic-feed-dup' }),
  feed(8024, { shopLink: 'https://shopee.co.th/synthetic-xtra-2' }),
  // No link at all.
  { ...feed(8025), shopLink: undefined },
  // Never read: each differs from the wanted rows in one clause.
  feed(8091, { source: 'involve_other' }),
  feed(8092, { marketplace: 'lazada' }),
  feed(8093, { active: false }),
  // The Singapore feed: one row, and no programme found for it.
  feed(8094, { country: 'SG', offerId: null }),
];

describePg('admin shop links, recorded responses (postgres, #6424)', () => {
  jest.setTimeout(180_000);
  let ctx: AdminF7PgContext;
  let app: INestApplication;
  let adapter: PostgresShopLinksAdapter;
  let activityAdapter: PostgresAdminActivityAdapter;
  const replayed = new Set<string>();
  const dir = path.join(
    __dirname,
    '../../test-support/recorded/admin-shop-links',
  );
  const replay = (name: string, req: RecordedRequest) =>
    replayAdminF7Http(app, dir, name, req, replayed, {
      ignoreEtag: true,
      ignoreVersionKey: true,
    });
  const server = () => app.getHttpServer();

  let clockStep = 0;

  const toDateOrNull = (v: unknown): Date | null => {
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
    if (typeof v === 'string') {
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    return null;
  };

  async function insertShopLinkRow(s: Record<string, unknown>): Promise<void> {
    const tbl = pgTable('shop_links', ctx.schema);
    await ctx.db.execute(
      pgSql`INSERT INTO ${tbl} (
          id, shop_name, marketplace, country, shop_url, shop_key,
          offer_id, offer_id_kind, cashback_rate, logo_url, source,
          involve_shop_id, xtra_valid_from, xtra_valid_until, enabled,
          admin_edited_at, imported_at, created_by, updated_by,
          created_at, updated_at
        ) VALUES (
          ${hexOf(s._id as Types.ObjectId)},
          ${(s.shop_name as string | undefined) ?? null},
          ${(s.marketplace as string | undefined) ?? null},
          ${(s.country as string | undefined) ?? null},
          ${(s.shop_url as string | undefined) ?? null},
          ${(s.shop_key as string | undefined) ?? null},
          ${s.offer_id ? hexOf(s.offer_id as Types.ObjectId) : null},
          ${s.offer_id ? 'objectid' : null},
          ${typeof s.cashback_rate === 'number' && Number.isFinite(s.cashback_rate) ? String(s.cashback_rate) : null}::numeric,
          ${(s.logo_url as string | undefined) ?? null},
          ${(s.source as string | undefined) ?? null},
          ${typeof s.involve_shop_id === 'number' ? s.involve_shop_id : null},
          ${toDateOrNull(s.xtra_valid_from)},
          ${toDateOrNull(s.xtra_valid_until)},
          ${typeof s.enabled === 'boolean' ? s.enabled : true},
          ${toDateOrNull(s.admin_edited_at)},
          ${toDateOrNull(s.imported_at)},
          ${(s.created_by as string | undefined) ?? null},
          ${(s.updated_by as string | undefined) ?? null},
          ${toDateOrNull(s.createdAt) ?? at('2026-11-01T00:00:00.000Z')},
          ${toDateOrNull(s.updatedAt) ?? at('2026-11-01T00:00:00.000Z')}
        )`,
    );
  }

  /** The plan hash a preview gives right now (not a step of the recording). */
  const hashNow = async (): Promise<string> =>
    (
      await request(server()).post(`${ROUTE}/xtra-import/preview`).send({
        country: 'TH',
      })
    ).body.plan_hash as string;

  beforeAll(async () => {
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
    ctx = await startAdminF7Pg('admin_shop_links');
    adapter = new PostgresShopLinksAdapter(ctx.pool, ctx.schema);
    activityAdapter = new PostgresAdminActivityAdapter(ctx.pool, ctx.schema);

    const moduleRef = await Test.createTestingModule({
      controllers: [ShopLinksController],
      providers: [
        ShopLinksService,
        ShopLinksXtraImportService,
        { provide: ShopLinksPort, useValue: adapter },
        { provide: TransactionPort, useValue: ctx.tx },
        AdminActivityService,
        { provide: AdminActivityPort, useValue: activityAdapter },
        AdminScopeService,
        {
          provide: AdminScopePort,
          useValue: new PostgresAdminScopeAdapter(ctx.pool, ctx.schema),
        },
        AdminRoleService,
        {
          provide: AdminRolesPort,
          useValue: new PostgresAdminRolesAdapter(ctx.pool, ctx.schema),
        },
        CountriesService,
        {
          provide: CountriesPort,
          useValue: new PostgresCountriesAdapter(ctx.pool, ctx.schema),
        },
        {
          provide: AdminAccountsPort,
          useValue: new PostgresAdminAccountsAdapter(ctx.pool, ctx.schema),
        },
        RolesGuard,
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue({
        canActivate: (context: {
          switchToHttp: () => {
            getRequest: () => { user?: unknown };
          };
        }) => {
          context.switchToHttp().getRequest().user = caller;
          return true;
        },
      })
      .overrideGuard(AdminForwarderGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(WebMcpBudgetGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    installAdminF7AppGlobals(app);
    await app.init();

    let seq = 0;
    for (const p of PROGRAMMES) {
      seq += 1;
      await insertAdminF7OfferRow(ctx, p, seq);
    }
    for (const s of SHOPS) {
      await insertShopLinkRow(s);
    }
    const convTbl = pgTable('conversions', ctx.schema);
    for (const c of conversions(Date.now())) {
      await ctx.db.execute(
        pgSql`INSERT INTO ${convTbl} (
            id, conversion_id, offer_id, offer_name, merchant_id,
            conversion_status, currency, sale_amount, payout,
            provider_shop_id, adv_sub1, provider_same_shop,
            datetime_conversion, created_at, updated_at
          ) VALUES (
            ${hexOf(c._id as Types.ObjectId)},
            ${Number(c.conversion_id)},
            ${6001},
            ${'Shopee TH'},
            ${6001},
            ${'pending'},
            ${'THB'},
            ${'100'}::numeric,
            ${'5'}::numeric,
            ${String(c.provider_shop_id)},
            ${(c.adv_sub1 as string | undefined) ?? null},
            ${Boolean(c.provider_same_shop ?? false)},
            ${c.datetime_conversion as Date},
            ${c.datetime_conversion as Date},
            ${c.datetime_conversion as Date}
          )`,
      );
    }
    const feedTbl = pgTable('involve_shops', ctx.schema);
    for (const f of FEED) {
      const raw = f as Record<string, unknown>;
      const shopIdVal = raw.shopId ?? raw.shop_id;
      const shopNameVal = raw.shopName ?? raw.shop_name;
      const shopTypeVal = (raw.shopType ?? raw.shop_type) as string | undefined;
      const shopLinkVal = (raw.shopLink ?? raw.shop_link) as string | undefined;
      const shopImageVal = (raw.shopImage ?? raw.shop_image) as
        string | undefined;
      const shopBannerVal = (raw.shopBanner ?? raw.shop_banner) as
        string[] | undefined;
      const parentOfferVal = (raw.parentOfferName ?? raw.parent_offer_name) as
        string | undefined;
      const offerIdVal = (raw.offerId ?? raw.offer_id) as
        Types.ObjectId | undefined;
      const cashbackRateVal = raw.cashbackRate ?? raw.cashback_rate;
      const periodStartVal = (raw.periodStart ?? raw.period_start) as
        Date | undefined;
      const periodEndVal = (raw.periodEnd ?? raw.period_end) as
        Date | undefined;
      const trackingLinkVal = (raw.trackingLink ?? raw.tracking_link) as
        string | undefined;
      const cashbackNum =
        typeof cashbackRateVal === 'number' ? String(cashbackRateVal) : null;
      const cashbackText =
        typeof cashbackRateVal === 'string' ? cashbackRateVal : null;
      const cashbackKind =
        typeof cashbackRateVal === 'number'
          ? 'number'
          : typeof cashbackRateVal === 'string'
            ? 'string'
            : null;
      await ctx.db.execute(
        pgSql`INSERT INTO ${feedTbl} (
            id, source, shop_id, shop_id_kind, marketplace, shop_name,
            shop_type, shop_link, shop_image, shop_banner, parent_offer_name,
            offer_id, offer_id_kind, country,
            cashback_rate, cashback_rate_text, cashback_rate_kind,
            period_start, period_end, period_end_kind, tracking_link,
            active, active_kind, created_at, updated_at
          ) VALUES (
            ${hexOf(f._id as Types.ObjectId)},
            ${String(f.source)},
            ${String(shopIdVal)},
            'number',
            ${String(f.marketplace)},
            ${String(shopNameVal)},
            ${shopTypeVal ?? null},
            ${shopLinkVal ?? null},
            ${shopImageVal ?? null},
            ${shopBannerVal ?? null}::text[],
            ${parentOfferVal ?? null},
            ${offerIdVal ? hexOf(offerIdVal) : null},
            ${offerIdVal ? 'objectid' : null},
            ${String(f.country)},
            ${cashbackNum}::numeric,
            ${cashbackText},
            ${cashbackKind},
            ${periodStartVal ?? null},
            ${periodEndVal ?? null},
            ${periodEndVal ? 'instant' : null},
            ${trackingLinkVal ?? null},
            ${Boolean(f.active)},
            'bool',
            ${at('2026-11-01T00:00:00.000Z')},
            ${at('2026-11-01T00:00:00.000Z')}
          )`,
      );
    }
  });

  afterAll(async () => {
    jest.useRealTimers();
    try {
      checkEveryStepReplayed(replayed, dir);
    } finally {
      await app?.close();
      await ctx?.close();
    }
  });

  beforeEach(() => {
    clockStep += 1;
    jest.setSystemTime(new Date(RECORDED_AT.getTime() + clockStep * 60_000));
    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([6, 4, 0, 4, 9]);
    objectId.index = 0;
  });

  afterEach(() => {
    resetCaller();
  });

  /** One request, as `as` calls it. */
  const step = (
    name: string,
    req: RecordedRequest,
    as: Record<string, unknown> = {},
  ) =>
    it(name, async () => {
      Object.assign(caller, as);
      await replay(name, req);
    });

  // ---- reads, previews: nothing is written -------------------------------
  step('01-list-all-shops-with-counts', get(ROUTE));
  step('02-list-lazada-only', get(`${ROUTE}?marketplace=lazada`));
  step('03-list-singapore-only', get(`${ROUTE}?country=sg`));
  step('04-list-country-not-a-code', get(`${ROUTE}?country=THA`));
  step('05-list-search-name-with-dot', get(`${ROUTE}?search=c.1`));
  step('06-list-enabled-only', get(`${ROUTE}?enabled=true`));
  step('07-list-disabled-only', get(`${ROUTE}?enabled=false`));
  step('08-list-second-page-of-four', get(`${ROUTE}?page=2&limit=4`));
  step('09-list-limit-over-100', get(`${ROUTE}?limit=101`));
  step('10-list-page-zero', get(`${ROUTE}?page=0`));
  step('11-list-thai-admin', get(ROUTE), thaiAdmin);
  step('12-list-thai-admin-asks-sg', get(`${ROUTE}?country=SG`), thaiAdmin);
  step('13-list-admin-without-countries', get(ROUTE), {
    scope: { kind: 'country', countryCodes: [] },
  });

  it('14-list-counts-read-times-out', async () => {
    const spy = jest.spyOn(adapter, 'countShopOrders').mockRejectedValueOnce(
      Object.assign(new Error('operation exceeded time limit'), {
        codeName: 'MaxTimeMSExpired',
      }),
    );
    try {
      await replay('14-list-counts-read-times-out', get(ROUTE));
    } finally {
      spy.mockRestore();
    }
  });

  it('15-list-counts-read-fails-oddly', async () => {
    const spy = jest
      .spyOn(adapter, 'countShopOrders')
      .mockRejectedValueOnce('mongo down');
    try {
      await replay('15-list-counts-read-fails-oddly', get(ROUTE));
    } finally {
      spy.mockRestore();
    }
  });

  it('16-list-shop-read-fails', async () => {
    const spy = jest
      .spyOn(adapter, 'listShopLinks')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('16-list-shop-read-fails', get(ROUTE));
    } finally {
      spy.mockRestore();
    }
  });

  it('17-list-shop-count-fails', async () => {
    const spy = jest
      .spyOn(adapter, 'countShopLinks')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('17-list-shop-count-fails', get(ROUTE));
    } finally {
      spy.mockRestore();
    }
  });

  it('18-list-programme-read-fails', async () => {
    const spy = jest
      .spyOn(adapter, 'findProgrammes')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('18-list-programme-read-fails', get(ROUTE));
    } finally {
      spy.mockRestore();
    }
  });

  step(
    '19-programmes-for-thai-shopee',
    get(`${ROUTE}/programmes?marketplace=shopee&country=th`),
  );
  step(
    '20-programmes-lazada-singapore',
    get(`${ROUTE}/programmes?marketplace=lazada&country=SG`),
  );
  step(
    '21-programmes-country-without-site',
    get(`${ROUTE}/programmes?marketplace=lazada&country=XX`),
  );
  step('22-programmes-query-missing', get(`${ROUTE}/programmes`));
  step(
    '23-programmes-thai-admin-asks-sg',
    get(`${ROUTE}/programmes?marketplace=shopee&country=SG`),
    thaiAdmin,
  );

  it('24-programmes-read-fails', async () => {
    const spy = jest
      .spyOn(adapter, 'listProgrammesWithMerchantDomains')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay(
        '24-programmes-read-fails',
        get(`${ROUTE}/programmes?marketplace=shopee&country=TH`),
      );
    } finally {
      spy.mockRestore();
    }
  });

  step('25-get-one-shop', get(`${ROUTE}/${shopId(2)}`));
  step('26-get-bad-id', get(`${ROUTE}/not-an-id`));
  step('27-get-unknown-id', get(`${ROUTE}/${idOf(2, 999)}`));
  step(
    '28-get-shop-of-another-market',
    get(`${ROUTE}/${shopId(5)}`),
    thaiAdmin,
  );

  step('29-preview-thai-feed', preview());
  step('30-preview-country-without-site', preview('XX'));
  step('31-preview-thai-admin-asks-sg', preview('SG'), thaiAdmin);
  step('32-preview-viewer-refused', preview(), viewer);

  it('33-preview-feed-read-fails', async () => {
    const spy = jest
      .spyOn(adapter, 'listActiveXtraShops')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('33-preview-feed-read-fails', preview());
    } finally {
      spy.mockRestore();
    }
  });

  it('34-preview-programme-read-fails', async () => {
    const spy = jest
      .spyOn(adapter, 'findProgrammes')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('34-preview-programme-read-fails', preview());
    } finally {
      spy.mockRestore();
    }
  });

  // ---- writes before the unique indexes exist: 503 -----------------------
  it('35-create-before-the-indexes', async () => {
    const spy = jest
      .spyOn(adapter, 'uniqueIndexesReady')
      .mockResolvedValueOnce(false);
    try {
      await replay('35-create-before-the-indexes', create());
    } finally {
      spy.mockRestore();
    }
  });
  it('36-update-before-the-indexes', async () => {
    const spy = jest
      .spyOn(adapter, 'uniqueIndexesReady')
      .mockResolvedValueOnce(false);
    try {
      await replay(
        '36-update-before-the-indexes',
        patch(shopId(1), { shop_name: 'X' }),
      );
    } finally {
      spy.mockRestore();
    }
  });
  it('37-apply-before-the-indexes', async () => {
    const spy = jest
      .spyOn(adapter, 'uniqueIndexesReady')
      .mockResolvedValueOnce(false);
    try {
      await replay('37-apply-before-the-indexes', apply('0'.repeat(64)));
    } finally {
      spy.mockRestore();
    }
  });
  it('shop-link indexes are built by migrations', () => {
    // Keeps the fake-clock step count aligned with the Mongo recorded spec.
  });

  // ---- create -----------------------------------------------------------
  step('38-create-full', create());
  step(
    '39-create-lazada-minimal',
    post(ROUTE, {
      shop_name: 'Synthetic New Lazada',
      marketplace: 'lazada',
      country: 'TH',
      shop_url: 'https://www.lazada.co.th/shop/Synthetic-New-Lazada/',
      cashback_rate: 0,
      offer_id: String(O.lazadaTh),
    }),
  );
  step('40-create-link-unparseable', create({ shop_url: 'not a link' }));
  step(
    '41-create-lazada-product-link',
    create({
      marketplace: 'lazada',
      offer_id: String(O.lazadaTh),
      shop_url: 'https://www.lazada.co.th/products/synthetic-item.html',
    }),
  );
  step(
    '42-create-lazada-not-a-shop-link',
    create({
      marketplace: 'lazada',
      offer_id: String(O.lazadaTh),
      shop_url: 'https://www.lazada.co.th/synthetic',
    }),
  );
  step(
    '43-create-country-without-site',
    create({ marketplace: 'lazada', country: 'KH' }),
  );
  step('44-create-programme-missing', create({ offer_id: String(O.gone) }));
  step(
    '45-create-programme-no-cashback',
    create({ offer_id: String(O.noCashback) }),
  );
  step(
    '46-create-programme-other-country',
    create({ offer_id: String(O.shopeeSg) }),
  );
  step(
    '47-create-programme-lacks-domain',
    create({ offer_id: String(O.otherDomain) }),
  );
  step(
    '48-create-logo-over-http',
    create({ logo_url: 'http://example.invalid/l.png' }),
  );
  step('49-create-logo-not-a-link', create({ logo_url: 'not a link' }));
  step('50-create-xtra-week-date', create({ xtra_valid_from: '2026-W46-4' }));
  step(
    '51-create-xtra-window-reversed',
    create({
      xtra_valid_from: '2026-12-31T00:00:00.000Z',
      xtra_valid_until: '2026-12-01T00:00:00.000Z',
    }),
  );
  step(
    '52-create-shop-already-listed',
    create({ shop_url: 'https://shopee.co.th/Synthetic-Shop-A' }),
  );
  step('53-create-rate-over-100', create({ cashback_rate: 100.5 }));
  step('54-create-name-blank', create({ shop_name: '   ' }));
  step('55-create-thai-admin-asks-sg', create({ country: 'SG' }), thaiAdmin);
  step('56-create-viewer-refused', create(), viewer);

  it('57-create-write-refused', async () => {
    const spy = jest
      .spyOn(adapter, 'createShopLink')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay(
        '57-create-write-refused',
        create({ shop_url: 'https://shopee.co.th/synthetic-refused' }),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('58-create-audit-refused-after-the-write', async () => {
    const spy = jest
      .spyOn(activityAdapter, 'insertChange')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay(
        '58-create-audit-refused-after-the-write',
        create({ shop_url: 'https://shopee.co.th/synthetic-audited' }),
      );
    } finally {
      spy.mockRestore();
    }
  });

  // ---- update -----------------------------------------------------------
  step(
    '59-update-name-rate-and-switch',
    patch(shopId(1), {
      shop_name: ' Synthetic Shop A2 ',
      cashback_rate: 3.25,
      enabled: false,
    }),
  );
  step(
    '60-update-programme-logo-and-window',
    patch(shopId(2), {
      offer_id: String(O.worldwide),
      logo_url: 'https://example.invalid/logo-b.png',
      xtra_valid_from: '2026-11-01T00:00:00.000Z',
      xtra_valid_until: '2026-12-31T00:00:00.000Z',
    }),
  );
  step(
    '61-update-link-only',
    patch(shopId(4), { shop_url: 'https://shopee.co.th/synthetic-c21-new' }),
  );
  step(
    '62-update-move-to-singapore',
    patch(shopId(3), {
      country: 'sg',
      shop_url: 'https://shopee.sg/synthetic-shop-c1',
      offer_id: String(O.shopeeSg),
      logo_url: null,
      xtra_valid_until: null,
    }),
  );
  step(
    '63-update-lazada-shop-to-shopee',
    patch(shopId(6), {
      marketplace: 'shopee',
      shop_url: 'https://shopee.co.th/synthetic-shop-e',
      offer_id: String(O.shopeeTh),
    }),
  );
  step(
    '64-update-imported-shop-name',
    patch(shopId(11), { shop_name: 'Synthetic Xtra Four B' }),
  );
  step('65-update-imported-shop-switch', patch(shopId(9), { enabled: true }));
  step('66-update-nothing-to-save', patch(shopId(1), {}));
  step(
    '67-update-link-of-another-shop',
    patch(shopId(2), { shop_url: 'https://shopee.co.th/synthetic-shop-a' }),
  );
  step('68-update-unknown-shop', patch(idOf(2, 999), { shop_name: 'X' }));
  step('69-update-bad-id', patch('not-an-id', { shop_name: 'X' }));
  step(
    '70-update-shop-of-another-market',
    patch(shopId(5), { shop_name: 'X' }),
    thaiAdmin,
  );
  step(
    '71-update-thai-admin-moves-shop-to-sg',
    patch(shopId(7), { country: 'SG' }),
    thaiAdmin,
  );
  step(
    '72-update-viewer-refused',
    patch(shopId(1), { shop_name: 'X' }),
    viewer,
  );

  it('73-update-shop-gone-before-the-write', async () => {
    const orig = adapter.findShopLink.bind(adapter);
    const spy = jest
      .spyOn(adapter, 'findShopLink')
      .mockImplementationOnce(async (id: string) => {
        const found = await orig(id);
        await ctx.pool.query(
          `DELETE FROM "${ctx.schema}".shop_links WHERE id = $1`,
          [hexOf(shopId(10))],
        );
        return found;
      });
    try {
      await replay(
        '73-update-shop-gone-before-the-write',
        patch(shopId(10), { shop_name: 'Synthetic Xtra Three B' }),
      );
    } finally {
      spy.mockRestore();
      await insertShopLinkRow({ ...SHOPS[9] });
    }
  });

  it('74-update-write-refused', async () => {
    const spy = jest
      .spyOn(adapter, 'updateShopLink')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay(
        '74-update-write-refused',
        patch(shopId(5), { shop_name: 'X' }),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('75-update-audit-refused-after-the-write', async () => {
    const spy = jest
      .spyOn(activityAdapter, 'insertChange')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay(
        '75-update-audit-refused-after-the-write',
        patch(shopId(5), { shop_name: 'Synthetic Shop D2' }),
      );
    } finally {
      spy.mockRestore();
    }
  });

  // ---- the Xtra import's apply -----------------------------------------
  it('76-apply-plan-is-stale', async () => {
    await replay('76-apply-plan-is-stale', apply('0'.repeat(64)));
  });

  it('77-apply-shop-added-meanwhile', async () => {
    const competitor = shop(50, {
      shop_name: 'Synthetic Competitor',
      ...link(
        'shopee.co.th',
        '/synthetic-feed-8001',
        'shopee.co.th/synthetic-feed-8001',
      ),
    });
    const orig = adapter.importXtraShops.bind(adapter);
    const spy = jest
      .spyOn(adapter, 'importXtraShops')
      .mockImplementationOnce(async (...args) => {
        await insertShopLinkRow(competitor);
        return orig(...args);
      });
    try {
      await replay('77-apply-shop-added-meanwhile', apply(await hashNow()));
    } finally {
      spy.mockRestore();
      await ctx.pool.query(
        `DELETE FROM "${ctx.schema}".shop_links WHERE id = $1`,
        [hexOf(competitor._id as Types.ObjectId)],
      );
    }
  });

  it('78-apply-shop-edited-meanwhile', async () => {
    const orig = adapter.importXtraShops.bind(adapter);
    const spy = jest
      .spyOn(adapter, 'importXtraShops')
      .mockImplementationOnce(async (...args) => {
        await ctx.pool.query(
          `UPDATE "${ctx.schema}".shop_links SET admin_edited_at = $2 WHERE id = $1`,
          [hexOf(shopId(8)), at('2026-11-14T00:00:00.000Z')],
        );
        return orig(...args);
      });
    try {
      await replay('78-apply-shop-edited-meanwhile', apply(await hashNow()));
    } finally {
      spy.mockRestore();
      await ctx.pool.query(
        `UPDATE "${ctx.schema}".shop_links SET admin_edited_at = NULL WHERE id = $1`,
        [hexOf(shopId(8))],
      );
    }
  });

  it('79-apply-write-refused-rolls-back', async () => {
    const spy = jest
      .spyOn(adapter, 'importXtraShops')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('79-apply-write-refused-rolls-back', apply(await hashNow()));
    } finally {
      spy.mockRestore();
    }
  });

  it('80-apply-audit-refused-rolls-back', async () => {
    const spy = jest
      .spyOn(activityAdapter, 'insertRequiredChange')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('80-apply-audit-refused-rolls-back', apply(await hashNow()));
    } finally {
      spy.mockRestore();
    }
  });

  step('81-apply-not-confirmed', apply('0'.repeat(64), { confirm: false }));
  step('82-apply-hash-not-a-hash', apply('abc'));
  step(
    '83-apply-thai-admin-asks-sg',
    apply('0'.repeat(64), { country: 'SG' }),
    thaiAdmin,
  );

  it('84-apply-creates-and-updates', async () => {
    await replay('84-apply-creates-and-updates', apply(await hashNow()));
  });

  it('85-apply-again-changes-nothing', async () => {
    await replay('85-apply-again-changes-nothing', apply(await hashNow()));
  });

  step('86-preview-singapore-feed', preview('SG'));

  step('87-create-marketplace-unknown', create({ marketplace: 'tiktok' }));
  step('88-create-rate-below-zero', create({ cashback_rate: -1 }));
  step('89-create-programme-id-malformed', create({ offer_id: 'abc' }));

  // ---- two shops with one name: the list breaks the tie by id -------------
  // A new step goes at the END of the file: the clock is a step's place in
  // it. The higher id goes in first, so the collection's own order is the
  // opposite of the list's.
  it('seeds two shops with one name', async () => {
    await insertShopLinkRow(
      shop(61, {
        shop_name: 'Synthetic Tie Shop',
        ...link(
          'shopee.co.th',
          '/synthetic-tie-b',
          'shopee.co.th/synthetic-tie-b',
        ),
      }),
    );
    await insertShopLinkRow(
      shop(60, {
        shop_name: 'Synthetic Tie Shop',
        ...link(
          'shopee.co.th',
          '/synthetic-tie-a',
          'shopee.co.th/synthetic-tie-a',
        ),
      }),
    );
  });
  step('90-list-two-shops-one-name', get(`${ROUTE}?search=Tie%20Shop`));
});
