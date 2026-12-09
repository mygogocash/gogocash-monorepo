import { unavailableAffiliateSyncPatch } from 'src/affiliate/affiliate-commercial-sync';
import type {
  CapCurrencyPlan,
  HeldCapCurrency,
} from 'src/affiliate/cap-currency-guard';
import type { CatalogueActor } from 'src/affiliate/catalogue-visibility';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { OptimisePort, OptimiseSyncUpdate } from './optimise.port';

/**
 * The contract every `OptimisePort` adapter keeps (#6397 Part 3). The
 * MongoDB adapter runs it now; a later store runs the same suite.
 *
 * Each write names the row it may change and a second row the filter could
 * confuse, and that second row stays as it was. Sync and hide audit fields
 * are asserted after the write. Hide stores the actor id at 128 characters
 * and the label at 320; the port promises no row cap, so there is no
 * cap-plus-one seed. A hide is three writes, and each write fails in its
 * own test. The Optimise HTTP calls are not part of this contract.
 */

export type OptimiseStoreFault =
  | 'offer-read'
  | 'upsert'
  | 'fee-read'
  | 'baseline-read'
  | 'verdict-write'
  | 'hide-1'
  | 'hide-2'
  | 'hide-3'
  | 'link-read'
  | 'link-insert'
  | 'tap'
  | 'settle';

export interface OptimiseContractHarness {
  port(): OptimisePort;
  reset(): Promise<void>;
  seedOffer(doc: Record<string, unknown>): Promise<void>;
  seedBaseline(doc: Record<string, unknown>): Promise<void>;
  seedLink(doc: Record<string, unknown>): Promise<void>;
  seedFee(doc: Record<string, unknown>): Promise<void>;
  offers(): Promise<Record<string, unknown>[]>;
  baselines(): Promise<Record<string, unknown>[]>;
  links(): Promise<Record<string, unknown>[]>;
  broken(fault: OptimiseStoreFault): OptimisePort;
  absentFeePort(): OptimisePort;
  absentBaselinePort(): OptimisePort;
  /** False when the backing store enforces 24-hex ObjectIds on `offers.brand_id` (`0033_offers.sql`). */
  readonly supportsNonHexBrandId?: boolean;
}

const NOW = new Date('2026-11-17T05:00:00.000Z');
const OLD_AT = new Date('2026-10-01T00:00:00.000Z');

const HIDDEN = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const INVOLVE = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const LIVE = 'aaaaaaaaaaaaaaaaaaaaaaa3';
const DRAFT = 'aaaaaaaaaaaaaaaaaaaaaaa4';
const OLD = 'aaaaaaaaaaaaaaaaaaaaaaa5';
const OTHER_OFFER = 'aaaaaaaaaaaaaaaaaaaaaaa6';
const INFEED = 'aaaaaaaaaaaaaaaaaaaaaaa7';
const CAPPED = 'aaaaaaaaaaaaaaaaaaaaaaa8';
const PLAIN = 'aaaaaaaaaaaaaaaaaaaaaaa9';
const USER = 'bbbbbbbbbbbbbbbbbbbbbbb1';
const OTHER_USER = 'bbbbbbbbbbbbbbbbbbbbbbb2';
const LINK = 'ccccccccccccccccccccccc1';
const OTHER_LINK = 'ccccccccccccccccccccccc2';
const EMPTY_LINK = 'ccccccccccccccccccccccc3';

const HASH = '4e0c918e77ad82380e0d53f0077e82db397095c4fac5b32ff9e9e3ff4af78a9a';
const OTHER_HASH = 'a'.repeat(64);

const ACTOR: CatalogueActor = {
  type: 'system',
  id: `catalogue-sync:optimise:${'n'.repeat(180)}`,
  label: `Optimise catalogue sync ${'L'.repeat(400)}`,
};
const ACTOR_ID = ACTOR.id.slice(0, 128);
const ACTOR_LABEL = ACTOR.label.slice(0, 320);

const GOOD_VERDICT = { hide: true as const, feedCount: 2, baselineCount: 4 };
const REFUSED_VERDICT = {
  hide: false as const,
  why: 'short_list' as const,
  feedCount: 1,
  baselineCount: 4,
  minimumCount: 4,
};
const BASELINE_DOWN = {
  hide: false as const,
  why: 'baseline_unavailable' as const,
  feedCount: 1,
  baselineCount: null,
  minimumCount: null,
};

