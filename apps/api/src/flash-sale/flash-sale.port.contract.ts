import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { FlashSaleCampaignInsert, FlashSalePort } from './flash-sale.port';

/**
 * The contract every `FlashSalePort` keeps (#6396 Part 6). The MongoDB
 * adapter runs it now; the in-memory stand-in runs the same suite.
 *
 * Each read names a row that matches and a decoy that differs in that one
 * predicate. A list asks for one fewer row than it seeded, and a row whose
 * sort key would have won is kept out by its predicate. A write names the
 * row it changes and a second row its filter could confuse, and that second
 * row stays as it was.
 */

export interface FlashSaleContractHarness {
  port(): FlashSalePort;
  transactions(): TransactionPort;
  reset(): Promise<void>;
  seedCampaign(doc: Record<string, unknown>): Promise<void>;
  seedCoupon(doc: Record<string, unknown>): Promise<void>;
  seedOffer(doc: Record<string, unknown>): Promise<void>;
  seedBrand(doc: Record<string, unknown>): Promise<void>;
  /** Campaigns as stored, `_id` as hex, item `ref_id` as hex. */
  campaigns(): Promise<Array<Record<string, unknown>>>;
  /** Lock rows, `_id` the market string. */
  locks(): Promise<Array<Record<string, unknown>>>;
  /** A port whose every read and write fails, and not as a duplicate key. */
  broken(): FlashSalePort;
}

const NOW = new Date('2026-11-15T05:00:00.000Z');
const HOUR = 3_600_000;
const LEAD = 12 * HOUR;

const TH_EARLY = '64f000000000000000000001';
const TH_MID = '64f000000000000000000002';
const TH_LATE = '64f000000000000000000003';
const VN_LATER = '64f000000000000000000004';
const PH = '64f000000000000000000005';
const REF = '64b0000000000000000000aa';

const COUPON_LIVE = '64c000000000000000000001';
const COUPON_ARCHIVED = '64c000000000000000000002';
const COUPON_OTHER = '64c000000000000000000003';

const OFFER_COUNTRY = '64b000000000000000000001';
const OFFER_GLOBAL = '64b000000000000000000002';
const OFFER_OTHER_COUNTRY = '64b000000000000000000003';
const OFFER_DISABLED = '64b000000000000000000004';
const OFFER_REJECTED = '64b000000000000000000005';
const OFFER_UNAVAILABLE = '64b000000000000000000006';
const OFFER_NO_CASHBACK = '64b000000000000000000007';
const OFFER_MANUAL = '64b000000000000000000008';
const OFFER_BAD_OFFER_ID = '64b000000000000000000009';
const OFFER_BAD_MERCHANT = '64b00000000000000000000a';
const OFFER_PENDING = '64b00000000000000000000b';
const OFFER_UNASKED = '64b00000000000000000000c';

const BRAND_ON = '64d000000000000000000001';
const BRAND_OFF = '64d000000000000000000002';
const BRAND_UNASKED = '64d000000000000000000003';

const CAMPAIGN_KEYS = [
  '_id',
  'market',
  'title',
  'subtitle',
  'starts_at',
  'ends_at',
  'enabled',
  'items',
  'created_by',
  'updated_by',
] as const;

const idsOf = (rows: Array<{ _id?: unknown }>) => rows.map((row) => row._id);

function campaign(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: id,
    market: 'TH',
    title: id,
    subtitle: null,
    starts_at: new Date(NOW.getTime() - HOUR),
    ends_at: new Date(NOW.getTime() + 2 * HOUR),
    enabled: true,
    items: [{ kind: 'offer', ref_id: REF, position: 0 }],
    created_by: 'admin-0',
    updated_by: 'admin-0',
    ...overrides,
  };
}

function offer(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: id,
    source: 'involve',
    offer_id: Number.parseInt(id.slice(-4), 16),
    merchant_id: 22,
    disabled: false,
    status: 'approved',
    partner_availability: 'available',
    cashback_allowed: true,
    is_global: false,
    countries_iso: ['TH'],
    offer_name: `Offer ${id.slice(-4)}`,
    ...overrides,
  };
}

