import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import {
  HOME_FEED_COUPON_QUERY_LIMIT,
  HOME_FEED_DEAL_QUERY_LIMIT,
  HOME_FEED_OFFER_QUERY_LIMIT,
  type HomeFeedPlainRow,
  type HomeFeedPort,
} from './home-feed.port';

/**
 * The contract every `HomeFeedPort` adapter keeps (#6463 Part 4). The
 * MongoDB adapter runs it now; a later store runs the same suite.
 *
 * Each read names its filter by a row that must be absent, and names its
 * cap by one row past the limit. The order is the order the query sorts.
 * A store failure is a thrown error, never an empty list.
 */

export interface HomeFeedContractHarness {
  port(): HomeFeedPort;
  reset(): Promise<void>;
  insertOffers(docs: Record<string, unknown>[]): Promise<void>;
  insertBrands(docs: Record<string, unknown>[]): Promise<void>;
  insertCoupons(docs: Record<string, unknown>[]): Promise<void>;
  insertDeals(docs: Record<string, unknown>[]): Promise<void>;
  /** 24-hex id, zero-padded, so numeric order and byte order agree. */
  idAt(n: number): string;
  brokenPort(): HomeFeedPort;
}

const OFFER_KEYS = [
  '_id',
  'brand_id',
  'offer_id',
  'merchant_id',
  'offer_name',
  'offer_name_display',
  'source',
  'status',
  'disabled',
  'partner_availability',
  'cashback_allowed',
  'is_global',
  'countries_iso',
  'commission_store',
  'product_type',
  'logo',
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
  'logo_asset',
  'banner',
  'banner_mobile',
  'banner_asset',
] as const;

const BRAND_KEYS = [
  '_id',
  'brand_name',
  'logo',
  'logo_asset',
  'logo_circle',
  'logo_circle_asset',
  'banner',
  'banner_asset',
] as const;

const COUPON_KEYS = [
  '_id',
  'name',
  'offer_id',
  'code',
  'code_enabled',
  'start_date',
  'end_date',
  'start_time',
  'end_time',
  'min_spend',
  'min_spend_currency',
  'discount',
  'discount_type',
  'discount_currency',
  'quantity',
  'quantity_used',
  'unlimited_amount_enabled',
  'disabled',
] as const;

const DEAL_KEYS = [
  '_id',
  'source',
  'country',
  'active',
  'offerId',
  'campaignName',
  'voucherCode',
  'bannerImageUrl',
  'dateStart',
  'dateEnd',
] as const;

/** 12:00 Bangkok on 2026-09-27. The coupon day key is `2026-09-27`. */
const NOW = new Date('2026-09-27T05:00:00.000Z');
const HORIZON = new Date('2026-09-27T05:05:00.000Z');

