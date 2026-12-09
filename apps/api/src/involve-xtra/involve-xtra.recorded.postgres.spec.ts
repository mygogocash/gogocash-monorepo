import { Logger, ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import axios from 'axios';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import {
  assertReplayedAll,
  bootPgTestServer,
  describeWhenPg,
  encodeJson,
  RECORDED_NOW,
} from 'src/affiliate/testing/networks-recorded.postgres';

import { CommissionsXtraScheduler } from './commissions-xtra.scheduler';
import { CommissionsXtraSyncController } from './commissions-xtra-sync.controller';
import { CommissionsXtraSyncService } from './commissions-xtra-sync.service';
import { ExploreController } from './explore.controller';
import { ExploreService } from './explore.service';
import { PostgresInvolveXtraAdapter } from './involve-xtra.postgres.adapter';
import { INVOLVE_CAMPAIGN_SOURCE } from './schemas/involve-campaign.schema';
import {
  INVOLVE_SHOP_MARKETPLACE,
  INVOLVE_SHOP_SOURCE,
} from './schemas/involve-shop.schema';

const RECORD_DIR = join(__dirname, '../test-support/recorded/involve-xtra');
const SCHEMA = 'public';
const NOW = RECORDED_NOW;

function normalizeFixtureUtcTimestamp(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
    ? `${raw.replace(' ', 'T')}.000Z`
    : raw;
}

const RAW_SHOPEEXTRA_FIXTURE = JSON.parse(
  readFileSync(
    join(__dirname, '__fixtures__', 'shopeextra-th.sample.json'),
    'utf8',
  ),
) as {
  status: string;
  message: string;
  data: {
    page: number;
    limit: number;
    count: number;
    nextPage: number | null;
    data: Array<Record<string, unknown>>;
  };
};

const SHOPEEXTRA_FIXTURE = {
  ...RAW_SHOPEEXTRA_FIXTURE,
  data: {
    ...RAW_SHOPEEXTRA_FIXTURE.data,
    data: RAW_SHOPEEXTRA_FIXTURE.data.data.map((row) => ({
      ...row,
      period_start_time: normalizeFixtureUtcTimestamp(row.period_start_time),
      period_end_time: normalizeFixtureUtcTimestamp(row.period_end_time),
    })),
  },
};

const OFFER_PARENT = new Types.ObjectId('65c000000000000000000001');
const OFFER_PLATFORM = new Types.ObjectId('65c000000000000000000002');
const OFFER_VN = new Types.ObjectId('65c000000000000000000003');
const OFFER_DISPLAY = new Types.ObjectId('65c000000000000000000004');
const OFFER_NULL_NAME = new Types.ObjectId('65c000000000000000000005');
const OFFER_NO_COUNTRIES = new Types.ObjectId('65c000000000000000000000');

const SHOP_LIVE = {
  source: INVOLVE_SHOP_SOURCE,
  marketplace: INVOLVE_SHOP_MARKETPLACE,
  shopId: 2001,
  shopName: 'Recorded Alpha',
  shopType: 'mall',
  shopLink: 'https://shopee.co.th/recorded-alpha',
  parentOfferName: 'Shopee Thailand',
  offerId: OFFER_PLATFORM,
  country: 'Thailand',
  cashbackRate: 0.02,
  trackingLink: 'https://invl.me/recorded-alpha',
  active: true,
  periodEnd: new Date('2026-12-31T23:59:59.000Z'),
  syncedAt: NOW,
};

const SHOP_STALE = {
  ...SHOP_LIVE,
  shopId: 2002,
  shopName: 'Stale Shop',
  periodEnd: new Date('2026-01-01T00:00:00.000Z'),
};

const SHOP_COVERAGE = {
  ...SHOP_LIVE,
  shopId: 2422275,
  shopName: 'Coverage Shop',
  cashbackRate: 0.03,
  trackingLink: 'https://invl.me/coverage',
};

const SHOP_COVERAGE_TWO = {
  ...SHOP_LIVE,
  shopId: 2422276,
  shopName: 'Coverage Two Dated',
  cashbackRate: 0.03,
  trackingLink: 'https://invl.me/coverage-two',
};

const CAMPAIGN_TH = {
  source: INVOLVE_CAMPAIGN_SOURCE,
  campaignBannerId: 901,
  offerName: 'Shopee Thailand',
  campaignName: 'TH Voucher',
  voucherCode: 'THSAVE',
  trackingLink: 'https://invl.me/th-deal',
  country: 'Thailand',
  categoryKey: 'fashion',
  active: true,
  dateEnd: new Date('2026-12-31T23:59:59.000Z'),
  offerId: OFFER_PLATFORM,
  syncedAt: NOW,
};

const CAMPAIGN_VN = {
  ...CAMPAIGN_TH,
  campaignBannerId: 902,
  country: 'Vietnam',
  campaignName: 'VN Voucher',
  voucherCode: 'VNSAVE',
};

function shopOid(n: number) {
  return new Types.ObjectId(`65e${String(n).padStart(21, '0')}`);
}

function withoutField<T extends Record<string, unknown>>(
  doc: T,
  field: keyof T,
): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...doc };
  delete copy[field as string];
  return copy;
}

function hexId(value: unknown): string {
  if (typeof value === 'string') return value.toLowerCase();
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  return new Types.ObjectId().toHexString();
}

type PartnerMode =
  | 'shopeextra'
  | 'empty-shops'
  | 'empty-campaigns'
  | 'campaigns-mixed'
  | 'paged-retry'
  | 'error';