function syncUpdate(offerId: number, name: string): OptimiseSyncUpdate {
  return {
    $set: {
      offer_name: name,
      source: 'optimise',
      sync_mode: 'managed',
      partner_last_synced_at: NOW,
      partner_last_sync_state: 'succeeded',
      partner_last_sync_error: null,
    },
    $setOnInsert: {
      offer_id: offerId,
      merchant_id: 778,
      provider_external_id: String(offerId),
      status: 'pending_review',
      disabled: true,
      partner_availability: 'available',
      cashback_allowed: null,
    },
  };
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return (value as { toHexString: () => string }).toHexString();
  }
  if (Array.isArray(value)) return value.map((item) => plain(item));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === '__v') continue;
      out[key] = plain(item);
    }
    return out;
  }
  return value;
}

async function shot(
  read: () => Promise<Record<string, unknown>[]>,
  id: string,
): Promise<unknown> {
  const rows = await read();
  return plain(rows.find((row) => String(row._id) === id));
}

async function offer(
  h: OptimiseContractHarness,
  id: string,
): Promise<Record<string, unknown>> {
  const rows = await h.offers();
  const row = rows.find((item) => String(item._id) === id);
  if (!row) throw new Error(`missing offer ${id}`);
  return row;
}

async function seedHideWorld(
  h: OptimiseContractHarness,
  brandLive: string,
): Promise<void> {
  await h.seedOffer({
    _id: INVOLVE,
    source: 'involve',
    offer_id: 2002,
    offer_name: 'Involve Twin',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    brand_id: brandLive,
  });
  await h.seedOffer({
    _id: LIVE,
    source: 'optimise',
    offer_id: 2002,
    offer_name: 'Live Shop',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    brand_id: brandLive,
  });
  await h.seedOffer({
    _id: DRAFT,
    source: 'optimise',
    offer_id: 2003,
    offer_name: 'Draft Shop',
    status: 'pending_review',
    disabled: true,
    partner_availability: 'available',
    brand_id: null,
  });
  await h.seedOffer({
    _id: OLD,
    source: 'optimise',
    offer_id: 2004,
    offer_name: 'Old Hidden',
    status: 'approved',
    disabled: false,
    partner_availability: 'unavailable',
    partner_hidden_reason: 'link_paused',
    partner_hidden_at: OLD_AT,
    partner_hidden_by_type: 'system',
    partner_hidden_by_id: 'earlier',
    partner_hidden_by_label: 'earlier label',
    partner_hidden_was_live: true,
    partner_last_synced_at: OLD_AT,
    partner_last_sync_state: 'succeeded',
    partner_last_sync_error: null,
  });
  await h.seedOffer({
    _id: INFEED,
    source: 'optimise',
    offer_id: 3001,
    offer_name: 'In Feed',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
  });
}

function heldPlan(clearHeld: boolean): CapCurrencyPlan {
  return {
    $set: {},
    guarded: clearHeld
      ? null
      : {
          partnerCurrency: 'SGD',
          from: 'THB',
          to: 'SGD',
          capCurrency: 'THB',
          partnerCapCurrency: 'USD',
        },
    wouldHold: null,
    clearHeld,
  };
}