export function describeHomeFeedPortContract(
  name: string,
  harness: () => HomeFeedContractHarness,
): void {
  describe(`HomeFeedPort contract: ${name}`, () => {
    let h: HomeFeedContractHarness;
    beforeEach(async () => {
      nextOfferSeq = 1000;
      nextBannerSeq = 1;
      h = harness();
      await h.reset();
    });

    it('reads parent offers in _id order, with the live filter and the market, and no tracking fields', async () => {
      const kept = h.idAt(10);
      const globalId = h.idAt(11);
      const international = h.idAt(12);
      const wildcard = h.idAt(13);
      await h.insertOffers([
        offer(kept, {
          offer_id: 101,
          countries_iso: ['TH'],
          logo: 'https://cdn.example/a.png',
        }),
        offer(globalId, { is_global: true, countries_iso: ['VN'] }),
        offer(international, { countries_iso: ['INTERNATIONAL'] }),
        offer(wildcard, { countries_iso: ['GLOBAL'] }),
        offer(h.idAt(1), { disabled: true }),
        offer(h.idAt(2), { status: 'pending_review' }),
        offer(h.idAt(3), { status: 'rejected' }),
        offer(h.idAt(4), { partner_availability: 'unavailable' }),
        offer(h.idAt(5), { cashback_allowed: false }),
        offer(h.idAt(6), { source: 'manual' }),
        offer(h.idAt(7), { offer_id: 0 }),
        offer(h.idAt(8), { merchant_id: 0 }),
        offer(h.idAt(9), { countries_iso: ['VN'], is_global: false }),
      ]);

      const rows = await h.port().findParentOffers('TH');
      assertPlainPortRows(rows, OFFER_KEYS);
      expect(rows.map((row) => row._id)).toEqual([
        kept,
        globalId,
        international,
        wildcard,
      ]);
      expect(rows[0]).toMatchObject({
        _id: kept,
        offer_id: 101,
        merchant_id: 201,
        cashback_allowed: true,
        commission_store: 5,
        logo: 'https://cdn.example/a.png',
        countries_iso: ['TH'],
      });
      expect(rows[0]).not.toHaveProperty('tracking_link');
      expect(rows[0]).not.toHaveProperty('commissions');
      expect(rows[0]).not.toHaveProperty('competitor_rates');
    });

    it('caps parent offers at the promised limit, earliest _id first', async () => {
      const count = HOME_FEED_OFFER_QUERY_LIMIT + 1;
      const matching = Array.from({ length: count }, (_, index) =>
        offer(h.idAt(index + 1), {
          offer_name: `Shop ${String(count - index).padStart(4, '0')}`,
        }),
      );
      await h.insertOffers([
        offer(h.idAt(0), { disabled: true, offer_name: 'Shop 0000' }),
        ...matching,
      ]);

      const rows = await h.port().findParentOffers('TH');
      expect(HOME_FEED_OFFER_QUERY_LIMIT).toBe(5000);
      expect(rows).toHaveLength(5000);
      expect(rows.map((row) => row._id)).toEqual(
        Array.from({ length: HOME_FEED_OFFER_QUERY_LIMIT }, (_, index) =>
          h.idAt(index + 1),
        ),
      );
    });

    it('reads every requested brand and leaves out a disabled brand and any other id', async () => {
      const wanted = [1, 2, 3, 4, 5].map((n) => h.idAt(n));
      await h.insertBrands([
        ...wanted.map((id, index) =>
          brand(id, {
            brand_name: `Brand ${index}`,
            logo: `https://cdn.example/${index}.png`,
          }),
        ),
        brand(h.idAt(6), { disabled: true, brand_name: 'Hidden' }),
        brand(h.idAt(7), { brand_name: 'Outsider' }),
      ]);

      const rows = await h.port().findBrandsByIds(wanted);
      assertPlainPortRows(rows, BRAND_KEYS);
      expect(rows.map((row) => String(row._id)).sort()).toEqual(
        [...wanted].sort(),
      );
      const first = rows.find((row) => row._id === wanted[0]);
      expect(first).toMatchObject({
        brand_name: 'Brand 0',
        logo: 'https://cdn.example/0.png',
      });
      expect(first).not.toHaveProperty('disabled');
      expect(first).not.toHaveProperty('website');
    });

    it('reads no brand when no id was asked for', async () => {
      await h.insertBrands([brand(h.idAt(1), { brand_name: 'Alone' })]);
      await expect(h.port().findBrandsByIds([])).resolves.toEqual([]);
    });

    it('reads live coupons for the named parents only, soonest end day first', async () => {
      const parent = h.idAt(20);
      const other = h.idAt(21);
      const live = h.idAt(30);
      await h.insertCoupons([
        coupon(live, parent, { end_date: '2026-10-02', name: 'Live' }),
        coupon(h.idAt(31), parent, {
          end_date: '2026-09-26',
          name: 'Ended yesterday',
        }),
        coupon(h.idAt(32), parent, {
          end_date: '2026-10-01',
          archived_at: new Date('2026-09-01T00:00:00.000Z'),
          name: 'Archived',
        }),
        coupon(h.idAt(33), parent, {
          end_date: '2026-10-01',
          disabled: true,
          name: 'Disabled',
        }),
        coupon(h.idAt(34), other, {
          end_date: '2026-10-01',
          name: 'Other parent',
        }),
        coupon(h.idAt(35), parent, {
          end_date: '2026-09-27',
          name: 'Ends today',
        }),
      ]);

      const rows = await h.port().findCouponsForParents([parent], NOW);
      assertPlainPortRows(rows, COUPON_KEYS);
      expect(rows.map((row) => row._id)).toEqual([h.idAt(35), live]);
      expect(rows[1]).toMatchObject({
        name: 'Live',
        offer_id: parent,
        end_date: '2026-10-02',
        code: 'SAVE',
      });
      expect(rows[1]).not.toHaveProperty('link');
    });

    it('caps coupons at the promised limit, soonest end day then _id', async () => {
      const parent = h.idAt(40);
      const count = HOME_FEED_COUPON_QUERY_LIMIT + 1;
      // `_id` runs the other way from `end_date`, so a sort on `_id` alone
      // cannot satisfy the order.
      const matching = Array.from({ length: count }, (_, index) =>
        coupon(h.idAt(1000 - index), parent, {
          end_date: dayAfter(index),
          name: `Coupon ${index}`,
        }),
      );
      await h.insertCoupons([
        coupon(h.idAt(1), parent, {
          end_date: '2026-09-01',
          archived_at: new Date('2026-08-01T00:00:00.000Z'),
          name: 'Archived first',
        }),
        ...matching,
      ]);

      const rows = await h.port().findCouponsForParents([parent], NOW);
      expect(HOME_FEED_COUPON_QUERY_LIMIT).toBe(200);
      expect(rows).toHaveLength(200);
      expect(rows.map((row) => row._id)).toEqual(
        Array.from({ length: 200 }, (_, index) => h.idAt(1000 - index)),
      );
    });

    it('reads no coupon when no parent was asked for', async () => {
      await h.insertCoupons([
        coupon(h.idAt(1), h.idAt(2), {
          end_date: '2026-10-01',
          name: 'Orphan',
        }),
      ]);
      await expect(h.port().findCouponsForParents([], NOW)).resolves.toEqual(
        [],
      );
    });

    it('reads open deals for the named parents and country only', async () => {
      const parent = h.idAt(50);
      const other = h.idAt(51);
      const open = h.idAt(60);
      const openEnded = h.idAt(61);
      await h.insertDeals([
        deal(open, parent, {
          dateEnd: new Date('2026-10-01T00:00:00.000Z'),
          campaignName: 'Open',
        }),
        deal(openEnded, parent, {
          dateEnd: null,
          dateStart: null,
          campaignName: 'Open ended',
        }),
        deal(h.idAt(62), parent, {
          country: 'Vietnam',
          dateEnd: new Date('2026-10-01T00:00:00.000Z'),
          campaignName: 'Vietnam',
        }),
        deal(h.idAt(63), parent, {
          source: 'other',
          dateEnd: new Date('2026-10-01T00:00:00.000Z'),
          campaignName: 'Other source',
        }),
        deal(h.idAt(64), parent, {
          active: false,
          dateEnd: new Date('2026-10-01T00:00:00.000Z'),
          campaignName: 'Inactive',
        }),
        deal(h.idAt(65), other, {
          dateEnd: new Date('2026-10-01T00:00:00.000Z'),
          campaignName: 'Other parent',
        }),
        deal(h.idAt(66), parent, {
          dateEnd: new Date('2026-09-27T05:04:00.000Z'),
          campaignName: 'Ends inside the snapshot',
        }),
        deal(h.idAt(67), parent, {
          dateStart: new Date('2026-09-27T06:00:00.000Z'),
          dateEnd: new Date('2026-10-01T00:00:00.000Z'),
          campaignName: 'Not started',
        }),
      ]);

      const rows = await h
        .port()
        .findDealsForParents([parent], 'Thailand', NOW, HORIZON);
      assertPlainPortRows(rows, DEAL_KEYS);
      // A null `dateEnd` sorts first.
      expect(rows.map((row) => row._id)).toEqual([openEnded, open]);
      expect(rows[1]).toMatchObject({
        campaignName: 'Open',
        offerId: parent,
        country: 'Thailand',
        active: true,
        voucherCode: 'SECRET',
      });
      expect(rows[1]?.dateEnd).toEqual(new Date('2026-10-01T00:00:00.000Z'));
      expect(rows[1]).not.toHaveProperty('trackingLink');
    });

    it('caps deals at the promised limit, soonest dateEnd then _id', async () => {
      const parent = h.idAt(70);
      const count = HOME_FEED_DEAL_QUERY_LIMIT + 1;
      const matching = Array.from({ length: count }, (_, index) =>
        deal(h.idAt(1000 - index), parent, {
          dateEnd: new Date(HORIZON.getTime() + index * 60_000),
          campaignName: `Deal ${index}`,
        }),
      );
      await h.insertDeals([
        deal(h.idAt(1), parent, {
          dateEnd: new Date('2026-09-01T00:00:00.000Z'),
          campaignName: 'Already over',
        }),
        ...matching,
      ]);

      const rows = await h
        .port()
        .findDealsForParents([parent], 'Thailand', NOW, HORIZON);
      expect(HOME_FEED_DEAL_QUERY_LIMIT).toBe(200);
      expect(rows).toHaveLength(200);
      expect(rows.map((row) => row._id)).toEqual(
        Array.from({ length: 200 }, (_, index) => h.idAt(1000 - index)),
      );
    });

    it('reads no deal when no parent was asked for', async () => {
      await h.insertDeals([
        deal(h.idAt(1), h.idAt(2), {
          dateEnd: new Date('2026-10-01T00:00:00.000Z'),
          campaignName: 'Orphan',
        }),
      ]);
      await expect(
        h.port().findDealsForParents([], 'Thailand', NOW, HORIZON),
      ).resolves.toEqual([]);
    });

    it('throws when the offer store cannot be read', async () => {
      await expect(h.brokenPort().findParentOffers('TH')).rejects.toThrow();
    });

    it('throws when the brand store cannot be read', async () => {
      await expect(
        h.brokenPort().findBrandsByIds([h.idAt(1)]),
      ).rejects.toThrow();
    });

    it('throws when the coupon store cannot be read', async () => {
      await expect(
        h.brokenPort().findCouponsForParents([h.idAt(1)], NOW),
      ).rejects.toThrow();
    });

    it('throws when the deal store cannot be read', async () => {
      await expect(
        h
          .brokenPort()
          .findDealsForParents([h.idAt(1)], 'Thailand', NOW, HORIZON),
      ).rejects.toThrow();
    });
  });
}