const insertDoc = (
  overrides: Partial<FlashSaleCampaignInsert> = {},
): FlashSaleCampaignInsert => ({
  market: 'TH',
  title: 'Inserted',
  subtitle: null,
  starts_at: new Date(NOW.getTime() + HOUR),
  ends_at: new Date(NOW.getTime() + 4 * HOUR),
  enabled: true,
  items: [{ kind: 'offer', ref_id: REF, position: 0 }],
  created_by: 'admin-1',
  updated_by: 'admin-1',
  ...overrides,
});

async function inTx<T>(
  h: FlashSaleContractHarness,
  work: (tx: TransactionToken, port: FlashSalePort) => Promise<T>,
): Promise<T> {
  const port = h.port();
  return h.transactions().run((tx) => work(tx, port));
}

export function describeFlashSalePortContract(
  name: string,
  harness: () => FlashSaleContractHarness,
): void {
  describe(`FlashSalePort contract: ${name}`, () => {
    let h: FlashSaleContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('lists one market, drops the other markets, and stops at the limit with the latest start first', async () => {
      // Seed an earlier-start row with a higher id and later end BEFORE the
      // latest-start winner (lower id, earlier end), so neither `_id` nor
      // `ends_at` can pass as `starts_at`.
      await h.seedCampaign(
        campaign(TH_LATE, {
          starts_at: new Date(NOW.getTime() - 2 * HOUR),
          ends_at: new Date(NOW.getTime() + 4 * HOUR),
        }),
      );
      await h.seedCampaign(
        campaign(TH_MID, {
          starts_at: new Date(NOW.getTime() - 3 * HOUR),
          ends_at: new Date(NOW.getTime() + 3 * HOUR),
        }),
      );
      await h.seedCampaign(
        campaign(TH_EARLY, {
          starts_at: new Date(NOW.getTime() - HOUR),
          ends_at: new Date(NOW.getTime() + HOUR),
        }),
      );
      // A later start that the market predicate keeps out of a TH list.
      await h.seedCampaign(
        campaign(VN_LATER, {
          market: 'VN',
          starts_at: new Date(NOW.getTime() + HOUR),
        }),
      );
      const listed = await h.port().listCampaigns({ market: 'TH' }, 2);
      expect(idsOf(listed)).toEqual([TH_EARLY, TH_LATE]);
      for (const row of listed) {
        expectExactPortRow(row, CAMPAIGN_KEYS);
        expect(row.market).toBe('TH');
      }
    });

    it('listCampaigns breaks a same-start tie on _id descending', async () => {
      const lowerId = '64f000000000000000000010';
      const higherId = '64f000000000000000000099';
      const start = new Date(NOW.getTime() - HOUR);
      await h.seedCampaign(campaign(lowerId, { starts_at: start }));
      await h.seedCampaign(campaign(higherId, { starts_at: start }));
      const listed = await h.port().listCampaigns({ market: 'TH' }, 10);
      expect(idsOf(listed)).toEqual([higherId, lowerId]);
      for (const row of listed) {
        expectExactPortRow(row, CAMPAIGN_KEYS);
      }
    });

    it('a market $in keeps each listed market and drops the one outside it', async () => {
      await h.seedCampaign(campaign(TH_EARLY, { market: 'TH' }));
      await h.seedCampaign(campaign(VN_LATER, { market: 'VN' }));
      await h.seedCampaign(campaign(PH, { market: 'PH' }));
      const listed = await h
        .port()
        .listCampaigns({ market: { $in: ['TH', 'VN'] } }, 10);
      expect(idsOf(listed).sort()).toEqual([TH_EARLY, VN_LATER].sort());
      for (const row of listed) {
        expectExactPortRow(row, CAMPAIGN_KEYS);
      }
    });

    it('the public current campaign keeps one decoy per predicate and the earliest start', async () => {
      // Each decoy starts earlier than the live winner, so dropping its
      // predicate would hand it the earliest-start win.
      await h.seedCampaign(
        campaign(VN_LATER, {
          market: 'VN',
          starts_at: new Date(NOW.getTime() - 5 * HOUR),
        }),
      );
      await h.seedCampaign(
        campaign(PH, {
          enabled: false,
          starts_at: new Date(NOW.getTime() - 4 * HOUR),
        }),
      );
      // Exact ends_at === NOW bound: must NOT match ($gt, not $gte).
      await h.seedCampaign(
        campaign('64f000000000000000000006', {
          starts_at: new Date(NOW.getTime() - 3 * HOUR),
          ends_at: NOW,
        }),
      );
      // An in-window row with a lower id, later start, and earlier end, stored
      // BEFORE the winner so `_id` sort, `ends_at` sort, or natural order fails.
      await h.seedCampaign(
        campaign(TH_EARLY, {
          starts_at: new Date(NOW.getTime() - HOUR),
          ends_at: new Date(NOW.getTime() + HOUR),
        }),
      );
      await h.seedCampaign(
        campaign(TH_LATE, {
          starts_at: new Date(NOW.getTime() - 2 * HOUR),
          ends_at: new Date(NOW.getTime() + 3 * HOUR),
        }),
      );
      const found = await h.port().findCurrentCampaign('TH', NOW);
      expectExactPortRow(found, CAMPAIGN_KEYS);
      expect(found?._id).toBe(TH_LATE);
      expect(found?.starts_at).toEqual(new Date(NOW.getTime() - 2 * HOUR));
    });

    it('a campaign opening at the 12 hour lead is current, and one opening after it is not', async () => {
      await h.seedCampaign(
        campaign('64f000000000000000000007', {
          starts_at: new Date(NOW.getTime() + LEAD + HOUR),
          ends_at: new Date(NOW.getTime() + LEAD + 4 * HOUR),
        }),
      );
      await expect(h.port().findCurrentCampaign('TH', NOW)).resolves.toBeNull();
      await h.seedCampaign(
        campaign('64f000000000000000000008', {
          starts_at: new Date(NOW.getTime() + LEAD),
          ends_at: new Date(NOW.getTime() + LEAD + 4 * HOUR),
        }),
      );
      const onBound = await h.port().findCurrentCampaign('TH', NOW);
      expectExactPortRow(onBound, CAMPAIGN_KEYS);
      expect(onBound?._id).toBe('64f000000000000000000008');
    });

    it('two campaigns with the same start break the tie on _id ascending', async () => {
      const laterId = '64f000000000000000000099';
      const earlierId = '64f000000000000000000010';
      const start = new Date(NOW.getTime() - HOUR);
      await h.seedCampaign(campaign(laterId, { starts_at: start }));
      await h.seedCampaign(campaign(earlierId, { starts_at: start }));
      const found = await h.port().findCurrentCampaign('TH', NOW);
      expectExactPortRow(found, CAMPAIGN_KEYS);
      expect(found?._id).toBe(earlierId);
    });

    it('admin coupons keep a live row and drop an archived one and an unasked one', async () => {
      await h.seedCoupon({ _id: COUPON_LIVE, offer_id: REF });
      await h.seedCoupon({
        _id: COUPON_ARCHIVED,
        offer_id: REF,
        archived_at: NOW,
      });
      await h.seedCoupon({ _id: COUPON_OTHER, offer_id: REF });
      const rows = await h
        .port()
        .findAdminCoupons([COUPON_LIVE, COUPON_ARCHIVED]);
      expect(idsOf(rows)).toEqual([COUPON_LIVE]);
      expectExactPortRow(rows[0], ['_id', 'offer_id']);
      expect(rows[0]?.offer_id).toBe(REF);
    });

    it('admin offers keep a country row and a global row, and drop the other country and an unasked one', async () => {
      await h.seedOffer(offer(OFFER_COUNTRY));
      await h.seedOffer(
        offer(OFFER_GLOBAL, { is_global: true, countries_iso: ['VN'] }),
      );
      await h.seedOffer(
        offer(OFFER_OTHER_COUNTRY, {
          is_global: false,
          countries_iso: ['VN'],
        }),
      );
      // Disabled still sells for the admin check: liveness is not this filter.
      await h.seedOffer(offer(OFFER_DISABLED, { disabled: true }));
      await h.seedOffer(offer(OFFER_UNASKED));
      const rows = await h
        .port()
        .findAdminOffers(
          [OFFER_COUNTRY, OFFER_GLOBAL, OFFER_OTHER_COUNTRY, OFFER_DISABLED],
          'TH',
        );
      expect(idsOf(rows).sort()).toEqual(
        [OFFER_COUNTRY, OFFER_GLOBAL, OFFER_DISABLED].sort(),
      );
      for (const row of rows) {
        expectExactPortRow(row, ['_id', 'source', 'offer_id', 'merchant_id']);
      }
    });

    it('public offers keep a country row and a global row, and drop each failing gate on its own and an unasked one', async () => {
      await h.seedOffer(offer(OFFER_COUNTRY));
      await h.seedOffer(
        offer(OFFER_GLOBAL, { is_global: true, countries_iso: ['VN'] }),
      );
      await h.seedOffer(
        offer(OFFER_OTHER_COUNTRY, { is_global: false, countries_iso: ['VN'] }),
      );
      await h.seedOffer(offer(OFFER_DISABLED, { disabled: true }));
      await h.seedOffer(offer(OFFER_REJECTED, { status: 'rejected' }));
      await h.seedOffer(offer(OFFER_PENDING, { status: 'pending_review' }));
      await h.seedOffer(
        offer(OFFER_UNAVAILABLE, { partner_availability: 'unavailable' }),
      );
      await h.seedOffer(offer(OFFER_NO_CASHBACK, { cashback_allowed: false }));
      await h.seedOffer(offer(OFFER_MANUAL, { source: 'manual' }));
      await h.seedOffer(offer(OFFER_BAD_OFFER_ID, { offer_id: '11' }));
      await h.seedOffer(offer(OFFER_BAD_MERCHANT, { merchant_id: 0 }));
      await h.seedOffer(offer(OFFER_UNASKED));
      const rows = await h
        .port()
        .findPublicOffers(
          [
            OFFER_COUNTRY,
            OFFER_GLOBAL,
            OFFER_OTHER_COUNTRY,
            OFFER_DISABLED,
            OFFER_REJECTED,
            OFFER_PENDING,
            OFFER_UNAVAILABLE,
            OFFER_NO_CASHBACK,
            OFFER_MANUAL,
            OFFER_BAD_OFFER_ID,
            OFFER_BAD_MERCHANT,
          ],
          'TH',
        );
      expect(idsOf(rows).sort()).toEqual([OFFER_COUNTRY, OFFER_GLOBAL].sort());
      for (const row of rows) {
        expectExactPortRow(row, [
          '_id',
          'source',
          'offer_id',
          'merchant_id',
          'offer_name',
        ]);
      }
    });

    it('public coupons drop an archived row and an unasked one without leaking code', async () => {
      await h.seedCoupon({ _id: COUPON_LIVE, offer_id: REF, code: 'LIVE' });
      await h.seedCoupon({
        _id: COUPON_ARCHIVED,
        offer_id: REF,
        code: 'OLD',
        archived_at: NOW,
      });
      await h.seedCoupon({ _id: COUPON_OTHER, offer_id: REF, code: 'OTHER' });
      const rows = await h
        .port()
        .findPublicCoupons([COUPON_LIVE, COUPON_ARCHIVED]);
      expect(idsOf(rows)).toEqual([COUPON_LIVE]);
      expectExactPortRow(rows[0], ['_id', 'offer_id']);
      expect(rows[0]).not.toHaveProperty('code');
    });

    it('linked brands drop a disabled brand and an unasked one', async () => {
      await h.seedBrand({
        _id: BRAND_ON,
        brand_name: 'Shown',
        disabled: false,
      });
      await h.seedBrand({
        _id: BRAND_OFF,
        brand_name: 'Hidden',
        disabled: true,
      });
      await h.seedBrand({
        _id: BRAND_UNASKED,
        brand_name: 'Unasked',
        disabled: false,
      });
      const rows = await h.port().findLinkedBrands([BRAND_ON, BRAND_OFF]);
      expect(idsOf(rows)).toEqual([BRAND_ON]);
      expectExactPortRow(rows[0], ['_id', 'brand_name']);
      expect(rows[0]?.brand_name).toBe('Shown');
    });

    it('inserts one campaign, returns hex ids, and leaves the other market untouched', async () => {
      await h.seedCampaign(campaign(VN_LATER, { market: 'VN', title: 'Stay' }));
      const saved = await inTx(h, (tx, port) =>
        port.insertCampaign(insertDoc(), tx),
      );
      expectExactPortRow(saved, [
        ...CAMPAIGN_KEYS,
        'createdAt',
        'updatedAt',
        '__v',
      ]);
      expect(saved._id).toMatch(/^[0-9a-f]{24}$/);
      const item = (saved.items as Array<{ ref_id: unknown }>)[0];
      expect(item?.ref_id).toBe(REF);
      expect(saved.starts_at).toEqual(insertDoc().starts_at);
      const stored = await h.campaigns();
      expect(stored).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ _id: VN_LATER, title: 'Stay' }),
          expect.objectContaining({ _id: saved._id, title: 'Inserted' }),
        ]),
      );
    });

    it('replaces the id and market it was given and leaves the other row', async () => {
      await h.seedCampaign(campaign(TH_EARLY, { title: 'Before' }));
      await h.seedCampaign(
        campaign(VN_LATER, { market: 'VN', title: 'Other' }),
      );
      const saved = await inTx(h, (tx, port) =>
        port.replaceCampaign(
          TH_EARLY,
          'TH',
          { title: 'After', updated_by: 'admin-2' },
          tx,
        ),
      );
      expectExactPortRow(saved, [...CAMPAIGN_KEYS, 'updatedAt']);
      expect(saved?.title).toBe('After');
      const stored = await h.campaigns();
      expect(stored.find((row) => row._id === VN_LATER)?.title).toBe('Other');
      expect(stored.find((row) => row._id === TH_EARLY)?.title).toBe('After');
      const missed = await inTx(h, (tx, port) =>
        port.replaceCampaign(TH_EARLY, 'VN', { title: 'Nope' }, tx),
      );
      expect(missed).toBeNull();
      expect(
        (await h.campaigns()).find((row) => row._id === TH_EARLY)?.title,
      ).toBe('After');
    });

    it('deletes the id and market it was given and leaves the other row', async () => {
      await h.seedCampaign(campaign(TH_EARLY));
      await h.seedCampaign(campaign(VN_LATER, { market: 'VN' }));
      const wrongMarket = await inTx(h, (tx, port) =>
        port.deleteCampaign(TH_EARLY, 'VN', tx),
      );
      expect(wrongMarket).toBe(0);
      expect(await h.campaigns()).toHaveLength(2);
      const deleted = await inTx(h, (tx, port) =>
        port.deleteCampaign(TH_EARLY, 'TH', tx),
      );
      expect(deleted).toBe(1);
      expect(idsOf(await h.campaigns())).toEqual([VN_LATER]);
    });

    it('overlap keeps an enabled overlapping window and drops each other predicate', async () => {
      const windowStart = new Date(NOW.getTime() + HOUR);
      const windowEnd = new Date(NOW.getTime() + 4 * HOUR);
      // Store every decoy BEFORE the target so any dropped predicate wins.
      await h.seedCampaign(
        campaign(VN_LATER, {
          market: 'VN',
          starts_at: windowStart,
          ends_at: windowEnd,
        }),
      );
      await h.seedCampaign(
        campaign(PH, {
          enabled: false,
          starts_at: windowStart,
          ends_at: windowEnd,
        }),
      );
      // Ends exactly at windowStart: must NOT overlap ($gt, not $gte).
      await h.seedCampaign(
        campaign('64f000000000000000000006', {
          starts_at: NOW,
          ends_at: windowStart,
        }),
      );
      // Starts exactly at windowEnd: must NOT overlap ($lt, not $lte).
      await h.seedCampaign(
        campaign(TH_LATE, {
          starts_at: windowEnd,
          ends_at: new Date(NOW.getTime() + 8 * HOUR),
        }),
      );
      await h.seedCampaign(
        campaign(TH_EARLY, {
          title: 'Hits',
          starts_at: new Date(NOW.getTime() + 2 * HOUR),
          ends_at: new Date(NOW.getTime() + 3 * HOUR),
        }),
      );
      const hit = await inTx(h, (tx, port) =>
        port.findEnabledOverlap('TH', windowStart, windowEnd, undefined, tx),
      );
      expectExactPortRow(hit, ['_id', 'title', 'starts_at', 'ends_at']);
      expect(hit?._id).toBe(TH_EARLY);
      const excluded = await inTx(h, (tx, port) =>
        port.findEnabledOverlap('TH', windowStart, windowEnd, TH_EARLY, tx),
      );
      expect(excluded).toBeNull();
    });

    it('provisions a lock at rev 0 and a second provision does not reset it', async () => {
      await h.port().provisionMarketLock('TH');
      await inTx(h, (tx, port) => port.bumpMarketLock('TH', tx));
      await h.port().provisionMarketLock('TH');
      await h.port().provisionMarketLock('VN');
      await inTx(h, (tx, port) => port.bumpMarketLock('VN', tx));
      await h.port().provisionMarketLock('SG');
      await inTx(h, (tx, port) => port.bumpMarketLock('PH', tx));
      const locks = await h.locks();
      expect(locks).toEqual(
        expect.arrayContaining([
          { _id: 'TH', rev: 1 },
          { _id: 'VN', rev: 1 },
          { _id: 'SG', rev: 0 },
          { _id: 'PH', rev: 1 },
        ]),
      );
      expect(locks).toHaveLength(4);
      for (const lock of locks) expect(typeof lock._id).toBe('string');
    });

    it('a store failure is not a duplicate and reaches the caller', async () => {
      const broken = h.broken();
      const read = await broken
        .findCurrentCampaign('TH', NOW)
        .then(() => null)
        .catch((error: unknown) => error);
      const write = await inTx(h, (tx) =>
        broken.insertCampaign(insertDoc(), tx),
      )
        .then(() => null)
        .catch((error: unknown) => error);
      expect(read).toBeInstanceOf(Error);
      expect(write).toBeInstanceOf(Error);
      expect(read).not.toBeInstanceOf(DuplicateKeyError);
      expect(write).not.toBeInstanceOf(DuplicateKeyError);
    });

    it('finds a campaign by id inside the token and misses one that is not there', async () => {
      await h.seedCampaign(campaign(TH_EARLY, { title: 'Found' }));
      const found = await inTx(h, (tx, port) =>
        port.findCampaignById(TH_EARLY, tx),
      );
      expectExactPortRow(found, CAMPAIGN_KEYS);
      expect(found?.title).toBe('Found');
      const missing = await inTx(h, (tx, port) =>
        port.findCampaignById(VN_LATER, tx),
      );
      expect(missing).toBeNull();
    });

    it('returns no current campaign and no rows when nothing matches', async () => {
      await expect(h.port().findCurrentCampaign('TH', NOW)).resolves.toBeNull();
      await expect(
        h.port().listCampaigns({ market: 'TH' }, 10),
      ).resolves.toEqual([]);
      await expect(
        h.port().findPublicOffers([OFFER_COUNTRY], 'TH'),
      ).resolves.toEqual([]);
    });
  });
}