describeWhenPg('involve-xtra recorded PG parity (#6398 Part 8)', () => {
  jest.setTimeout(180_000);
  const replayed = new Set<string>();
  const OLD_ENV = { ...process.env };
  let pool: Pool;
  let stopPg: () => Promise<void>;
  let app: INestApplication;
  let explore: ExploreService;
  let exploreNoFee: ExploreService;
  let sync: CommissionsXtraSyncService;
  let scheduler: CommissionsXtraScheduler;
  const analyticsCalls: unknown[] = [];
  const partnerCalls: unknown[] = [];
  let partnerMode: PartnerMode = 'shopeextra';
  let pagedRetryAttempt = 0;
  let analyticsFailOnce = false;
  let postSpy: jest.SpyInstance | undefined;
  const failures: string[] = [];
  let nextSeedOfferId = 900_000;

  async function seedShopRow(doc: Record<string, unknown>): Promise<void> {
    const id = hexId(doc._id);
    const shopId =
      doc.shopId === undefined || doc.shopId === null
        ? { value: null, kind: null }
        : typeof doc.shopId === 'number'
          ? { value: String(doc.shopId), kind: 'number' }
          : { value: String(doc.shopId), kind: 'string' };
    const offerId =
      doc.offerId === undefined
        ? { value: null, kind: null }
        : doc.offerId === null
          ? { value: null, kind: 'null' }
          : { value: hexId(doc.offerId), kind: 'objectid' };
    const cashbackRate =
      doc.cashbackRate === undefined || doc.cashbackRate === null
        ? { numeric: null, text: null, kind: null }
        : typeof doc.cashbackRate === 'number'
          ? { numeric: String(doc.cashbackRate), text: null, kind: 'number' }
          : { numeric: null, text: String(doc.cashbackRate), kind: 'string' };
    const periodEnd =
      doc.periodEnd === undefined
        ? { value: null, kind: null }
        : doc.periodEnd === null
          ? { value: null, kind: 'null' }
          : { value: (doc.periodEnd as Date).toISOString(), kind: 'instant' };
    const categoryKey =
      doc.categoryKey === undefined
        ? { value: null, kind: null }
        : doc.categoryKey === null
          ? { value: null, kind: 'null' }
          : { value: String(doc.categoryKey), kind: 'string' };
    const syncedAt =
      doc.syncedAt === undefined
        ? { value: null, kind: null }
        : doc.syncedAt === null
          ? { value: null, kind: 'null' }
          : { value: (doc.syncedAt as Date).toISOString(), kind: 'instant' };
    const active =
      doc.active === undefined || doc.active === null
        ? { bool: null, text: null, kind: null }
        : typeof doc.active === 'boolean'
          ? { bool: doc.active, text: null, kind: 'bool' }
          : { bool: null, text: String(doc.active), kind: 'string' };

    await pool.query(
      `INSERT INTO "${SCHEMA}".involve_shops (
           id, source, shop_id, shop_id_kind, marketplace, shop_name, shop_type,
           shop_link, shop_image, shop_banner, parent_offer_name,
           offer_id, offer_id_kind, country,
           cashback_rate, cashback_rate_text, cashback_rate_kind,
           commission_rate_raw, period_start, period_end, period_end_kind,
           tracking_link, category_key, category_key_kind, source_hash,
           synced_at, synced_at_kind, active, active_text, active_kind,
           created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10::text[], $11,
           $12, $13, $14,
           $15::numeric, $16, $17,
           $18, $19::timestamptz, $20::timestamptz, $21,
           $22, $23, $24, $25,
           $26::timestamptz, $27, $28, $29, $30,
           $31::timestamptz, $32::timestamptz
         )`,
      [
        id,
        doc.source ?? null,
        shopId.value,
        shopId.kind,
        doc.marketplace ?? null,
        doc.shopName ?? null,
        doc.shopType ?? null,
        doc.shopLink ?? null,
        doc.shopImage ?? null,
        doc.shopBanner ?? null,
        doc.parentOfferName ?? null,
        offerId.value,
        offerId.kind,
        doc.country ?? null,
        cashbackRate.numeric,
        cashbackRate.text,
        cashbackRate.kind,
        doc.commissionRateRaw ?? null,
        doc.periodStart instanceof Date ? doc.periodStart.toISOString() : null,
        periodEnd.value,
        periodEnd.kind,
        doc.trackingLink ?? null,
        categoryKey.value,
        categoryKey.kind,
        doc.sourceHash ?? null,
        syncedAt.value,
        syncedAt.kind,
        active.bool,
        active.text,
        active.kind,
        doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null,
        doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : null,
      ],
    );
  }

  async function seedCampaignRow(doc: Record<string, unknown>): Promise<void> {
    const id = hexId(doc._id);
    const dateStart =
      doc.dateStart === undefined
        ? { value: null, kind: null }
        : doc.dateStart === null
          ? { value: null, kind: 'null' }
          : { value: (doc.dateStart as Date).toISOString(), kind: 'instant' };
    const dateEnd =
      doc.dateEnd === undefined
        ? { value: null, kind: null }
        : doc.dateEnd === null
          ? { value: null, kind: 'null' }
          : { value: (doc.dateEnd as Date).toISOString(), kind: 'instant' };
    const categoryKey =
      doc.categoryKey === undefined
        ? { value: null, kind: null }
        : doc.categoryKey === null
          ? { value: null, kind: 'null' }
          : { value: String(doc.categoryKey), kind: 'string' };
    const offerId =
      doc.offerId === undefined
        ? { value: null, kind: null }
        : doc.offerId === null
          ? { value: null, kind: 'null' }
          : { value: hexId(doc.offerId), kind: 'objectid' };

    await pool.query(
      `INSERT INTO "${SCHEMA}".involve_campaigns (
           id, source, campaign_banner_id, offer_id_numeric, merchant_id,
           offer_name, campaign_name, description, voucher_code,
           date_start, date_start_kind, date_end, date_end_kind,
           banner_image_url, tracking_link, category_key, category_key_kind,
           with_banner, offer_id, offer_id_kind, country, source_hash,
           synced_at, active, created_at, updated_at
         ) VALUES (
           $1, $2, $3::bigint, $4::bigint, $5::bigint,
           $6, $7, $8, $9,
           $10::timestamptz, $11, $12::timestamptz, $13,
           $14, $15, $16, $17,
           $18, $19, $20, $21, $22,
           $23::timestamptz, $24, $25::timestamptz, $26::timestamptz
         )`,
      [
        id,
        doc.source ?? null,
        doc.campaignBannerId ?? null,
        doc.offerIdNumeric ?? null,
        doc.merchantId ?? null,
        doc.offerName ?? null,
        doc.campaignName ?? null,
        doc.description ?? null,
        doc.voucherCode ?? null,
        dateStart.value,
        dateStart.kind,
        dateEnd.value,
        dateEnd.kind,
        doc.bannerImageUrl ?? null,
        doc.trackingLink ?? null,
        categoryKey.value,
        categoryKey.kind,
        doc.withBanner ?? null,
        offerId.value,
        offerId.kind,
        doc.country ?? null,
        doc.sourceHash ?? null,
        doc.syncedAt instanceof Date ? doc.syncedAt.toISOString() : null,
        doc.active ?? null,
        doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null,
        doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : null,
      ],
    );
  }

  async function seedOfferRow(doc: Record<string, unknown>): Promise<void> {
    const offerId =
      typeof doc.offer_id === 'number' ? doc.offer_id : (nextSeedOfferId += 1);
    await pool.query(
      `INSERT INTO "${SCHEMA}".offers (id, source, offer_id, offer_name, offer_name_display, countries)
         VALUES ($1, $2, $3::bigint, $4, $5, $6)`,
      [
        hexId(doc._id),
        doc.source ?? 'involve',
        offerId,
        doc.offer_name ?? null,
        doc.offer_name_display ?? null,
        doc.countries ?? null,
      ],
    );
  }

  async function seedFeeRow(doc: Record<string, unknown>): Promise<void> {
    const id = hexId(doc._id);
    const hasSystem = Object.prototype.hasOwnProperty.call(doc, 'system');
    let system: string | null = null;
    let systemStored: boolean | null = null;
    let systemKind: string | null = null;
    let systemRaw: string | null = null;
    if (hasSystem && doc.system !== undefined) {
      systemStored = true;
      if (doc.system === null) {
        systemKind = 'null';
      } else if (typeof doc.system === 'number') {
        system = String(doc.system);
        systemKind = 'number';
      } else {
        systemRaw = String(doc.system);
        systemKind = 'text';
      }
    }
    await pool.query(
      `INSERT INTO "${SCHEMA}".fee_rates (
           id, system, system_stored, system_kind, system_raw
         ) VALUES ($1, $2::numeric, $3, $4, $5)`,
      [id, system, systemStored, systemKind, systemRaw],
    );
  }

  function installPartnerStub() {
    postSpy?.mockRestore();
    postSpy = jest
      .spyOn(axios, 'post')
      .mockImplementation(async (url, body) => {
        partnerCalls.push({ url, body });
        const path = String(url).replace('https://api.involve.asia/api', '');
        if (path === '/shopeextra/all') {
          if (partnerMode === 'error') {
            throw new Error('partner down');
          }
          if (partnerMode === 'empty-shops') {
            return {
              data: {
                status: 'success',
                data: { count: 0, nextPage: null, data: [] },
              },
            };
          }
          if (partnerMode === 'paged-retry') {
            pagedRetryAttempt += 1;
            if (pagedRetryAttempt === 1) {
              const err = new Error('unauthorized') as Error & {
                response?: { status: number };
              };
              err.response = { status: 401 };
              throw err;
            }
            if (pagedRetryAttempt === 2) {
              const err = new Error('rate limited') as Error & {
                response?: { status: number };
              };
              err.response = { status: 429 };
              throw err;
            }
            const pageNum = (body as { page?: number })?.page ?? 1;
            if (pageNum === 1) {
              return {
                data: {
                  status: 'success',
                  data: {
                    count: 2,
                    nextPage: 2,
                    data: [SHOPEEXTRA_FIXTURE.data.data[0]],
                  },
                },
              };
            }
            return {
              data: {
                status: 'success',
                data: {
                  count: 2,
                  nextPage: null,
                  data: [SHOPEEXTRA_FIXTURE.data.data[1]],
                },
              },
            };
          }
          return { data: SHOPEEXTRA_FIXTURE };
        }
        if (path === '/campaigns/all') {
          if (partnerMode === 'error') {
            throw new Error('partner down');
          }
          if (partnerMode === 'empty-campaigns') {
            return {
              data: {
                status: 'success',
                data: { count: 0, nextPage: null, data: [] },
              },
            };
          }
          const country = (body as { filters?: { country?: string } })?.filters
            ?.country;
          if (partnerMode === 'campaigns-mixed' && country !== 'Vietnam') {
            return {
              data: {
                status: 'success',
                data: {
                  count: 3,
                  nextPage: null,
                  data: [
                    {
                      campaign_banner_id: 55,
                      offer_name: 'Shopee Thailand',
                      voucher_code: 'SAVE20',
                      tracking_link: 'https://invl.me/deal',
                    },
                    {
                      campaign_banner_id: 56,
                      voucher_code: 'NONAME',
                      tracking_link: 'https://invl.me/noname',
                    },
                    {
                      campaign_banner_id: 99,
                      offer_name: 'Shopee Thailand',
                      tracking_link: '',
                    },
                  ],
                },
              },
            };
          }
          return {
            data: {
              status: 'success',
              data: {
                count: 1,
                nextPage: null,
                data: [
                  {
                    campaign_banner_id: country === 'Vietnam' ? 77 : 55,
                    offer_name: `Shopee ${country ?? 'Thailand'}`,
                    voucher_code: 'SAVE20',
                    tracking_link: 'https://invl.me/deal',
                  },
                ],
              },
            },
          };
        }
        throw new Error(`Unstubbed Involve path ${path}`);
      });
  }

  async function seedExploreWorld() {
    await pool.query(
      `TRUNCATE "${SCHEMA}".involve_shops, "${SCHEMA}".involve_campaigns, "${SCHEMA}".offers, "${SCHEMA}".fee_rates RESTART IDENTITY`,
    );
    await seedFeeRow({ system: 25 });
    await seedOfferRow({
      _id: OFFER_PARENT,
      offer_name: 'Shopee Thailand',
      offer_name_display: 'Shopee Thailand',
      countries: 'Thailand',
      source: 'involve',
    });
    await seedOfferRow({
      _id: OFFER_PLATFORM,
      offer_name: 'Shopee Platform',
      source: 'involve',
    });
    const pagingShops = Array.from({ length: 19 }, (_, index) => ({
      ...SHOP_LIVE,
      _id: shopOid(200 + index),
      shopId: 2200 + index,
      shopName: `Listed Shop ${index + 1}`,
      cashbackRate: 0.01 + index * 0.001,
    }));
    const openEndedMissing = withoutField(
      {
        ...SHOP_LIVE,
        _id: shopOid(312),
        shopId: 9912,
        shopName: 'Open Ended Missing',
        cashbackRate: 0.0204,
      },
      'periodEnd',
    );
    const decoys: Array<Record<string, unknown>> = [
      {
        ...SHOP_LIVE,
        _id: shopOid(301),
        shopId: 9901,
        shopName: 'Decoy Inactive',
        active: false,
      },
      {
        ...SHOP_STALE,
        _id: shopOid(302),
        shopId: 9902,
        shopName: 'Decoy Expired Window',
      },
      {
        ...SHOP_LIVE,
        _id: shopOid(303),
        shopId: 9903,
        shopName: 'Decoy Vietnam',
        country: 'Vietnam',
      },
      {
        ...SHOP_LIVE,
        _id: shopOid(304),
        shopId: 9904,
        shopName: 'Decoy Marketplace',
        marketplace: 'lazada',
      },
      {
        ...SHOP_LIVE,
        _id: shopOid(305),
        shopId: 9905,
        shopName: 'Decoy Search Miss',
      },
      {
        ...SHOP_LIVE,
        _id: shopOid(306),
        shopId: 9906,
        shopName: 'Decoy Preferred Type',
        shopType: 'preferred',
      },
      {
        ...SHOP_LIVE,
        _id: shopOid(307),
        shopId: 9907,
        shopName: 'Decoy Floor Miss',
        cashbackRate: 0.001,
      },
      {
        ...SHOP_LIVE,
        _id: shopOid(308),
        shopId: 9908,
        shopName: 'Decoy Other Offer',
        offerId: OFFER_PARENT,
      },
      {
        ...SHOP_LIVE,
        _id: shopOid(310),
        shopId: 9910,
        shopName: 'Decoy Other Source',
        source: 'other_source',
      },
      {
        ...SHOP_LIVE,
        _id: shopOid(311),
        shopId: 9911,
        shopName: 'Open Ended Null',
        periodEnd: null,
        cashbackRate: 0.0205,
      },
      openEndedMissing,
      {
        ...SHOP_LIVE,
        _id: shopOid(313),
        shopId: 9913,
        shopName: 'Boundary Now',
        periodEnd: NOW,
        cashbackRate: 0.0203,
      },
    ];
    for (const row of [
      {
        ...SHOP_LIVE,
        _id: shopOid(309),
        shopId: 9909,
        shopName: 'Sort Tie High Id',
        cashbackRate: SHOP_LIVE.cashbackRate,
      },
      { ...SHOP_LIVE, _id: shopOid(1) },
      { ...SHOP_STALE, _id: shopOid(2) },
      { ...SHOP_COVERAGE, _id: shopOid(3) },
      ...pagingShops,
      ...decoys,
      withoutField(
        {
          ...SHOP_LIVE,
          _id: shopOid(314),
          shopId: 9914,
          shopName: 'Decoy Missing Active',
          cashbackRate: 0.05,
        },
        'active',
      ),
      withoutField(
        {
          ...SHOP_LIVE,
          _id: shopOid(315),
          shopId: 9915,
          shopName: 'Decoy Missing Source',
          cashbackRate: 0.05,
        },
        'source',
      ),
      withoutField(
        {
          ...SHOP_LIVE,
          _id: shopOid(316),
          shopId: 9916,
          shopName: 'Decoy Missing Marketplace',
          cashbackRate: 0.05,
        },
        'marketplace',
      ),
    ]) {
      await seedShopRow(row);
    }

    for (const camp of [
      { ...CAMPAIGN_TH, _id: shopOid(10) },
      { ...CAMPAIGN_VN, _id: shopOid(11) },
      {
        ...CAMPAIGN_TH,
        _id: shopOid(12),
        campaignBannerId: 903,
        active: false,
        voucherCode: 'DECOY-OFF',
      },
      {
        ...CAMPAIGN_TH,
        _id: shopOid(13),
        campaignBannerId: 904,
        dateEnd: new Date('2020-01-01T00:00:00.000Z'),
        voucherCode: 'DECOY-OLD',
      },
      {
        ...CAMPAIGN_TH,
        _id: shopOid(14),
        campaignBannerId: 905,
        country: 'Singapore',
        voucherCode: 'DECOY-SG',
      },
      {
        ...CAMPAIGN_TH,
        _id: shopOid(16),
        campaignBannerId: 907,
        source: 'other_source',
        voucherCode: 'DECOY-SOURCE',
      },
      {
        ...CAMPAIGN_VN,
        _id: shopOid(17),
        campaignBannerId: 908,
        categoryKey: 'electronics',
        campaignName: 'VN Electronics Voucher',
        voucherCode: 'VN-ELEC',
      },
      {
        ...CAMPAIGN_TH,
        _id: shopOid(18),
        campaignBannerId: 909,
        offerId: OFFER_PARENT,
        campaignName: 'TH Other Offer Voucher',
        voucherCode: 'DECOY-OFFER',
      },
      withoutField(
        {
          ...CAMPAIGN_TH,
          _id: shopOid(19),
          campaignBannerId: 910,
          campaignName: 'TH Missing Country',
          voucherCode: 'DECOY-NO-COUNTRY',
        },
        'country',
      ),
      {
        ...CAMPAIGN_TH,
        _id: shopOid(28),
        campaignBannerId: 919,
        country: null,
        campaignName: 'TH Null Country',
        voucherCode: 'DECOY-NULL-COUNTRY',
      },
      {
        ...CAMPAIGN_TH,
        _id: shopOid(20),
        campaignBannerId: 911,
        dateEnd: null,
        campaignName: 'TH Open Null',
        voucherCode: 'TH-OPEN-NULL',
      },
      withoutField(
        {
          ...CAMPAIGN_TH,
          _id: shopOid(21),
          campaignBannerId: 912,
          campaignName: 'TH Open Missing',
          voucherCode: 'TH-OPEN-MISSING',
        },
        'dateEnd',
      ),
      {
        ...CAMPAIGN_VN,
        _id: shopOid(22),
        campaignBannerId: 913,
        categoryKey: null,
        campaignName: 'VN Cat Null',
        voucherCode: 'VN-CAT-NULL',
      },
      withoutField(
        {
          ...CAMPAIGN_VN,
          _id: shopOid(23),
          campaignBannerId: 914,
          campaignName: 'VN Cat Missing',
          voucherCode: 'VN-CAT-MISSING',
        },
        'categoryKey',
      ),
      withoutField(
        {
          ...CAMPAIGN_TH,
          _id: shopOid(24),
          campaignBannerId: 915,
          campaignName: 'TH Missing Offer',
          voucherCode: 'DECOY-NO-OFFER',
        },
        'offerId',
      ),
      {
        ...CAMPAIGN_TH,
        _id: shopOid(25),
        campaignBannerId: 916,
        offerId: null,
        campaignName: 'TH Null Offer',
        voucherCode: 'DECOY-NULL-OFFER',
      },
      withoutField(
        {
          ...CAMPAIGN_TH,
          _id: shopOid(26),
          campaignBannerId: 917,
          campaignName: 'TH Missing Active',
          voucherCode: 'DECOY-NO-ACTIVE',
        },
        'active',
      ),
      withoutField(
        {
          ...CAMPAIGN_TH,
          _id: shopOid(27),
          campaignBannerId: 918,
          campaignName: 'TH Missing Source',
          voucherCode: 'DECOY-NO-SOURCE',
        },
        'source',
      ),
    ]) {
      await seedCampaignRow(camp);
    }
  }

  async function seedSyncBaseline() {
    partnerMode = 'shopeextra';
    pagedRetryAttempt = 0;
    analyticsFailOnce = false;
    await pool.query(
      `TRUNCATE "${SCHEMA}".involve_shops, "${SCHEMA}".involve_campaigns, "${SCHEMA}".offers RESTART IDENTITY`,
    );
    for (const row of [
      {
        _id: shopOid(906),
        source: 'other_source',
        shopId: 1001,
        active: false,
        shopName: 'Other Source Same ShopId',
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopLink: 'https://shopee.co.th/other-1001',
        country: 'Thailand',
        cashbackRate: 0.005,
        trackingLink: 'https://invl.me/other-1001',
      },
      {
        _id: shopOid(899),
        shopId: 1001,
        active: false,
        shopName: 'No Source Same ShopId',
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopLink: 'https://shopee.co.th/no-source-1001',
        country: 'Thailand',
        cashbackRate: 0.005,
        trackingLink: 'https://invl.me/no-source-1001',
      },
      {
        _id: shopOid(900),
        source: INVOLVE_SHOP_SOURCE,
        shopId: 1001,
        active: false,
        shopName: 'Stale Alpha',
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopLink: 'https://shopee.co.th/stale-alpha',
        country: 'Thailand',
        cashbackRate: 0.005,
        trackingLink: 'https://invl.me/stale-alpha',
      },
      {
        _id: shopOid(901),
        source: INVOLVE_SHOP_SOURCE,
        shopId: 9001,
        active: true,
        shopName: 'Old Shop',
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopLink: 'https://shopee.co.th/old',
        country: 'Thailand',
        cashbackRate: 0.01,
        trackingLink: 'https://invl.me/old',
      },
      {
        _id: shopOid(902),
        source: INVOLVE_SHOP_SOURCE,
        shopId: 9002,
        active: false,
        shopName: 'Already Inactive Shop',
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopLink: 'https://shopee.co.th/inactive',
        country: 'Thailand',
        cashbackRate: 0.01,
        trackingLink: 'https://invl.me/inactive',
      },
      {
        _id: shopOid(903),
        source: 'other_source',
        shopId: 9003,
        active: true,
        shopName: 'Other Source Shop',
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopLink: 'https://shopee.co.th/other',
        country: 'Thailand',
        cashbackRate: 0.01,
        trackingLink: 'https://invl.me/other',
      },
      {
        _id: shopOid(904),
        source: INVOLVE_SHOP_SOURCE,
        active: true,
        shopName: 'No ShopId Active',
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopLink: 'https://shopee.co.th/no-id',
        country: 'Thailand',
        cashbackRate: 0.01,
        trackingLink: 'https://invl.me/no-id',
      },
      {
        _id: shopOid(905),
        source: INVOLVE_SHOP_SOURCE,
        shopId: 9004,
        shopName: 'Missing Active Shop',
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopLink: 'https://shopee.co.th/no-active',
        country: 'Thailand',
        cashbackRate: 0.01,
        trackingLink: 'https://invl.me/no-active',
      },
      {
        _id: shopOid(907),
        shopId: 9005,
        active: true,
        shopName: 'No Source Active Shop',
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopLink: 'https://shopee.co.th/no-source',
        country: 'Thailand',
        cashbackRate: 0.01,
        trackingLink: 'https://invl.me/no-source',
      },
    ]) {
      await seedShopRow(row);
    }
    for (const camp of [
      {
        _id: shopOid(806),
        source: 'other_source',
        campaignBannerId: 55,
        active: false,
        country: 'Thailand',
        trackingLink: 'https://invl.me/other-55',
        voucherCode: 'OTHER55',
      },
      {
        _id: shopOid(799),
        campaignBannerId: 55,
        active: false,
        country: 'Thailand',
        trackingLink: 'https://invl.me/no-source-55',
        voucherCode: 'NOSOURCE55',
      },
      {
        _id: shopOid(800),
        source: INVOLVE_CAMPAIGN_SOURCE,
        campaignBannerId: 55,
        active: false,
        country: 'Thailand',
        trackingLink: 'https://invl.me/old-55',
        voucherCode: 'OLD55',
      },
      {
        _id: shopOid(801),
        source: INVOLVE_CAMPAIGN_SOURCE,
        campaignBannerId: 8001,
        active: true,
        country: 'Thailand',
        trackingLink: 'https://invl.me/old-deal',
        voucherCode: 'OLD',
      },
      {
        _id: shopOid(802),
        source: INVOLVE_CAMPAIGN_SOURCE,
        campaignBannerId: 8002,
        active: false,
        country: 'Thailand',
        trackingLink: 'https://invl.me/inactive-deal',
        voucherCode: 'INACTIVE',
      },
      {
        _id: shopOid(803),
        source: 'other_source',
        campaignBannerId: 8003,
        active: true,
        country: 'Thailand',
        trackingLink: 'https://invl.me/other-deal',
        voucherCode: 'OTHER',
      },
      {
        _id: shopOid(804),
        source: INVOLVE_CAMPAIGN_SOURCE,
        active: true,
        country: 'Thailand',
        trackingLink: 'https://invl.me/no-banner-id',
        voucherCode: 'NOBANNERID',
      },
      {
        _id: shopOid(805),
        source: INVOLVE_CAMPAIGN_SOURCE,
        campaignBannerId: 8004,
        country: 'Thailand',
        trackingLink: 'https://invl.me/no-active-deal',
        voucherCode: 'NOACTIVE',
      },
      {
        _id: shopOid(807),
        campaignBannerId: 8005,
        active: true,
        country: 'Thailand',
        trackingLink: 'https://invl.me/no-source-deal',
        voucherCode: 'NOSOURCE',
      },
    ]) {
      await seedCampaignRow(camp);
    }
  }

  async function withEnv(
    vars: Record<string, string | null>,
    run: () => Promise<unknown>,
  ) {
    const saved = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(vars)) {
      saved.set(
        key,
        Object.prototype.hasOwnProperty.call(process.env, key)
          ? process.env[key]
          : undefined,
      );
      if (value === null) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      return await run();
    } finally {
      for (const [key, prev] of saved) {
        if (prev === undefined) delete process.env[key];
        else process.env[key] = prev;
      }
    }
  }

  async function replayStep(
    name: string,
    run: () => Promise<unknown>,
    prepare?: () => Promise<void>,
    env?: Record<string, string | null>,
  ) {
    replayed.add(`${name}.json`);
    const minutes = parseInt(name, 10);
    if (!Number.isNaN(minutes)) {
      jest.setSystemTime(new Date(RECORDED_NOW.getTime() + minutes * 60_000));
    }
    try {
      if (prepare) await prepare();
      partnerCalls.length = 0;
      analyticsCalls.length = 0;
      const lines: Array<{ level: string; message: string }> = [];
      const spies = (['log', 'warn', 'error'] as const).map((level) =>
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((msg: unknown) => {
            lines.push({ level, message: String(msg) });
          }),
      );
      let out: unknown;
      try {
        out = await (env ? withEnv(env, run) : run());
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      const rec = JSON.parse(
        readFileSync(join(RECORD_DIR, `${name}.json`), 'utf8'),
      ) as {
        output: unknown;
        effects?: {
          logs?: Array<{ level: string; message: string }>;
          partnerCalls?: unknown[];
          analyticsCalls?: unknown[];
        };
      };
      const encodedOut =
        out === undefined ? { $undefined: true } : encodeJson(out);
      if (name === '05-list-deals-default') {
        const sortDeals = (payload: unknown) => {
          const p = payload as { data: Array<Record<string, unknown>> };
          return {
            ...p,
            data: [...p.data].sort((a, b) => {
              const da = String(a.dateEnd ?? '');
              const db = String(b.dateEnd ?? '');
              if (da !== db) return da < db ? 1 : -1;
              return String(a._id ?? '') < String(b._id ?? '') ? -1 : 1;
            }),
          };
        };
        expect(sortDeals(encodedOut)).toEqual(sortDeals(rec.output));
      } else {
        expect(encodedOut).toEqual(rec.output);
      }
      expect(lines).toEqual(rec.effects?.logs ?? []);
      expect(encodeJson(partnerCalls.splice(0))).toEqual(
        rec.effects?.partnerCalls ?? [],
      );
      expect(encodeJson(analyticsCalls.splice(0))).toEqual(
        rec.effects?.analyticsCalls ?? [],
      );
    } catch (error) {
      failures.push(
        `${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async function caught(run: () => Promise<unknown>) {
    try {
      const value = await run();
      return { ok: true, value: value === undefined ? null : value };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async function routeAnswer(path: string) {
    const res = await request(app.getHttpServer()).get(path);
    return { status: res.status, body: res.body };
  }

  async function adminPostAnswer(path: string, role: string = 'superadmin') {
    const res = await request(app.getHttpServer())
      .post(path)
      .set('x-test-admin-role', role);
    return { status: res.status, body: res.body };
  }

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
    installPartnerStub();
    const pg = await bootPgTestServer(SCHEMA);
    pool = pg.pool;
    stopPg = pg.stop;

    const store = new PostgresInvolveXtraAdapter(pool, SCHEMA);
    const storeNoFee = new PostgresInvolveXtraAdapter(pool, SCHEMA, {
      hasFeeRates: false,
    });
    explore = new ExploreService(store);
    exploreNoFee = new ExploreService(storeNoFee);
    sync = new CommissionsXtraSyncService(
      store,
      {
        getAccessToken: async () => 'synthetic-token',
        signIn: async () => ({ data: { token: 'synthetic-token-2' } }),
      } as never,
      {
        capture: async (...args: unknown[]) => {
          analyticsCalls.push(args);
          if (analyticsFailOnce) {
            analyticsFailOnce = false;
            throw new Error('analytics unavailable');
          }
        },
      } as never,
    );
    scheduler = new CommissionsXtraScheduler(sync);

    const moduleRef = await Test.createTestingModule({
      controllers: [ExploreController, CommissionsXtraSyncController],
      providers: [
        { provide: ExploreService, useValue: explore },
        { provide: CommissionsXtraSyncService, useValue: sync },
        RolesGuard,
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue({
        canActivate(context: {
          switchToHttp: () => {
            getRequest: () => {
              headers?: Record<string, unknown>;
              user?: unknown;
            };
          };
        }) {
          const req = context.switchToHttp().getRequest();
          const roleHeader = req.headers?.['x-test-admin-role'];
          req.user = {
            role: typeof roleHeader === 'string' ? roleHeader : 'superadmin',
          };
          return true;
        },
      })
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  beforeEach(() => {
    partnerMode = 'shopeextra';
    pagedRetryAttempt = 0;
    analyticsFailOnce = false;
    delete process.env.INVOLVE_XTRA_MARKETS;
    delete process.env.CRON_ENABLED;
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
    postSpy?.mockRestore();
    jest.useRealTimers();
    try {
      await app?.close();
      assertReplayedAll(RECORD_DIR, replayed);
    } finally {
      await stopPg?.();
    }
  });

  it('records every entry point', async () => {
    await replayStep(
      '01-list-shops-default',
      () => explore.listShops({ limit: 20, page: 1 }, NOW),
      seedExploreWorld,
    );
    await replayStep(
      '02-list-shops-search-and-floor',
      () =>
        explore.listShops(
          {
            search: 'Alpha',
            cashbackMin: 0.01,
            shopType: 'mall',
            sort: 'lowest_cashback',
            page: 1,
            limit: 1,
          },
          NOW,
        ),
      async () => {
        await seedExploreWorld();
        for (const extra of [
          {
            ...SHOP_LIVE,
            _id: shopOid(401),
            shopId: 9101,
            shopName: 'Alpha Budget',
            shopType: 'mall',
            cashbackRate: 0.016,
          },
          {
            ...SHOP_LIVE,
            _id: shopOid(402),
            shopId: 9102,
            shopName: 'Alpha Preferred',
            shopType: 'preferred',
            cashbackRate: 0.014,
          },
          {
            ...SHOP_LIVE,
            _id: shopOid(403),
            shopId: 9103,
            shopName: 'Alpha Tiny',
            shopType: 'mall',
            cashbackRate: 0.005,
          },
          withoutField(
            {
              ...SHOP_LIVE,
              _id: shopOid(404),
              shopId: 9104,
              shopName: 'Alpha Missing Type',
              cashbackRate: 0.015,
            },
            'shopType',
          ),
          {
            ...SHOP_LIVE,
            _id: shopOid(406),
            shopId: 9106,
            shopName: 'Alpha Null Type',
            shopType: null,
            cashbackRate: 0.0145,
          },
        ]) {
          await seedShopRow(extra);
        }
      },
    );
    await replayStep(
      '14-list-shops-latest',
      () =>
        explore.listShops(
          { search: 'Clock', sort: 'latest', page: 1, limit: 2 },
          NOW,
        ),
      async () => {
        await seedExploreWorld();
        await seedShopRow({
          ...SHOP_LIVE,
          _id: shopOid(501),
          shopId: 9301,
          shopName: 'Clock Older',
          cashbackRate: 0.02,
          syncedAt: new Date('2026-11-14T00:00:00.000Z'),
        });
        await seedShopRow({
          ...SHOP_LIVE,
          _id: shopOid(502),
          shopId: 9302,
          shopName: 'Clock Newer',
          cashbackRate: 0.02,
          syncedAt: new Date('2026-11-16T00:00:00.000Z'),
        });
      },
    );
    await replayStep(
      '15-list-shops-country-fallback',
      () => explore.listShops({ country: 'ZZ', limit: 5, page: 1 }, NOW),
      seedExploreWorld,
    );
    await replayStep(
      '03-list-shops-platform-offer',
      () =>
        explore.listShops(
          { platformOfferId: OFFER_PLATFORM.toHexString() },
          NOW,
        ),
      async () => {
        await seedExploreWorld();
        await seedShopRow(
          withoutField(
            {
              ...SHOP_LIVE,
              _id: shopOid(405),
              shopId: 9105,
              shopName: 'Platform Missing Offer',
            },
            'offerId',
          ),
        );
        await seedShopRow({
          ...SHOP_LIVE,
          _id: shopOid(407),
          shopId: 9107,
          shopName: 'Platform Null Offer',
          offerId: null,
        });
      },
    );
    await replayStep(
      '04-list-shops-exact-shop-id',
      () => explore.listShops({ shopId: 2422275 }, NOW),
      seedExploreWorld,
    );
    await replayStep(
      '13-list-shops-page-two',
      () => explore.listShops({ limit: 20, page: 2 }, NOW),
      seedExploreWorld,
    );
    await replayStep(
      '05-list-deals-default',
      () => explore.listDeals({}, NOW),
      async () => {
        await seedExploreWorld();
        await seedCampaignRow({
          ...CAMPAIGN_TH,
          _id: shopOid(15),
          campaignBannerId: 906,
          campaignName: 'TH Voucher Sooner',
          voucherCode: 'THSOON',
          dateEnd: new Date('2026-11-20T00:00:00.000Z'),
        });
      },
    );
    await replayStep(
      '06-list-deals-vn',
      () => explore.listDeals({ country: 'VN', category: 'fashion' }, NOW),
      seedExploreWorld,
    );
    await replayStep(
      '16-list-deals-platform-offer',
      () =>
        explore.listDeals(
          { platformOfferId: OFFER_PLATFORM.toHexString() },
          NOW,
        ),
      seedExploreWorld,
    );
    await replayStep(
      '07-list-deals-unknown-market',
      () => explore.listDeals({ country: 'SG', page: 2, limit: 5 }, NOW),
      seedExploreWorld,
    );
    await replayStep(
      '08-list-shops-by-ids',
      () =>
        explore.listShopsByIds(
          [2205, 2001, 9911, 9912, 9914, 9915, 9916, 9999],
          'Thailand',
          NOW,
        ),
      async () => {
        await pool.query(
          `DROP INDEX IF EXISTS "${SCHEMA}"."source_1_shopId_1"`,
        );
        await seedExploreWorld();
        await seedShopRow({
          ...SHOP_LIVE,
          _id: shopOid(299),
          shopId: 2205,
          shopName: 'Listed Shop 6 Duplicate',
          cashbackRate: 0.019,
        });
      },
    );
    await replayStep(
      '09-list-shops-by-ids-empty',
      () => explore.listShopsByIds([], undefined, NOW),
      seedExploreWorld,
    );
    await replayStep(
      '10-find-shop-coverage-hit',
      () => explore.findShopCoverage(2422275, NOW),
      async () => {
        await seedExploreWorld();
        for (const extra of [
          {
            ...SHOP_COVERAGE,
            _id: shopOid(399),
            shopName: 'Coverage Shop Low',
            cashbackRate: 0.01,
          },
          {
            ...SHOP_COVERAGE,
            _id: shopOid(398),
            shopName: 'Coverage Shop Open Null',
            cashbackRate: 0.05,
            periodEnd: null,
          },
          withoutField(
            {
              ...SHOP_COVERAGE,
              _id: shopOid(397),
              shopName: 'Coverage Shop Open Missing',
              cashbackRate: 0.04,
            },
            'periodEnd',
          ),
          withoutField(
            {
              ...SHOP_COVERAGE,
              _id: shopOid(394),
              shopName: 'Coverage Shop Missing Active',
              cashbackRate: 0.09,
            },
            'active',
          ),
          withoutField(
            {
              ...SHOP_COVERAGE,
              _id: shopOid(395),
              shopName: 'Coverage Shop Missing Source',
              cashbackRate: 0.09,
            },
            'source',
          ),
          withoutField(
            {
              ...SHOP_COVERAGE,
              _id: shopOid(396),
              shopName: 'Coverage Shop Missing Marketplace',
              cashbackRate: 0.09,
            },
            'marketplace',
          ),
        ]) {
          await seedShopRow(extra);
        }
      },
    );
    await replayStep(
      '19-find-shop-coverage-open-missing',
      () => explore.findShopCoverage(2422276, NOW),
      async () => {
        await seedExploreWorld();
        for (const extra of [
          { ...SHOP_COVERAGE_TWO, _id: shopOid(381) },
          {
            ...SHOP_COVERAGE_TWO,
            _id: shopOid(382),
            shopName: 'Coverage Two Open Null',
            cashbackRate: 0.05,
            periodEnd: null,
          },
          withoutField(
            {
              ...SHOP_COVERAGE_TWO,
              _id: shopOid(383),
              shopName: 'Coverage Two Open Missing',
              cashbackRate: 0.06,
            },
            'periodEnd',
          ),
        ]) {
          await seedShopRow(extra);
        }
      },
    );
    await replayStep(
      '11-find-shop-coverage-miss',
      () => explore.findShopCoverage(1, NOW),
      seedExploreWorld,
    );
    await replayStep(
      '12-member-rate-without-fee-model',
      () => exploreNoFee.memberRateFeePercent(),
      seedExploreWorld,
    );
    await replayStep(
      '17-member-rate-empty-feerates',
      () => explore.memberRateFeePercent(),
      async () => {
        await pool.query(`TRUNCATE "${SCHEMA}".fee_rates`);
      },
    );
    await replayStep(
      '18-member-rate-missing-system',
      () => explore.memberRateFeePercent(),
      async () => {
        await pool.query(`TRUNCATE "${SCHEMA}".fee_rates`);
        await seedFeeRow({ _id: shopOid(701), label: 'legacy' });
      },
    );
    await replayStep(
      '20-sync-shopee-xtra',
      () => sync.syncShopeeXtra(),
      async () => {
        await pool.query(`TRUNCATE "${SCHEMA}".involve_shops RESTART IDENTITY`);
        await pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS "source_1_shopId_1" ON "${SCHEMA}".involve_shops (source, shop_id, shop_id_kind) NULLS NOT DISTINCT`,
        );
        await seedSyncBaseline();
        await seedOfferRow({
          _id: OFFER_VN,
          offer_name: 'Shopee Thailand',
          countries: 'Vietnam',
        });
        await seedOfferRow({
          _id: OFFER_NO_COUNTRIES,
          offer_name: 'Shopee Thailand',
        });
        await seedOfferRow({
          _id: OFFER_PARENT,
          offer_name: 'Shopee Thailand',
          countries: 'Thailand',
        });
      },
    );
    await replayStep(
      '21-sync-shopee-empty-guard',
      () => sync.syncShopeeXtra(),
      async () => {
        await pool.query(`TRUNCATE "${SCHEMA}".involve_shops RESTART IDENTITY`);
        await pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS "source_1_shopId_1" ON "${SCHEMA}".involve_shops (source, shop_id, shop_id_kind) NULLS NOT DISTINCT`,
        );
        await seedSyncBaseline();
        partnerMode = 'empty-shops';
      },
    );
    await replayStep(
      '24-sync-shopee-partner-error',
      () => caught(() => sync.syncShopeeXtra()),
      async () => {
        await pool.query(`TRUNCATE "${SCHEMA}".involve_shops RESTART IDENTITY`);
        await pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS "source_1_shopId_1" ON "${SCHEMA}".involve_shops (source, shop_id, shop_id_kind) NULLS NOT DISTINCT`,
        );
        await seedSyncBaseline();
        partnerMode = 'error';
        await seedOfferRow({
          _id: OFFER_PARENT,
          offer_name: 'Shopee Thailand',
          countries: 'Thailand',
        });
      },
    );
    await replayStep(
      '25-sync-shopee-pages-retry-and-unknown-market',
      () => sync.syncShopeeXtra(),
      async () => {
        await pool.query(`TRUNCATE "${SCHEMA}".involve_shops RESTART IDENTITY`);
        await pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS "source_1_shopId_1" ON "${SCHEMA}".involve_shops (source, shop_id, shop_id_kind) NULLS NOT DISTINCT`,
        );
        await seedSyncBaseline();
        partnerMode = 'paged-retry';
        analyticsFailOnce = true;
        await seedOfferRow({
          _id: OFFER_NO_COUNTRIES,
          offer_name: 'Shopee Thailand',
        });
        await seedOfferRow({
          _id: OFFER_PARENT,
          offer_name: 'Shopee Thailand',
          countries: 'Thailand',
        });
      },
      { INVOLVE_XTRA_MARKETS: 'XX, ,TH' },
    );
    await replayStep(
      '22-sync-campaigns-th-vn',
      () => sync.syncCampaigns(),
      async () => {
        await pool.query(`TRUNCATE "${SCHEMA}".involve_shops RESTART IDENTITY`);
        await pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS "source_1_shopId_1" ON "${SCHEMA}".involve_shops (source, shop_id, shop_id_kind) NULLS NOT DISTINCT`,
        );
        await seedSyncBaseline();
        partnerMode = 'campaigns-mixed';
        await seedOfferRow({
          _id: OFFER_DISPLAY,
          offer_name: 'Shopee TH Canonical',
          offer_name_display: 'Shopee Thailand',
          countries: 'Vietnam',
        });
        await seedOfferRow({
          _id: OFFER_NULL_NAME,
          offer_name: null,
          offer_name_display: null,
        });
      },
      { INVOLVE_XTRA_MARKETS: 'TH,VN' },
    );
    await replayStep(
      '23-sync-campaigns-empty-guard',
      () => sync.syncCampaigns(),
      async () => {
        await pool.query(`TRUNCATE "${SCHEMA}".involve_shops RESTART IDENTITY`);
        await pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS "source_1_shopId_1" ON "${SCHEMA}".involve_shops (source, shop_id, shop_id_kind) NULLS NOT DISTINCT`,
        );
        await seedSyncBaseline();
        partnerMode = 'empty-campaigns';
      },
    );
    await replayStep(
      '30-scheduler-cron-disabled-shops',
      () => scheduler.nightlyShopeeXtra(),
      seedSyncBaseline,
      { CRON_ENABLED: 'false' },
    );
    await replayStep(
      '31-scheduler-cron-disabled-campaigns',
      () => scheduler.dailyCampaigns(),
      seedSyncBaseline,
      { CRON_ENABLED: 'false' },
    );
    await replayStep(
      '32-scheduler-cron-enabled-shops',
      () => scheduler.nightlyShopeeXtra(),
      async () => {
        await pool.query(`TRUNCATE "${SCHEMA}".involve_shops RESTART IDENTITY`);
        await pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS "source_1_shopId_1" ON "${SCHEMA}".involve_shops (source, shop_id, shop_id_kind) NULLS NOT DISTINCT`,
        );
        await seedSyncBaseline();
        await seedOfferRow({
          _id: OFFER_NO_COUNTRIES,
          offer_name: 'Shopee Thailand',
        });
        await seedOfferRow({
          _id: OFFER_PARENT,
          offer_name: 'Shopee Thailand',
          countries: 'Thailand',
        });
      },
      { CRON_ENABLED: null },
    );
    await replayStep(
      '33-scheduler-cron-enabled-campaigns',
      () => scheduler.dailyCampaigns(),
      seedSyncBaseline,
      { CRON_ENABLED: null },
    );
    await replayStep(
      '34-scheduler-cron-nightly-error',
      () => scheduler.nightlyShopeeXtra(),
      async () => {
        await pool.query(`TRUNCATE "${SCHEMA}".involve_shops RESTART IDENTITY`);
        await pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS "source_1_shopId_1" ON "${SCHEMA}".involve_shops (source, shop_id, shop_id_kind) NULLS NOT DISTINCT`,
        );
        await seedSyncBaseline();
        partnerMode = 'error';
      },
      { CRON_ENABLED: null },
    );
    await replayStep(
      '35-scheduler-cron-daily-error',
      () => scheduler.dailyCampaigns(),
      async () => {
        await pool.query(`TRUNCATE "${SCHEMA}".involve_shops RESTART IDENTITY`);
        await pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS "source_1_shopId_1" ON "${SCHEMA}".involve_shops (source, shop_id, shop_id_kind) NULLS NOT DISTINCT`,
        );
        await seedSyncBaseline();
        partnerMode = 'error';
      },
      { CRON_ENABLED: null },
    );
    await replayStep(
      '40-get-explore-shops',
      () => routeAnswer('/explore/shops?limit=5'),
      seedExploreWorld,
    );
    await replayStep(
      '41-get-explore-deals',
      () => routeAnswer('/explore/deals?country=VN&limit=5'),
      seedExploreWorld,
    );
    await replayStep(
      '50-admin-sync-shops',
      () => adminPostAnswer('/admin/involve-xtra/sync-shops', 'superadmin'),
      async () => {
        await pool.query(`TRUNCATE "${SCHEMA}".involve_shops RESTART IDENTITY`);
        await pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS "source_1_shopId_1" ON "${SCHEMA}".involve_shops (source, shop_id, shop_id_kind) NULLS NOT DISTINCT`,
        );
        await seedSyncBaseline();
        await seedOfferRow({
          _id: OFFER_NO_COUNTRIES,
          offer_name: 'Shopee Thailand',
        });
        await seedOfferRow({
          _id: OFFER_PARENT,
          offer_name: 'Shopee Thailand',
          countries: 'Thailand',
        });
      },
    );
    await replayStep(
      '51-admin-sync-campaigns',
      () => adminPostAnswer('/admin/involve-xtra/sync-campaigns', 'superadmin'),
      seedSyncBaseline,
    );
    await replayStep(
      '52-admin-sync-shops-forbidden',
      () => adminPostAnswer('/admin/involve-xtra/sync-shops', 'admin'),
      seedSyncBaseline,
    );
  });
});