export function describeOptimisePortContract(
  name: string,
  harness: () => OptimiseContractHarness,
): void {
  describe(`OptimisePort contract: ${name}`, () => {
    let h: OptimiseContractHarness;
    const feeEnv = process.env.PROGRAM_MANUAL_FEE_ENABLED;

    beforeEach(async () => {
      delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
      h = harness();
      await h.reset();
    });

    const brandLiveValue = (): string =>
      h.supportsNonHexBrandId === false
        ? 'eeeeeeeeeeeeeeeeeeeeeee1'
        : 'brand-live';

    afterAll(() => {
      if (feeEnv === undefined) delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
      else process.env.PROGRAM_MANUAL_FEE_ENABLED = feeEnv;
    });

    it('keeps a hidden optimise campaign hidden and writes the sync fields', async () => {
      await h.seedOffer({
        _id: INVOLVE,
        source: 'involve',
        offer_id: 1001,
        offer_name: 'Involve Twin',
        status: 'approved',
        disabled: false,
        partner_availability: 'available',
      });
      await h.seedOffer({
        _id: HIDDEN,
        source: 'optimise',
        offer_id: 1001,
        offer_name: 'Hidden Campaign',
        status: 'approved',
        disabled: false,
        partner_availability: 'unavailable',
      });
      await h.seedOffer({
        _id: OTHER_OFFER,
        source: 'optimise',
        offer_id: 1002,
        offer_name: 'Other Campaign',
        status: 'approved',
        disabled: false,
        partner_availability: 'available',
      });
      const involveBefore = await shot(() => h.offers(), INVOLVE);
      const otherBefore = await shot(() => h.offers(), OTHER_OFFER);

      const written = await h
        .port()
        .upsertCampaign(1001, syncUpdate(1001, 'Renamed Campaign'));

      expect(written).toEqual({ inserted: false });
      const row = await offer(h, HIDDEN);
      expect(row.partner_availability).toBe('unavailable');
      expect(row.status).toBe('approved');
      expect(row.disabled).toBe(false);
      expect(row.offer_name).toBe('Renamed Campaign');
      expect(row.source).toBe('optimise');
      expect(row.sync_mode).toBe('managed');
      expect(row.partner_last_synced_at).toEqual(NOW);
      expect(row.partner_last_sync_state).toBe('succeeded');
      expect(row.partner_last_sync_error).toBeNull();
      expect(row.merchant_id).toBeUndefined();
      expect(await shot(() => h.offers(), INVOLVE)).toEqual(involveBefore);
      expect(await shot(() => h.offers(), OTHER_OFFER)).toEqual(otherBefore);
      const optimiseRows = (await h.offers()).filter(
        (item) => item.source === 'optimise' && item.offer_id === 1001,
      );
      expect(optimiseRows).toHaveLength(1);
    });

    it('inserts a new campaign once and leaves the other offer alone', async () => {
      await h.seedOffer({
        _id: INVOLVE,
        source: 'involve',
        offer_id: 1001,
        offer_name: 'Involve Twin',
        status: 'approved',
        disabled: false,
        partner_availability: 'available',
      });
      const involveBefore = await shot(() => h.offers(), INVOLVE);

      const written = await h
        .port()
        .upsertCampaign(1001, syncUpdate(1001, 'New Campaign'));

      expect(written).toEqual({ inserted: true });
      const rows = (await h.offers()).filter(
        (item) => item.source === 'optimise' && item.offer_id === 1001,
      );
      expect(rows).toHaveLength(1);
      const row = rows[0];
      expect(row.offer_name).toBe('New Campaign');
      expect(row.partner_availability).toBe('available');
      expect(row.status).toBe('pending_review');
      expect(row.disabled).toBe(true);
      expect(row.merchant_id).toBe(778);
      expect(row.provider_external_id).toBe('1001');
      expect(row.cashback_allowed).toBeNull();
      expect(row.sync_mode).toBe('managed');
      expect(row.partner_last_synced_at).toEqual(NOW);
      expect(row.partner_last_sync_state).toBe('succeeded');
      expect(row.partner_last_sync_error).toBeNull();
      expect(await shot(() => h.offers(), INVOLVE)).toEqual(involveBefore);
    });

    it('reads the optimise offer, not the involve twin, and only the selected fields', async () => {
      await h.seedOffer({
        _id: INVOLVE,
        source: 'involve',
        offer_id: 1001,
        offer_name: 'Involve Twin',
        leak: 'involve-leak',
      });
      await h.seedOffer({
        _id: HIDDEN,
        source: 'optimise',
        offer_id: 1001,
        offer_name: 'Optimise Shop',
        leak: 'secret-field',
        status: 'approved',
      });

      const row = await h
        .port()
        .readOfferForSync(1001, '_id offer_name source');

      expectExactPortRow(row, ['_id', 'offer_name', 'source']);
      expect(row).toEqual({
        _id: HIDDEN,
        offer_name: 'Optimise Shop',
        source: 'optimise',
      });
      expect(typeof row?._id).toBe('string');
    });

    it('throws when the offer read fails', async () => {
      await h.seedOffer({
        _id: HIDDEN,
        source: 'optimise',
        offer_id: 1001,
        offer_name: 'Hidden Campaign',
      });
      const before = await shot(() => h.offers(), HIDDEN);
      await expect(
        h.broken('offer-read').readOfferForSync(1001, '_id offer_name'),
      ).rejects.toThrow();
      expect(await shot(() => h.offers(), HIDDEN)).toEqual(before);
    });

    it('throws when the campaign upsert fails', async () => {
      await h.seedOffer({
        _id: HIDDEN,
        source: 'optimise',
        offer_id: 1001,
        offer_name: 'Hidden Campaign',
        partner_availability: 'unavailable',
        status: 'approved',
        disabled: false,
      });
      await h.seedOffer({
        _id: INVOLVE,
        source: 'involve',
        offer_id: 1001,
        offer_name: 'Involve Twin',
      });
      const hiddenBefore = await shot(() => h.offers(), HIDDEN);
      const involveBefore = await shot(() => h.offers(), INVOLVE);
      await expect(
        h
          .broken('upsert')
          .upsertCampaign(1001, syncUpdate(1001, 'Renamed Campaign')),
      ).rejects.toThrow();
      expect(await shot(() => h.offers(), HIDDEN)).toEqual(hiddenBefore);
      expect(await shot(() => h.offers(), INVOLVE)).toEqual(involveBefore);
    });

    it('returns no fee percent while the switch is off', async () => {
      await h.seedFee({ system: 12 });
      await expect(h.port().manualFeePercent()).resolves.toBeUndefined();
      await expect(
        h.broken('fee-read').manualFeePercent(),
      ).resolves.toBeUndefined();
    });

    it('returns the stored fee percent while the switch is on, and 30 when the row is missing', async () => {
      process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
      await h.seedFee({ system: 12 });
      await expect(h.port().manualFeePercent()).resolves.toBe(12);
      await h.reset();
      process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
      await expect(h.port().manualFeePercent()).resolves.toBe(30);
    });

    it('returns undefined when the fee read fails', async () => {
      process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
      await h.seedFee({ system: 12 });
      await expect(
        h.broken('fee-read').manualFeePercent(),
      ).resolves.toBeUndefined();
    });

    it('returns undefined when no fee model is wired', async () => {
      process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
      await h.seedFee({ system: 12 });
      await expect(
        h.absentFeePort().manualFeePercent(),
      ).resolves.toBeUndefined();
    });

    it('reads the optimise baseline and not another source', async () => {
      await expect(h.port().readFeedBaseline()).resolves.toEqual({
        count: null,
        unavailable: false,
      });
      await h.seedBaseline({
        _id: 'involve',
        last_good_count: 9,
        last_good_at: OLD_AT,
      });
      await h.seedBaseline({
        _id: 'optimise',
        last_good_count: 4,
        last_good_at: OLD_AT,
      });
      await expect(h.port().readFeedBaseline()).resolves.toEqual({
        count: 4,
        unavailable: false,
      });
    });

    it('answers unavailable when the baseline cannot be read', async () => {
      await h.seedBaseline({
        _id: 'optimise',
        last_good_count: 4,
        last_good_at: OLD_AT,
      });
      await expect(
        h.broken('baseline-read').readFeedBaseline(),
      ).resolves.toEqual({
        count: null,
        unavailable: true,
      });
    });

    it('answers unavailable when no baseline model is wired', async () => {
      await h.seedBaseline({
        _id: 'optimise',
        last_good_count: 4,
        last_good_at: OLD_AT,
      });
      await expect(h.absentBaselinePort().readFeedBaseline()).resolves.toEqual({
        count: null,
        unavailable: true,
      });
    });

    it('records a good run on the optimise baseline only', async () => {
      await h.seedBaseline({
        _id: 'involve',
        last_good_count: 9,
        last_good_at: OLD_AT,
      });
      await h.seedBaseline({
        _id: 'optimise',
        last_good_count: 4,
        last_good_at: OLD_AT,
      });
      const involveBefore = await shot(() => h.baselines(), 'involve');

      await h.port().recordFeedVerdict(GOOD_VERDICT, NOW);

      const row = (await h.baselines()).find((item) => item._id === 'optimise');
      expect(row?.last_good_count).toBe(2);
      expect(row?.last_good_at).toEqual(NOW);
      expect(await shot(() => h.baselines(), 'involve')).toEqual(involveBefore);
    });

    it('records a refused run without replacing the good count', async () => {
      await h.seedBaseline({
        _id: 'optimise',
        last_good_count: 4,
        last_good_at: OLD_AT,
      });
      await h.seedBaseline({
        _id: 'involve',
        last_good_count: 9,
        last_good_at: OLD_AT,
      });
      const involveBefore = await shot(() => h.baselines(), 'involve');

      await h.port().recordFeedVerdict(REFUSED_VERDICT, NOW);

      const row = (await h.baselines()).find((item) => item._id === 'optimise');
      expect(row?.last_good_count).toBe(4);
      expect(row?.last_good_at).toEqual(OLD_AT);
      expect(row?.last_refused_count).toBe(1);
      expect(row?.last_refused_at).toEqual(NOW);
      expect(row?.last_refused_why).toBe('short_list');
      expect(await shot(() => h.baselines(), 'involve')).toEqual(involveBefore);
    });

    it('does not write when the verdict is baseline_unavailable', async () => {
      await h.seedBaseline({
        _id: 'optimise',
        last_good_count: 4,
        last_good_at: OLD_AT,
      });
      const before = await shot(() => h.baselines(), 'optimise');
      await h.port().recordFeedVerdict(BASELINE_DOWN, NOW);
      expect(await shot(() => h.baselines(), 'optimise')).toEqual(before);
    });

    it('does not throw when the verdict write fails, and the baseline stays', async () => {
      await h.seedBaseline({
        _id: 'optimise',
        last_good_count: 4,
        last_good_at: OLD_AT,
      });
      const before = await shot(() => h.baselines(), 'optimise');
      await expect(
        h.broken('verdict-write').recordFeedVerdict(GOOD_VERDICT, NOW),
      ).resolves.toBeUndefined();
      expect(await shot(() => h.baselines(), 'optimise')).toEqual(before);
    });

    it('hides a live missing row and a draft, keeps an old reason, and leaves the in-feed row and the involve twin', async () => {
      await seedHideWorld(h, brandLiveValue());
      const infeedBefore = await shot(() => h.offers(), INFEED);
      const involveBefore = await shot(() => h.offers(), INVOLVE);

      const hidden = await h
        .port()
        .hideMissing([3001], unavailableAffiliateSyncPatch(NOW), ACTOR, NOW);

      expect(hidden).toHaveLength(2);
      const live = hidden.find((row) => row._id === LIVE);
      const draft = hidden.find((row) => row._id === DRAFT);
      expectExactPortRow(live, [
        '_id',
        'offer_id',
        'source',
        'brand_id',
        'name',
        'live',
      ]);
      expect(live).toEqual({
        _id: LIVE,
        offer_id: 2002,
        source: 'optimise',
        brand_id: brandLiveValue(),
        name: 'Live Shop',
        live: true,
      });
      expectExactPortRow(draft, [
        '_id',
        'offer_id',
        'source',
        'brand_id',
        'name',
        'live',
      ]);
      expect(draft).toEqual({
        _id: DRAFT,
        offer_id: 2003,
        source: 'optimise',
        brand_id: null,
        name: 'Draft Shop',
        live: false,
      });
      const liveRow = await offer(h, LIVE);
      expect(liveRow.partner_availability).toBe('unavailable');
      expect(liveRow.partner_hidden_reason).toBe('partner_dropped');
      expect(liveRow.partner_hidden_at).toEqual(NOW);
      expect(liveRow.partner_hidden_by_type).toBe('system');
      expect(liveRow.partner_hidden_by_id).toBe(ACTOR_ID);
      expect(ACTOR_ID).toHaveLength(128);
      expect(liveRow.partner_hidden_by_label).toBe(ACTOR_LABEL);
      expect(ACTOR_LABEL).toHaveLength(320);
      expect(liveRow.partner_hidden_was_live).toBe(true);
      expect(liveRow.partner_last_synced_at).toEqual(NOW);
      expect(liveRow.partner_last_sync_state).toBe('succeeded');
      expect(liveRow.partner_last_sync_error).toBeNull();
      expect(liveRow.status).toBe('approved');
      expect(liveRow.disabled).toBe(false);
      const draftRow = await offer(h, DRAFT);
      expect(draftRow.partner_availability).toBe('unavailable');
      expect(draftRow.partner_hidden_was_live).toBe(false);
      expect(draftRow.partner_hidden_reason).toBe('partner_dropped');
      expect(draftRow.partner_hidden_by_id).toBe(ACTOR_ID);
      expect(draftRow.status).toBe('pending_review');
      expect(draftRow.disabled).toBe(true);
      const oldRow = await offer(h, OLD);
      expect(oldRow.partner_availability).toBe('unavailable');
      expect(oldRow.partner_hidden_reason).toBe('link_paused');
      expect(oldRow.partner_hidden_at).toEqual(OLD_AT);
      expect(oldRow.partner_hidden_by_id).toBe('earlier');
      expect(oldRow.partner_hidden_was_live).toBe(true);
      expect(oldRow.partner_last_synced_at).toEqual(NOW);
      expect(oldRow.partner_last_sync_state).toBe('succeeded');
      expect(await shot(() => h.offers(), INFEED)).toEqual(infeedBefore);
      expect(await shot(() => h.offers(), INVOLVE)).toEqual(involveBefore);
    });

    it('throws on the first hide write and leaves every row', async () => {
      await seedHideWorld(h, brandLiveValue());
      const before = await Promise.all(
        [LIVE, DRAFT, OLD, INFEED, INVOLVE].map((id) =>
          shot(() => h.offers(), id),
        ),
      );
      await expect(
        h
          .broken('hide-1')
          .hideMissing([3001], unavailableAffiliateSyncPatch(NOW), ACTOR, NOW),
      ).rejects.toThrow();
      const after = await Promise.all(
        [LIVE, DRAFT, OLD, INFEED, INVOLVE].map((id) =>
          shot(() => h.offers(), id),
        ),
      );
      expect(after).toEqual(before);
    });

    it('throws on the second hide write after the live row is marked', async () => {
      await seedHideWorld(h, brandLiveValue());
      const draftBefore = await shot(() => h.offers(), DRAFT);
      const oldBefore = await shot(() => h.offers(), OLD);
      const infeedBefore = await shot(() => h.offers(), INFEED);
      const involveBefore = await shot(() => h.offers(), INVOLVE);
      await expect(
        h
          .broken('hide-2')
          .hideMissing([3001], unavailableAffiliateSyncPatch(NOW), ACTOR, NOW),
      ).rejects.toThrow();
      const liveRow = await offer(h, LIVE);
      expect(liveRow.partner_availability).toBe('unavailable');
      expect(liveRow.partner_hidden_was_live).toBe(true);
      expect(await shot(() => h.offers(), DRAFT)).toEqual(draftBefore);
      expect(await shot(() => h.offers(), OLD)).toEqual(oldBefore);
      expect(await shot(() => h.offers(), INFEED)).toEqual(infeedBefore);
      expect(await shot(() => h.offers(), INVOLVE)).toEqual(involveBefore);
    });

    it('throws on the third hide write after both new hides and before the stamp', async () => {
      await seedHideWorld(h, brandLiveValue());
      const oldBefore = await shot(() => h.offers(), OLD);
      const infeedBefore = await shot(() => h.offers(), INFEED);
      const involveBefore = await shot(() => h.offers(), INVOLVE);
      await expect(
        h
          .broken('hide-3')
          .hideMissing([3001], unavailableAffiliateSyncPatch(NOW), ACTOR, NOW),
      ).rejects.toThrow();
      const liveRow = await offer(h, LIVE);
      const draftRow = await offer(h, DRAFT);
      expect(liveRow.partner_availability).toBe('unavailable');
      expect(liveRow.partner_hidden_was_live).toBe(true);
      expect(draftRow.partner_availability).toBe('unavailable');
      expect(draftRow.partner_hidden_was_live).toBe(false);
      expect(await shot(() => h.offers(), OLD)).toEqual(oldBefore);
      expect(await shot(() => h.offers(), INFEED)).toEqual(infeedBefore);
      expect(await shot(() => h.offers(), INVOLVE)).toEqual(involveBefore);
    });

    it("returns this member's cached link and not another member's", async () => {
      await h.seedLink({
        _id: OTHER_LINK,
        source: 'optimise',
        user_id: OTHER_USER,
        offer_id: 1001,
        merchant_id: 778,
        destination_hash: HASH,
        deeplink: 'https://clk.example/theirs',
      });
      await expect(
        h.port().findDeeplink({
          userId: USER,
          offerId: 1001,
          merchantId: 778,
          destinationHash: HASH,
        }),
      ).resolves.toBeNull();
      await h.seedLink({
        _id: LINK,
        source: 'optimise',
        user_id: USER,
        offer_id: 1001,
        merchant_id: 778,
        destination_hash: HASH,
        deeplink: 'https://clk.example/mine',
      });
      await h.seedLink({
        _id: EMPTY_LINK,
        source: 'optimise',
        user_id: USER,
        offer_id: 1001,
        merchant_id: 778,
        destination_hash: OTHER_HASH,
        deeplink: '',
      });

      const mine = await h.port().findDeeplink({
        userId: USER,
        offerId: 1001,
        merchantId: 778,
        destinationHash: HASH,
      });
      expectExactPortRow(mine, ['id', 'deeplink']);
      expect(mine).toEqual({ id: LINK, deeplink: 'https://clk.example/mine' });
      await expect(
        h.port().findDeeplink({
          userId: OTHER_USER,
          offerId: 1001,
          merchantId: 778,
          destinationHash: HASH,
        }),
      ).resolves.toEqual({
        id: OTHER_LINK,
        deeplink: 'https://clk.example/theirs',
      });
      await expect(
        h.port().findDeeplink({
          userId: USER,
          offerId: 1002,
          merchantId: 778,
          destinationHash: HASH,
        }),
      ).resolves.toBeNull();
      await expect(
        h.port().findDeeplink({
          userId: USER,
          offerId: 1001,
          merchantId: 778,
          destinationHash: OTHER_HASH,
        }),
      ).resolves.toBeNull();
    });

    it('throws when the link read fails', async () => {
      await h.seedLink({
        _id: LINK,
        source: 'optimise',
        user_id: USER,
        offer_id: 1001,
        merchant_id: 778,
        destination_hash: HASH,
        deeplink: 'https://clk.example/mine',
      });
      const before = await shot(() => h.links(), LINK);
      await expect(
        h.broken('link-read').findDeeplink({
          userId: USER,
          offerId: 1001,
          merchantId: 778,
          destinationHash: HASH,
        }),
      ).rejects.toThrow();
      expect(await shot(() => h.links(), LINK)).toEqual(before);
    });

    it('throws when the user id is not an object id and stores nothing', async () => {
      await h.seedLink({
        _id: OTHER_LINK,
        source: 'optimise',
        user_id: OTHER_USER,
        offer_id: 1001,
        merchant_id: 778,
        destination_hash: HASH,
        deeplink: 'https://clk.example/theirs',
      });
      const before = await h.links();
      await expect(
        h.port().findDeeplink({
          userId: 'not-a-user',
          offerId: 1001,
          merchantId: 778,
          destinationHash: HASH,
        }),
      ).rejects.toThrow();
      await expect(
        h.port().insertDeeplink({
          userId: 'not-a-user',
          offerId: 1001,
          merchantId: 778,
          destinationHash: HASH,
          deeplink: 'https://clk.example/new',
          destinationUrl: 'https://shop.example/item',
        }),
      ).rejects.toThrow();
      expect(await h.links()).toEqual(before);
    });

    it("inserts one link and leaves the other member's link", async () => {
      await h.seedLink({
        _id: OTHER_LINK,
        source: 'optimise',
        user_id: OTHER_USER,
        offer_id: 1001,
        merchant_id: 778,
        destination_hash: HASH,
        deeplink: 'https://clk.example/theirs',
        click_date: [OLD_AT],
      });
      const otherBefore = await shot(() => h.links(), OTHER_LINK);

      const created = await h.port().insertDeeplink({
        userId: USER,
        offerId: 1001,
        merchantId: 778,
        destinationHash: HASH,
        deeplink: `https://clk.example/new?uid=${USER}`,
        destinationUrl: 'https://shop.example/item',
      });

      expect(created).toEqual({
        deeplink: `https://clk.example/new?uid=${USER}`,
      });
      const mine = (await h.links()).filter(
        (row) => String(row.user_id) === USER && row.destination_hash === HASH,
      );
      expect(mine).toHaveLength(1);
      expect(mine[0].source).toBe('optimise');
      expect(mine[0].offer_id).toBe(1001);
      expect(mine[0].merchant_id).toBe(778);
      expect(mine[0].destination_url).toBe('https://shop.example/item');
      expect(mine[0].click_date).toEqual([expect.any(Date)]);
      expect(await shot(() => h.links(), OTHER_LINK)).toEqual(otherBefore);
    });

    it('throws when the link insert fails and stores nothing', async () => {
      await h.seedLink({
        _id: OTHER_LINK,
        source: 'optimise',
        user_id: OTHER_USER,
        offer_id: 1001,
        merchant_id: 778,
        destination_hash: HASH,
        deeplink: 'https://clk.example/theirs',
      });
      const before = await shot(() => h.links(), OTHER_LINK);
      await expect(
        h.broken('link-insert').insertDeeplink({
          userId: USER,
          offerId: 1001,
          merchantId: 778,
          destinationHash: HASH,
          deeplink: 'https://clk.example/new',
          destinationUrl: 'https://shop.example/item',
        }),
      ).rejects.toThrow();
      expect(await h.links()).toHaveLength(1);
      expect(await shot(() => h.links(), OTHER_LINK)).toEqual(before);
    });

    it('appends a tap time on that link only', async () => {
      await h.seedLink({
        _id: LINK,
        source: 'optimise',
        user_id: USER,
        offer_id: 1001,
        merchant_id: 778,
        destination_hash: HASH,
        deeplink: 'https://clk.example/mine',
        click_date: [OLD_AT],
      });
      await h.seedLink({
        _id: OTHER_LINK,
        source: 'optimise',
        user_id: OTHER_USER,
        offer_id: 1001,
        merchant_id: 778,
        destination_hash: HASH,
        deeplink: 'https://clk.example/theirs',
        click_date: [OLD_AT],
      });
      const otherBefore = await shot(() => h.links(), OTHER_LINK);

      await h.port().appendTap(LINK);

      const row = (await h.links()).find((item) => String(item._id) === LINK);
      const taps = row?.click_date as Date[];
      expect(taps).toHaveLength(2);
      expect(taps[0]).toEqual(OLD_AT);
      expect(taps[1]).toEqual(expect.any(Date));
      expect(await shot(() => h.links(), OTHER_LINK)).toEqual(otherBefore);
    });

    it('throws when the tap write fails and leaves the times', async () => {
      await h.seedLink({
        _id: LINK,
        source: 'optimise',
        user_id: USER,
        offer_id: 1001,
        merchant_id: 778,
        destination_hash: HASH,
        deeplink: 'https://clk.example/mine',
        click_date: [OLD_AT],
      });
      await h.seedLink({
        _id: OTHER_LINK,
        source: 'optimise',
        user_id: OTHER_USER,
        offer_id: 1001,
        merchant_id: 778,
        destination_hash: HASH,
        deeplink: 'https://clk.example/theirs',
        click_date: [OLD_AT],
      });
      const linkBefore = await shot(() => h.links(), LINK);
      const otherBefore = await shot(() => h.links(), OTHER_LINK);
      await expect(h.broken('tap').appendTap(LINK)).rejects.toThrow();
      expect(await shot(() => h.links(), LINK)).toEqual(linkBefore);
      expect(await shot(() => h.links(), OTHER_LINK)).toEqual(otherBefore);
    });

    it('clears the held currency on that offer only', async () => {
      const heldOn = {
        currency: 'SGD',
        kept: 'THB',
        since: OLD_AT,
      };
      await h.seedOffer({
        _id: CAPPED,
        source: 'optimise',
        offer_id: 1,
        currency: 'THB',
        upsize_max_cap: 250,
        partner_currency_held: heldOn,
      });
      await h.seedOffer({
        _id: PLAIN,
        source: 'optimise',
        offer_id: 2,
        currency: 'THB',
        upsize_max_cap: 250,
        partner_currency_held: { ...heldOn },
      });
      const plainBefore = await shot(() => h.offers(), PLAIN);
      const held: HeldCapCurrency[] = [];

      const patch = await h
        .port()
        .settleHeldCurrency(
          heldPlan(true),
          { _id: CAPPED, currency: 'THB', upsize_max_cap: 250 },
          held,
        );

      expect(patch).toEqual({});
      const capped = await offer(h, CAPPED);
      expect(capped.partner_currency_held).toBeUndefined();
      expect(await shot(() => h.offers(), PLAIN)).toEqual(plainBefore);
    });

    it('records a held currency on a capped offer and not on the other', async () => {
      await h.seedOffer({
        _id: CAPPED,
        source: 'optimise',
        offer_id: 1,
        currency: 'THB',
        upsize_max_cap: 250,
      });
      await h.seedOffer({
        _id: PLAIN,
        source: 'optimise',
        offer_id: 2,
        currency: 'THB',
        upsize_max_cap: 250,
      });
      const plainBefore = await shot(() => h.offers(), PLAIN);
      const held: HeldCapCurrency[] = [];
      const before = {
        _id: CAPPED,
        currency: 'THB',
        upsize_max_cap: 250,
        source: 'optimise',
        offer_id: 1,
      };

      const patch = await h
        .port()
        .settleHeldCurrency(heldPlan(false), before, held);

      expect(patch).toEqual({});
      const capped = await offer(h, CAPPED);
      expect(capped.currency).toBe('THB');
      expect(capped.cap_currency).toBe('THB');
      const record = capped.partner_currency_held as {
        currency: string;
        kept: string;
        since: Date;
      };
      expect(record.currency).toBe('SGD');
      expect(record.kept).toBe('THB');
      expect(record.since).toEqual(expect.any(Date));
      expect(held).toHaveLength(1);
      expect(held[0].mode).toBe('on');
      expect(typeof held[0].program._id).toBe('string');
      expect(held[0].program._id).toBe(CAPPED);
      expect(held[0].change).toEqual(heldPlan(false).guarded);
      expect(await shot(() => h.offers(), PLAIN)).toEqual(plainBefore);
    });

    it('does not write when reporting an empty held list', async () => {
      await h.seedOffer({
        _id: CAPPED,
        source: 'optimise',
        offer_id: 1,
        currency: 'THB',
      });
      await h.seedOffer({
        _id: PLAIN,
        source: 'optimise',
        offer_id: 2,
        currency: 'THB',
      });
      const cappedBefore = await shot(() => h.offers(), CAPPED);
      const plainBefore = await shot(() => h.offers(), PLAIN);
      await h.port().reportHeldCurrencies(undefined, undefined, {
        actor: ACTOR,
        held: [],
        now: NOW,
      });
      expect(await shot(() => h.offers(), CAPPED)).toEqual(cappedBefore);
      expect(await shot(() => h.offers(), PLAIN)).toEqual(plainBefore);
    });

    it('throws when the held-currency write fails and leaves both offers', async () => {
      await h.seedOffer({
        _id: CAPPED,
        source: 'optimise',
        offer_id: 1,
        currency: 'THB',
        upsize_max_cap: 250,
      });
      await h.seedOffer({
        _id: PLAIN,
        source: 'optimise',
        offer_id: 2,
        currency: 'THB',
        upsize_max_cap: 250,
      });
      const cappedBefore = await shot(() => h.offers(), CAPPED);
      const plainBefore = await shot(() => h.offers(), PLAIN);
      const held: HeldCapCurrency[] = [];
      await expect(
        h
          .broken('settle')
          .settleHeldCurrency(
            heldPlan(false),
            { _id: CAPPED, currency: 'THB', upsize_max_cap: 250 },
            held,
          ),
      ).rejects.toThrow();
      expect(held).toEqual([]);
      expect(await shot(() => h.offers(), CAPPED)).toEqual(cappedBefore);
      expect(await shot(() => h.offers(), PLAIN)).toEqual(plainBefore);
    });
  });
}