let nextOfferSeq = 1000;
let nextBannerSeq = 1;

function offer(
  id: string,
  extra: Record<string, unknown>,
): Record<string, unknown> {
  return {
    _id: id,
    offer_id: nextOfferSeq++,
    merchant_id: 201,
    offer_name: 'Alpha',
    source: 'involve',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    countries_iso: ['TH'],
    commission_store: 5,
    tracking_link: 'https://track.example/secret',
    commissions: [{ rate: '9%' }],
    competitor_rates: [{ platform: 'shopback' }],
    ...extra,
  };
}

function brand(
  id: string,
  extra: Record<string, unknown>,
): Record<string, unknown> {
  return {
    _id: id,
    brand_name: 'Alpha',
    logo: 'https://cdn.example/logo.png',
    disabled: false,
    website: 'https://brand.example',
    ...extra,
  };
}

function coupon(
  id: string,
  parentId: string,
  extra: Record<string, unknown>,
): Record<string, unknown> {
  return {
    _id: id,
    name: 'Coupon',
    offer_id: parentId,
    code: 'SAVE',
    code_enabled: true,
    start_date: '2026-09-01',
    end_date: '2026-10-01',
    disabled: false,
    link: 'https://secret.example/coupon',
    ...extra,
  };
}

function deal(
  id: string,
  parentId: string,
  extra: Record<string, unknown>,
): Record<string, unknown> {
  return {
    _id: id,
    source: 'involve_campaigns',
    campaignBannerId: nextBannerSeq++,
    country: 'Thailand',
    active: true,
    offerId: parentId,
    campaignName: 'Deal',
    voucherCode: 'SECRET',
    dateStart: new Date('2026-09-01T00:00:00.000Z'),
    dateEnd: new Date('2026-10-01T00:00:00.000Z'),
    trackingLink: 'https://track.example/deal',
    ...extra,
  };
}

/** `2026-10-01` plus `index` days, as a Bangkok day key. */
function dayAfter(index: number): string {
  const date = new Date(Date.UTC(2026, 9, 1 + index));
  return date.toISOString().slice(0, 10);
}

function assertPlainPortRows(
  rows: HomeFeedPlainRow[],
  allowed: readonly string[],
): void {
  expect(Array.isArray(rows)).toBe(true);
  for (const row of rows) {
    expectPlainRow(row);
    expect(bsonPaths(row)).toEqual([]);
    for (const key of Object.keys(row)) {
      expect(allowed).toContain(key);
    }
    expect(typeof row._id).toBe('string');
  }
}

function bsonPaths(value: unknown, path = '$'): string[] {
  if (value === null || typeof value !== 'object') return [];
  if (value instanceof Date) return [];
  if ('_bsontype' in value) return [path];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => bsonPaths(item, `${path}[${index}]`));
  }
  return Object.entries(value).flatMap(([key, item]) =>
    bsonPaths(item, `${path}.${key}`),
  );
}
