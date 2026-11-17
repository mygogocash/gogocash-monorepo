import { unavailableAffiliateSyncPatch } from 'src/affiliate/affiliate-commercial-sync';
import type {
  CapCurrencyPlan,
  HeldCapCurrency,
} from 'src/affiliate/cap-currency-guard';
import type { CatalogueActor } from 'src/affiliate/catalogue-visibility';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  AccesstradePort,
  AccesstradeSyncUpdate,
} from './accesstrade.port';

/**
 * The contract every `AccesstradePort` adapter keeps (#6398 Part 4). The
 * MongoDB adapter runs it now; a later store runs the same suite.
 *
 * Each write names the row it may change and a second row its filter could
 * confuse (the other network's twin or another programme), and that second
 * row stays as it was. A hide is three writes, and each write fails in its own test.
 * The AccessTrade HTTP calls are not part of this contract.
 */

export type AccesstradeStoreFault =
  | 'offer-read'
  | 'upsert'
  | 'fee-read'
  | 'hide-1'
  | 'hide-2'
  | 'hide-3'
  | 'settle';

export interface AccesstradeContractHarness {
  port(): AccesstradePort;
  reset(): Promise<void>;
  seedOffer(doc: Record<string, unknown>): Promise<void>;
  seedFee(doc: Record<string, unknown>): Promise<void>;
  offers(): Promise<Record<string, unknown>[]>;
  broken(fault: AccesstradeStoreFault): AccesstradePort;
  absentFeePort(): AccesstradePort;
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
const OPTED_OUT = 'aaaaaaaaaaaaaaaaaaaaaab1';
const OPTIMISE = 'aaaaaaaaaaaaaaaaaaaaaab2';

const ACTOR: CatalogueActor = {
  type: 'system',
  id: `catalogue-sync:accesstrade:${'n'.repeat(180)}`,
  label: `AccessTrade catalogue sync ${'L'.repeat(400)}`,
};
const ACTOR_ID = ACTOR.id.slice(0, 128);
const ACTOR_LABEL = ACTOR.label.slice(0, 320);

function syncUpdate(offerId: number, name: string): AccesstradeSyncUpdate {
  return {
    $set: {
      offer_name: name,
      source: 'accesstrade',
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
  h: AccesstradeContractHarness,
  id: string,
): Promise<Record<string, unknown>> {
  const rows = await h.offers();
  const row = rows.find((item) => String(item._id) === id);
  if (!row) throw new Error(`missing offer ${id}`);
  return row;
}

async function seedHideWorld(h: AccesstradeContractHarness): Promise<void> {
  const base = {
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
  };
  await h.seedOffer({
    ...base,
    _id: INVOLVE,
    source: 'involve',
    offer_id: 2002,
    offer_name: 'Involve Twin',
    brand_id: 'brand-live',
  });
  await h.seedOffer({
    ...base,
    _id: OPTIMISE,
    source: 'optimise',
    offer_id: 2002,
    offer_name: 'Optimise Twin',
    brand_id: 'brand-live',
  });
  await h.seedOffer({
    ...base,
    _id: LIVE,
    source: 'accesstrade',
    offer_id: 2002,
    offer_name: 'Live Shop',
    brand_id: 'brand-live',
  });
  await h.seedOffer({
    _id: DRAFT,
    source: 'accesstrade',
    offer_id: 2003,
    offer_name: 'Draft Shop',
    status: 'pending_review',
    disabled: true,
    partner_availability: 'available',
    brand_id: null,
  });
  await h.seedOffer({
    _id: OLD,
    source: 'accesstrade',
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
    ...base,
    _id: INFEED,
    source: 'accesstrade',
    offer_id: 3001,
    offer_name: 'In Feed',
  });
  await h.seedOffer({
    ...base,
    _id: OPTED_OUT,
    source: 'accesstrade',
    offer_id: 2005,
    offer_name: 'Opted Out',
    tracking_liveness_skip_auto_hide: true,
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

const HIDE_IDS = [2002, 2003, 2004, 2005];
const HIDE_ROWS = [LIVE, DRAFT, OLD, INFEED, INVOLVE, OPTIMISE, OPTED_OUT];

async function shots(
  h: AccesstradeContractHarness,
  ids: string[],
): Promise<unknown[]> {
  return Promise.all(ids.map((id) => shot(() => h.offers(), id)));
}

export function describeAccesstradePortContract(
  name: string,
  harness: () => AccesstradeContractHarness,
): void {
  describe(`AccesstradePort contract: ${name}`, () => {
    let h: AccesstradeContractHarness;
    const feeEnv = process.env.PROGRAM_MANUAL_FEE_ENABLED;

    beforeEach(async () => {
      delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
      h = harness();
      await h.reset();
    });

    afterAll(() => {
      if (feeEnv === undefined) delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
      else process.env.PROGRAM_MANUAL_FEE_ENABLED = feeEnv;
    });

    it('refreshes a stored campaign, keeps the fields only an insert writes, and leaves the other network and the other campaign', async () => {
      await h.seedOffer({
        _id: INVOLVE,
        source: 'involve',
        offer_id: 1001,
        offer_name: 'Involve Twin',
        status: 'approved',
      });
      await h.seedOffer({
        _id: HIDDEN,
        source: 'accesstrade',
        offer_id: 1001,
        offer_name: 'Stored Campaign',
        status: 'approved',
        disabled: false,
        partner_availability: 'unavailable',
        cashback_allowed: true,
        merchant_id: 5,
      });
      await h.seedOffer({
        _id: OTHER_OFFER,
        source: 'accesstrade',
        offer_id: 1002,
        offer_name: 'Other Campaign',
        status: 'approved',
      });
      const involveBefore = await shot(() => h.offers(), INVOLVE);
      const otherBefore = await shot(() => h.offers(), OTHER_OFFER);

      const written = await h
        .port()
        .upsertProgramme(1001, syncUpdate(1001, 'Renamed Campaign'), true);

      expect(written).toEqual({ inserted: false });
      const row = await offer(h, HIDDEN);
      expect(row.offer_name).toBe('Renamed Campaign');
      expect(row.source).toBe('accesstrade');
      expect(row.sync_mode).toBe('managed');
      expect(row.partner_last_synced_at).toEqual(NOW);
      expect(row.partner_last_sync_state).toBe('succeeded');
      expect(row.partner_last_sync_error).toBeNull();
      // Only an insert writes these: a re-sync never reverts curation.
      expect(row.status).toBe('approved');
      expect(row.disabled).toBe(false);
      expect(row.partner_availability).toBe('unavailable');
      expect(row.cashback_allowed).toBe(true);
      expect(row.merchant_id).toBe(5);
      expect(row.provider_external_id).toBeUndefined();
      expect(await shot(() => h.offers(), INVOLVE)).toEqual(involveBefore);
      expect(await shot(() => h.offers(), OTHER_OFFER)).toEqual(otherBefore);
      const mine = (await h.offers()).filter(
        (item) => item.source === 'accesstrade' && item.offer_id === 1001,
      );
      expect(mine).toHaveLength(1);
    });

    it('inserts a new campaign once, with the insert-only fields, and leaves the other network', async () => {
      await h.seedOffer({
        _id: INVOLVE,
        source: 'involve',
        offer_id: 1001,
        offer_name: 'Involve Twin',
        status: 'approved',
      });
      const involveBefore = await shot(() => h.offers(), INVOLVE);

      const written = await h
        .port()
        .upsertProgramme(1001, syncUpdate(1001, 'New Campaign'), true);

      expect(written).toEqual({ inserted: true });
      const rows = (await h.offers()).filter(
        (item) => item.source === 'accesstrade' && item.offer_id === 1001,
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
      expect(await shot(() => h.offers(), INVOLVE)).toEqual(involveBefore);
    });

    it('inserts nothing when the insert is not allowed, and still refreshes a stored campaign', async () => {
      await h.seedOffer({
        _id: HIDDEN,
        source: 'accesstrade',
        offer_id: 1001,
        offer_name: 'Stored Campaign',
        status: 'approved',
      });
      const port = h.port();

      await expect(
        port.upsertProgramme(1002, syncUpdate(1002, 'Unaffiliated'), false),
      ).resolves.toEqual({ inserted: false });
      expect(await h.offers()).toHaveLength(1);

      await expect(
        port.upsertProgramme(1001, syncUpdate(1001, 'Refreshed'), false),
      ).resolves.toEqual({ inserted: false });
      expect((await offer(h, HIDDEN)).offer_name).toBe('Refreshed');
      expect(await h.offers()).toHaveLength(1);
    });

    it('throws when the campaign upsert fails and leaves the rows', async () => {
      await h.seedOffer({
        _id: HIDDEN,
        source: 'accesstrade',
        offer_id: 1001,
        offer_name: 'Stored Campaign',
      });
      await h.seedOffer({
        _id: INVOLVE,
        source: 'involve',
        offer_id: 1001,
        offer_name: 'Involve Twin',
      });
      const before = await shots(h, [HIDDEN, INVOLVE]);
      await expect(
        h
          .broken('upsert')
          .upsertProgramme(1001, syncUpdate(1001, 'Renamed'), true),
      ).rejects.toThrow();
      expect(await shots(h, [HIDDEN, INVOLVE])).toEqual(before);
    });

    it('reads the accesstrade campaign, not the other network or another campaign, and only the selected fields', async () => {
      await h.seedOffer({
        _id: INVOLVE,
        source: 'involve',
        offer_id: 1001,
        offer_name: 'Involve Twin',
      });
      await h.seedOffer({
        _id: HIDDEN,
        source: 'accesstrade',
        offer_id: 1001,
        offer_name: 'AccessTrade Shop',
        leak: 'secret-field',
        status: 'approved',
      });
      await h.seedOffer({
        _id: OTHER_OFFER,
        source: 'accesstrade',
        offer_id: 1002,
        offer_name: 'Other Shop',
      });

      const row = await h
        .port()
        .readOfferForSync(1001, '_id offer_name source');

      expectExactPortRow(row, ['_id', 'offer_name', 'source']);
      expect(row).toEqual({
        _id: HIDDEN,
        offer_name: 'AccessTrade Shop',
        source: 'accesstrade',
      });
      expect(typeof row?._id).toBe('string');
      await expect(
        h.port().readOfferForSync(1003, '_id offer_name'),
      ).resolves.toBeNull();
      await h.reset();
      await h.seedOffer({
        _id: INVOLVE,
        source: 'involve',
        offer_id: 1001,
        offer_name: 'Involve Twin',
      });
      await expect(
        h.port().readOfferForSync(1001, '_id offer_name'),
      ).resolves.toBeNull();
    });

    it('reads only a Manual-fee accesstrade campaign for the fee flag', async () => {
      await h.seedOffer({
        _id: INVOLVE,
        source: 'involve',
        offer_id: 1001,
        fee_mode: 'manual',
      });
      await h.seedOffer({
        _id: HIDDEN,
        source: 'accesstrade',
        offer_id: 1001,
        fee_mode: 'manual',
        brand_id: 'brand-1',
        offer_name: 'not selected',
      });
      await h.seedOffer({
        _id: OTHER_OFFER,
        source: 'accesstrade',
        offer_id: 1002,
        fee_mode: 'partner',
        brand_id: 'brand-2',
      });

      const manual = await h
        .port()
        .readManualFeeBefore(1001, '_id brand_id source offer_id fee_mode');
      expectExactPortRow(manual, [
        '_id',
        'brand_id',
        'source',
        'offer_id',
        'fee_mode',
      ]);
      expect(manual).toEqual({
        _id: HIDDEN,
        brand_id: 'brand-1',
        source: 'accesstrade',
        offer_id: 1001,
        fee_mode: 'manual',
      });
      await expect(
        h.port().readManualFeeBefore(1002, '_id fee_mode'),
      ).resolves.toBeNull();
      await expect(
        h.port().readManualFeeBefore(1003, '_id fee_mode'),
      ).resolves.toBeNull();
    });

    it('throws when either offer read fails', async () => {
      await h.seedOffer({
        _id: HIDDEN,
        source: 'accesstrade',
        offer_id: 1001,
        fee_mode: 'manual',
      });
      const before = await shot(() => h.offers(), HIDDEN);
      const broken = h.broken('offer-read');
      await expect(broken.readOfferForSync(1001, '_id')).rejects.toThrow();
      await expect(broken.readManualFeeBefore(1001, '_id')).rejects.toThrow();
      await expect(broken.readEndedCandidates([1], 10)).rejects.toThrow();
      expect(await shot(() => h.offers(), HIDDEN)).toEqual(before);
    });

    it('returns no fee percent while the switch is off', async () => {
      await h.seedFee({ system: 12 });
      await expect(h.port().manualFeePercent()).resolves.toBeUndefined();
    });

    it('returns the stored fee percent while the switch is on, and 30 when the row is missing', async () => {
      process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
      await h.seedFee({ system: 12 });
      await expect(h.port().manualFeePercent()).resolves.toBe(12);
      await h.reset();
      process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
      await expect(h.port().manualFeePercent()).resolves.toBe(30);
    });

    it('returns undefined when the fee read fails or no fee model is wired', async () => {
      process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
      await h.seedFee({ system: 12 });
      await expect(
        h.broken('fee-read').manualFeePercent(),
      ).resolves.toBeUndefined();
      await expect(
        h.absentFeePort().manualFeePercent(),
      ).resolves.toBeUndefined();
    });

    it('lists the live missing campaigns as candidates, not the in-feed, opted-out, hidden or other-network rows', async () => {
      await seedHideWorld(h);

      const rows = await h.port().readEndedCandidates([3001], 200);

      expect(rows.map((row) => row.offer_id).sort()).toEqual([2002]);
      expect(Object.keys(rows[0]).filter((key) => key !== '_id')).toEqual([
        'offer_id',
      ]);
    });

    it('caps the candidates at the limit and lists none when every row is in the feed', async () => {
      for (let n = 1; n <= 5; n += 1) {
        await h.seedOffer({
          _id: `dddddddddddddddddddddd0${n}`,
          source: 'accesstrade',
          offer_id: 500 + n,
          offer_name: `Programme ${n}`,
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
        });
      }
      await expect(
        h.port().readEndedCandidates([999], 3),
      ).resolves.toHaveLength(3);
      await expect(
        h.port().readEndedCandidates([501, 502, 503, 504, 505], 3),
      ).resolves.toEqual([]);
    });

    it('hides a live and a draft campaign by id, keeps an old reason, and leaves the in-feed, opted-out and other-network rows', async () => {
      await seedHideWorld(h);
      const untouched = [INFEED, INVOLVE, OPTIMISE, OPTED_OUT];
      const before = await shots(h, untouched);

      const hidden = await h
        .port()
        .hideEnded(HIDE_IDS, unavailableAffiliateSyncPatch(NOW), ACTOR, NOW);

      expect(hidden.map((row) => row._id).sort()).toEqual([LIVE, DRAFT].sort());
      expect(typeof hidden[0]._id).toBe('string');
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
      expect(draftRow.status).toBe('pending_review');
      expect(draftRow.disabled).toBe(true);
      const oldRow = await offer(h, OLD);
      expect(oldRow.partner_hidden_reason).toBe('link_paused');
      expect(oldRow.partner_hidden_at).toEqual(OLD_AT);
      expect(oldRow.partner_hidden_by_id).toBe('earlier');
      expect(oldRow.partner_hidden_was_live).toBe(true);
      // The stamp reaches a matched row that was already hidden.
      expect(oldRow.partner_last_synced_at).toEqual(NOW);
      expect(await shots(h, untouched)).toEqual(before);
    });

    it('hides nothing for an id list that names no live row, and an opted-out row never', async () => {
      await seedHideWorld(h);
      const before = await shots(h, HIDE_ROWS);
      await expect(
        h
          .port()
          .hideEnded(
            [2005, 9999],
            unavailableAffiliateSyncPatch(NOW),
            ACTOR,
            NOW,
          ),
      ).resolves.toEqual([]);
      expect(await shots(h, HIDE_ROWS)).toEqual(before);
    });

    it('throws on the first hide write and leaves every row', async () => {
      await seedHideWorld(h);
      const before = await shots(h, HIDE_ROWS);
      await expect(
        h
          .broken('hide-1')
          .hideEnded(HIDE_IDS, unavailableAffiliateSyncPatch(NOW), ACTOR, NOW),
      ).rejects.toThrow();
      expect(await shots(h, HIDE_ROWS)).toEqual(before);
    });

    it('throws on the second hide write after the live row is marked', async () => {
      await seedHideWorld(h);
      const others = [DRAFT, OLD, INFEED, INVOLVE, OPTIMISE, OPTED_OUT];
      const before = await shots(h, others);
      await expect(
        h
          .broken('hide-2')
          .hideEnded(HIDE_IDS, unavailableAffiliateSyncPatch(NOW), ACTOR, NOW),
      ).rejects.toThrow();
      const liveRow = await offer(h, LIVE);
      expect(liveRow.partner_availability).toBe('unavailable');
      expect(liveRow.partner_hidden_was_live).toBe(true);
      expect(await shots(h, others)).toEqual(before);
    });

    it('throws on the third hide write after both new hides and before the stamp', async () => {
      await seedHideWorld(h);
      const others = [OLD, INFEED, INVOLVE, OPTIMISE, OPTED_OUT];
      const before = await shots(h, others);
      await expect(
        h
          .broken('hide-3')
          .hideEnded(HIDE_IDS, unavailableAffiliateSyncPatch(NOW), ACTOR, NOW),
      ).rejects.toThrow();
      expect((await offer(h, LIVE)).partner_hidden_was_live).toBe(true);
      expect((await offer(h, DRAFT)).partner_hidden_was_live).toBe(false);
      expect(await shots(h, others)).toEqual(before);
    });

    it('writes the partner currency while the programme has no cap, and unsets the cap currency and the hold', async () => {
      await h.seedOffer({
        _id: PLAIN,
        source: 'accesstrade',
        offer_id: 2,
        currency: 'THB',
        cap_currency: 'THB',
        partner_currency_held: { currency: 'SGD', kept: 'THB', since: OLD_AT },
      });
      await h.seedOffer({
        _id: CAPPED,
        source: 'accesstrade',
        offer_id: 1,
        currency: 'THB',
        upsize_max_cap: 250,
      });
      const cappedBefore = await shot(() => h.offers(), CAPPED);
      const held: HeldCapCurrency[] = [];

      const patch = await h
        .port()
        .settleHeldCurrency(
          heldPlan(false),
          { _id: PLAIN, currency: 'THB' },
          held,
        );

      expect(patch).toEqual({ currency: 'SGD' });
      const row = await offer(h, PLAIN);
      expect(row.currency).toBe('SGD');
      expect(row.cap_currency).toBeUndefined();
      expect(row.partner_currency_held).toBeUndefined();
      expect(held).toEqual([]);
      expect(await shot(() => h.offers(), CAPPED)).toEqual(cappedBefore);
    });

    it('keeps the stored currency and records the hold when the programme has a cap now, though the read saw none', async () => {
      await h.seedOffer({
        _id: CAPPED,
        source: 'accesstrade',
        offer_id: 1,
        currency: 'THB',
        upsize_max_cap: 250,
      });
      await h.seedOffer({
        _id: PLAIN,
        source: 'accesstrade',
        offer_id: 2,
        currency: 'THB',
        upsize_max_cap: 250,
      });
      const plainBefore = await shot(() => h.offers(), PLAIN);
      const held: HeldCapCurrency[] = [];

      const patch = await h
        .port()
        .settleHeldCurrency(
          heldPlan(false),
          { _id: CAPPED, currency: 'THB', source: 'accesstrade', offer_id: 1 },
          held,
        );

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

    it('clears the held currency on that programme only', async () => {
      const heldOn = { currency: 'SGD', kept: 'THB', since: OLD_AT };
      await h.seedOffer({
        _id: CAPPED,
        source: 'accesstrade',
        offer_id: 1,
        currency: 'THB',
        upsize_max_cap: 250,
        partner_currency_held: heldOn,
      });
      await h.seedOffer({
        _id: PLAIN,
        source: 'accesstrade',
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
      expect((await offer(h, CAPPED)).partner_currency_held).toBeUndefined();
      expect(await shot(() => h.offers(), PLAIN)).toEqual(plainBefore);
    });

    it('writes nothing and answers an empty patch when no stored programme was read', async () => {
      await h.seedOffer({
        _id: CAPPED,
        source: 'accesstrade',
        offer_id: 1,
        currency: 'THB',
        partner_currency_held: { currency: 'SGD', kept: 'THB', since: OLD_AT },
      });
      const before = await shot(() => h.offers(), CAPPED);
      const held: HeldCapCurrency[] = [];
      await expect(
        h.port().settleHeldCurrency(heldPlan(true), null, held),
      ).resolves.toEqual({});
      expect(held).toEqual([]);
      expect(await shot(() => h.offers(), CAPPED)).toEqual(before);
    });

    it('does not write when reporting an empty held list', async () => {
      await h.seedOffer({
        _id: CAPPED,
        source: 'accesstrade',
        offer_id: 1,
        currency: 'THB',
      });
      await h.seedOffer({
        _id: PLAIN,
        source: 'accesstrade',
        offer_id: 2,
        currency: 'THB',
      });
      const before = await shots(h, [CAPPED, PLAIN]);
      await h.port().reportHeldCurrencies(undefined, undefined, {
        actor: ACTOR,
        held: [],
        now: NOW,
      });
      expect(await shots(h, [CAPPED, PLAIN])).toEqual(before);
    });

    it('throws when the held-currency write fails and leaves both programmes', async () => {
      await h.seedOffer({
        _id: CAPPED,
        source: 'accesstrade',
        offer_id: 1,
        currency: 'THB',
        upsize_max_cap: 250,
      });
      await h.seedOffer({
        _id: PLAIN,
        source: 'accesstrade',
        offer_id: 2,
        currency: 'THB',
        upsize_max_cap: 250,
      });
      const before = await shots(h, [CAPPED, PLAIN]);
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
      expect(await shots(h, [CAPPED, PLAIN])).toEqual(before);
    });
  });
}
