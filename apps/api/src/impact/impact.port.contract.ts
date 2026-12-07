import { Logger } from '@nestjs/common';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { ImpactRefreshSet } from './impact-catalogue-refresh';
import type { ImpactMintReceipt, ImpactPort } from './impact.port';

/**
 * The contract every `ImpactPort` adapter keeps (#6398 Part 3). The MongoDB
 * adapter runs it now; a later store runs the same suite.
 *
 * Each read names the row it must return and the rows the filter could
 * confuse (another network's row with the same `offer_id`, a manual-mode
 * row); each write names the row it may change, and the others stay as they
 * were. The Partner API is not part of this contract.
 *
 * The receipt cases need the unique index
 * `affiliate_destination_identity_unique_v1` on the Deeplink collection. The
 * schema declares it with `autoIndex: false`, so the harness builds it.
 */

export type ImpactStoreFault =
  | 'fee-read'
  | 'stored-read'
  | 'before-read'
  | 'refresh'
  | 'offer-read'
  | 'receipt';

export interface ImpactContractHarness {
  port(): ImpactPort;
  reset(): Promise<void>;
  seedOffer(doc: Record<string, unknown>): Promise<void>;
  seedOffers(docs: Record<string, unknown>[]): Promise<void>;
  seedLink(doc: Record<string, unknown>): Promise<void>;
  seedFee(doc: Record<string, unknown>): Promise<void>;
  offers(): Promise<Record<string, unknown>[]>;
  links(): Promise<Record<string, unknown>[]>;
  broken(fault: ImpactStoreFault): ImpactPort;
  absentFeePort(): ImpactPort;
  /** False when the backing store enforces 24-hex ObjectIds on `offers.brand_id` (`0033_offers.sql`). */
  readonly supportsNonHexBrandId?: boolean;
}

const OLD_AT = new Date('2026-10-01T00:00:00.000Z');
const SYNCED_AT = new Date('2026-11-17T05:00:00.000Z');
const TAP_1 = new Date('2026-11-17T06:00:00.000Z');
const TAP_2 = new Date('2026-11-17T06:05:00.000Z');

const MINE = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const INVOLVE_TWIN = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const MANUAL = 'aaaaaaaaaaaaaaaaaaaaaaa3';
const OTHER_IMPACT = 'aaaaaaaaaaaaaaaaaaaaaaa4';
const OPTIMISE_TWIN = 'aaaaaaaaaaaaaaaaaaaaaaa5';
const NO_SYNC_MODE = 'aaaaaaaaaaaaaaaaaaaaaaa6';
const USER = 'bbbbbbbbbbbbbbbbbbbbbbb1';
const OTHER_USER = 'bbbbbbbbbbbbbbbbbbbbbbb2';
const BRAND = 'ddddddddddddddddddddddd1';
const THEIRS = 'ccccccccccccccccccccccc1';

const HASH = '4e0c918e77ad82380e0d53f0077e82db397095c4fac5b32ff9e9e3ff4af78a9a';
const OTHER_HASH = 'a'.repeat(64);

const SET: ImpactRefreshSet = {
  commissions: [{ Commission: '40%' }],
  partner_last_synced_at: SYNCED_AT,
  partner_last_sync_state: 'succeeded',
  partner_last_sync_error: null,
};

function receipt(over: Partial<ImpactMintReceipt> = {}): ImpactMintReceipt {
  return {
    userId: USER,
    offerId: 50251,
    merchantId: 778,
    destinationHash: HASH,
    deeplink: `https://impact.example/c/50251?subId1=${USER}`,
    destinationUrl: 'https://shop.example/item',
    ...over,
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

async function offerRow(
  h: ImpactContractHarness,
  id: string,
): Promise<Record<string, unknown>> {
  const row = (await h.offers()).find((item) => String(item._id) === id);
  if (!row) throw new Error(`missing offer ${id}`);
  return row;
}

/** Another network's twin and the manual-mode row share the `offer_id`s the cases use. */
function brandValue(h: ImpactContractHarness): string {
  return h.supportsNonHexBrandId === false ? BRAND : 'brand-1';
}

async function seedWorld(h: ImpactContractHarness): Promise<void> {
  await h.seedOffer({
    _id: MINE,
    source: 'impact',
    offer_id: 50251,
    offer_name: 'Mine',
    brand_id: brandValue(h),
    sync_mode: 'managed',
    fee_mode: 'manual',
    commission_store: 3,
    commissions: [{ Commission: '5%' }],
    tracking_link: 'https://impact.example/c/50251',
    allows_deep_linking: true,
    updatedAt: OLD_AT,
  });
  await h.seedOffer({
    _id: INVOLVE_TWIN,
    source: 'involve',
    offer_id: 50251,
    offer_name: 'Involve twin',
    sync_mode: 'managed',
    commissions: [{ Commission: '9%' }],
    tracking_link: 'https://involve.example/c/50251',
    updatedAt: OLD_AT,
  });
  await h.seedOffer({
    _id: OPTIMISE_TWIN,
    source: 'optimise',
    offer_id: 50251,
    offer_name: 'Optimise twin',
    commissions: [{ Commission: '8%' }],
    updatedAt: OLD_AT,
  });
  await h.seedOffer({
    _id: MANUAL,
    source: 'impact',
    offer_id: 50252,
    offer_name: 'Manual',
    sync_mode: 'manual',
    commissions: [{ Commission: '7%' }],
    tracking_link: 'https://impact.example/c/50252',
    updatedAt: OLD_AT,
  });
  await h.seedOffer({
    _id: OTHER_IMPACT,
    source: 'impact',
    offer_id: 50253,
    offer_name: 'Other impact',
    sync_mode: 'managed',
    commissions: [{ Commission: '10%' }],
    updatedAt: OLD_AT,
  });
}

export function describeImpactPortContract(
  name: string,
  harness: () => ImpactContractHarness,
): void {
  describe(`ImpactPort contract: ${name}`, () => {
    let h: ImpactContractHarness;
    let errorSpy: jest.SpyInstance;
    const feeEnv = process.env.PROGRAM_MANUAL_FEE_ENABLED;
    const logged = (): string[] =>
      errorSpy.mock.calls.map((call) => String(call[0]));

    beforeEach(async () => {
      delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
      errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      h = harness();
      await h.reset();
    });

    afterEach(() => {
      errorSpy.mockRestore();
    });

    afterAll(() => {
      if (feeEnv === undefined) delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
      else process.env.PROGRAM_MANUAL_FEE_ENABLED = feeEnv;
    });

    // manualFeePercent

    it('returns no fee percent while the switch is off, and reads nothing', async () => {
      await h.seedFee({ system: 12 });
      await expect(h.port().manualFeePercent()).resolves.toBeUndefined();
      await expect(
        h.broken('fee-read').manualFeePercent(),
      ).resolves.toBeUndefined();
      expect(logged()).toEqual([]);
    });

    it('returns the stored fee percent while the switch is on, and 30 when the row is missing', async () => {
      process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
      await h.seedFee({ system: 12 });
      await expect(h.port().manualFeePercent()).resolves.toBe(12);
      await h.reset();
      process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
      await expect(h.port().manualFeePercent()).resolves.toBe(30);
    });

    it('returns undefined and logs when the fee read fails', async () => {
      process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
      await h.seedFee({ system: 12 });
      await expect(
        h.broken('fee-read').manualFeePercent(),
      ).resolves.toBeUndefined();
      expect(logged()).toEqual([
        expect.stringContaining(
          'manual_fee_flag_skipped reason=fee_read_failed',
        ),
      ]);
    });

    it('returns undefined and logs when no fee model is wired', async () => {
      process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
      await h.seedFee({ system: 12 });
      await expect(
        h.absentFeePort().manualFeePercent(),
      ).resolves.toBeUndefined();
      expect(logged()).toEqual([
        'manual_fee_flag_skipped reason=no_fee_structure_model',
      ]);
    });

    // readStoredProgrammes

    it('reads the managed and unset-mode impact rows, and not the manual row or another network', async () => {
      await seedWorld(h);
      await h.seedOffer({
        _id: NO_SYNC_MODE,
        source: 'impact',
        offer_id: 50254,
        commissions: [{ Commission: '2%' }],
      });

      const rows = await h.port().readStoredProgrammes(2001);

      const byId = new Map(rows.map((row) => [row.offer_id, row]));
      expect([...byId.keys()].sort()).toEqual([50251, 50253, 50254]);
      expect(rows).toHaveLength(3);
      for (const row of rows)
        expectExactPortRow(row, ['offer_id', 'commissions']);
      expect(byId.get(50251)).toEqual({
        offer_id: 50251,
        commissions: [{ Commission: '5%' }],
      });
      expect(byId.get(50253)).toEqual({
        offer_id: 50253,
        commissions: [{ Commission: '10%' }],
      });
    });

    it('leaves a field out when the stored row lacks it', async () => {
      await h.seedOffer({ _id: MINE, source: 'impact', offer_id: 50251 });
      const rows = await h.port().readStoredProgrammes(2001);
      expect(rows).toEqual([{ offer_id: 50251 }]);
      expectExactPortRow(rows[0], ['offer_id']);
    });

    it('reads no more rows than the limit, so 2001 rows come back as 2001 and not 2002', async () => {
      await h.seedOffers(
        Array.from({ length: 2002 }, (_, index) => ({
          source: 'impact',
          offer_id: 60000 + index,
          commissions: [{ Commission: '1%' }],
        })),
      );
      const all = await h.port().readStoredProgrammes(2001);
      expect(all).toHaveLength(2001);
      await expect(h.port().readStoredProgrammes(5)).resolves.toHaveLength(5);
    });

    it('throws when the stored read fails', async () => {
      await seedWorld(h);
      await expect(
        h.broken('stored-read').readStoredProgrammes(2001),
      ).rejects.toThrow();
    });

    // manualFeeBefore

    it('reads nothing and answers null while the fee percent is undefined', async () => {
      await seedWorld(h);
      await expect(
        h.port().manualFeeBefore(50251, undefined),
      ).resolves.toBeNull();
      await expect(
        h.broken('before-read').manualFeeBefore(50251, undefined),
      ).resolves.toBeNull();
      expect(logged()).toEqual([]);
    });

    it('reads the impact programme with the fields the flag needs, and not its twins', async () => {
      await seedWorld(h);

      const row = await h.port().manualFeeBefore(50251, 30);

      expect(row).not.toBeNull();
      expect(plain(row)).toEqual({
        _id: MINE,
        brand_id: brandValue(h),
        source: 'impact',
        offer_id: 50251,
        fee_mode: 'manual',
        commission_store: 3,
        commissions: [{ Commission: '5%' }],
      });
    });

    it('answers null for a programme that is gone, another network only, or in manual sync mode', async () => {
      await seedWorld(h);
      await h.seedOffer({
        _id: 'aaaaaaaaaaaaaaaaaaaaaab1',
        source: 'involve',
        offer_id: 50299,
      });
      await expect(h.port().manualFeeBefore(50299, 30)).resolves.toBeNull();
      await expect(h.port().manualFeeBefore(40404, 30)).resolves.toBeNull();
      await expect(h.port().manualFeeBefore(50252, 30)).resolves.toBeNull();
    });

    it('answers null and logs when the before read fails', async () => {
      await seedWorld(h);
      await expect(
        h.broken('before-read').manualFeeBefore(50251, 30),
      ).resolves.toBeNull();
      expect(logged()).toEqual([
        expect.stringContaining(
          'manual_fee_flag_skipped reason=before_read_failed',
        ),
      ]);
    });

    // refreshProgramme

    it('sets exactly the given keys on the impact programme and leaves the others and updatedAt alone', async () => {
      await seedWorld(h);
      const mineBefore = (await offerRow(h, MINE)) as Record<string, unknown>;
      const involveBefore = await shot(() => h.offers(), INVOLVE_TWIN);
      const optimiseBefore = await shot(() => h.offers(), OPTIMISE_TWIN);
      const manualBefore = await shot(() => h.offers(), MANUAL);
      const otherBefore = await shot(() => h.offers(), OTHER_IMPACT);

      await expect(h.port().refreshProgramme(50251, SET)).resolves.toBe(
        'written',
      );

      const after = await offerRow(h, MINE);
      expect(after.commissions).toEqual([{ Commission: '40%' }]);
      expect(after.partner_last_synced_at).toEqual(SYNCED_AT);
      expect(after.partner_last_sync_state).toBe('succeeded');
      expect(after.partner_last_sync_error).toBeNull();
      // The keys the write does not name keep their values, and updatedAt
      // is the row's edit clock, not the refresh's (timestamps: false).
      for (const key of Object.keys(mineBefore)) {
        if (key in SET) continue;
        expect(plain(after[key])).toEqual(plain(mineBefore[key]));
      }
      expect(after.updatedAt).toEqual(OLD_AT);
      expect(after.fee_mode).toBe('manual');
      expect(after.commission_store).toBe(3);
      expect(after.tracking_link).toBe('https://impact.example/c/50251');
      expect(await shot(() => h.offers(), INVOLVE_TWIN)).toEqual(involveBefore);
      expect(await shot(() => h.offers(), OPTIMISE_TWIN)).toEqual(
        optimiseBefore,
      );
      expect(await shot(() => h.offers(), MANUAL)).toEqual(manualBefore);
      expect(await shot(() => h.offers(), OTHER_IMPACT)).toEqual(otherBefore);
    });

    it('answers unmatched for a manual-mode row and leaves it as it was', async () => {
      await seedWorld(h);
      const before = await shot(() => h.offers(), MANUAL);
      await expect(h.port().refreshProgramme(50252, SET)).resolves.toBe(
        'unmatched',
      );
      expect(await shot(() => h.offers(), MANUAL)).toEqual(before);
    });

    it('answers unmatched for a programme that is not stored, and inserts nothing', async () => {
      await seedWorld(h);
      const rowsBefore = (await h.offers()).length;
      await expect(h.port().refreshProgramme(40404, SET)).resolves.toBe(
        'unmatched',
      );
      expect(await h.offers()).toHaveLength(rowsBefore);
      const involveBefore = await shot(() => h.offers(), INVOLVE_TWIN);
      await h.seedOffer({
        _id: 'aaaaaaaaaaaaaaaaaaaaaab2',
        source: 'involve',
        offer_id: 50299,
      });
      await expect(h.port().refreshProgramme(50299, SET)).resolves.toBe(
        'unmatched',
      );
      expect(await h.offers()).toHaveLength(rowsBefore + 1);
      expect(await shot(() => h.offers(), INVOLVE_TWIN)).toEqual(involveBefore);
    });

    it('answers unchanged when the row already holds these values, and written when one differs', async () => {
      await h.seedOffer({
        _id: MINE,
        source: 'impact',
        offer_id: 50251,
        sync_mode: 'managed',
        commissions: [{ Commission: '40%' }],
        partner_last_synced_at: SYNCED_AT,
        partner_last_sync_state: 'succeeded',
        partner_last_sync_error: null,
        updatedAt: OLD_AT,
      });
      await expect(h.port().refreshProgramme(50251, SET)).resolves.toBe(
        'unchanged',
      );
      await expect(
        h.port().refreshProgramme(50251, {
          ...SET,
          partner_last_synced_at: new Date('2026-11-18T05:00:00.000Z'),
        }),
      ).resolves.toBe('written');
      expect((await offerRow(h, MINE)).updatedAt).toEqual(OLD_AT);
    });

    it('throws when the refresh write fails and leaves the row', async () => {
      await seedWorld(h);
      const before = await shot(() => h.offers(), MINE);
      await expect(
        h.broken('refresh').refreshProgramme(50251, SET),
      ).rejects.toThrow();
      expect(await shot(() => h.offers(), MINE)).toEqual(before);
    });

    // readOffer

    it('reads the impact offer with its link fields, not the twin of another network', async () => {
      await seedWorld(h);

      const row = await h.port().readOffer(50251);

      expectExactPortRow(row, [
        'tracking_link',
        'allows_deep_linking',
        'commissions',
      ]);
      expect(row).toEqual({
        tracking_link: 'https://impact.example/c/50251',
        allows_deep_linking: true,
        commissions: [{ Commission: '5%' }],
      });
    });

    it('leaves a field out when the stored offer lacks it, and answers null for no impact offer', async () => {
      await seedWorld(h);
      const manual = await h.port().readOffer(50252);
      expect(manual).toEqual({
        tracking_link: 'https://impact.example/c/50252',
        commissions: [{ Commission: '7%' }],
      });
      expectExactPortRow(manual, ['tracking_link', 'commissions']);
      await h.seedOffer({
        _id: 'aaaaaaaaaaaaaaaaaaaaaab3',
        source: 'involve',
        offer_id: 50299,
        tracking_link: 'https://involve.example/c/50299',
      });
      await expect(h.port().readOffer(50299)).resolves.toBeNull();
      await expect(h.port().readOffer(40404)).resolves.toBeNull();
    });

    it('throws when the offer read fails', async () => {
      await seedWorld(h);
      await expect(h.broken('offer-read').readOffer(50251)).rejects.toThrow();
    });

    // recordMintReceipt

    it('stores the first receipt as one row with one tap time', async () => {
      await h.seedLink({
        _id: THEIRS,
        source: 'impact',
        user_id: OTHER_USER,
        offer_id: 50251,
        merchant_id: 778,
        destination_hash: HASH,
        deeplink: 'https://impact.example/theirs',
        destination_url: 'https://shop.example/theirs',
        click_date: [OLD_AT],
      });
      const theirsBefore = await shot(() => h.links(), THEIRS);

      await expect(
        h.port().recordMintReceipt(receipt(), TAP_1),
      ).resolves.toBeUndefined();

      const mine = (await h.links()).filter(
        (row) => String(row.user_id) === USER,
      );
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({
        source: 'impact',
        offer_id: 50251,
        merchant_id: 778,
        destination_hash: HASH,
        deeplink: `https://impact.example/c/50251?subId1=${USER}`,
        destination_url: 'https://shop.example/item',
      });
      expect(mine[0].click_date).toEqual([TAP_1]);
      expect(await shot(() => h.links(), THEIRS)).toEqual(theirsBefore);
    });

    it('keeps one row for the same identity, overwrites its link and adds a tap time', async () => {
      await h.port().recordMintReceipt(receipt(), TAP_1);
      await h.port().recordMintReceipt(
        receipt({
          deeplink: 'https://impact.example/c/50251?second=1',
          destinationUrl: 'https://shop.example/second',
        }),
        TAP_2,
      );

      const rows = await h.links();
      expect(rows).toHaveLength(1);
      expect(rows[0].deeplink).toBe('https://impact.example/c/50251?second=1');
      expect(rows[0].destination_url).toBe('https://shop.example/second');
      expect(rows[0].click_date).toEqual([TAP_1, TAP_2]);
    });

    it('makes another row for another member, merchant, offer or destination', async () => {
      await h.port().recordMintReceipt(receipt(), TAP_1);
      await h.port().recordMintReceipt(receipt({ userId: OTHER_USER }), TAP_1);
      await h.port().recordMintReceipt(receipt({ merchantId: 779 }), TAP_1);
      await h.port().recordMintReceipt(receipt({ offerId: 50252 }), TAP_1);
      await h
        .port()
        .recordMintReceipt(receipt({ destinationHash: OTHER_HASH }), TAP_1);

      const rows = await h.links();
      expect(rows).toHaveLength(5);
      for (const row of rows) expect(row.click_date).toEqual([TAP_1]);
    });

    it("does not touch another network's receipt with the same identity", async () => {
      await h.seedLink({
        _id: THEIRS,
        source: 'involve',
        user_id: USER,
        offer_id: 50251,
        merchant_id: 778,
        destination_hash: HASH,
        deeplink: 'https://involve.example/theirs',
        click_date: [OLD_AT],
      });
      const before = await shot(() => h.links(), THEIRS);

      await h.port().recordMintReceipt(receipt(), TAP_1);

      expect(await h.links()).toHaveLength(2);
      expect(await shot(() => h.links(), THEIRS)).toEqual(before);
    });

    it('throws when the user id is not an object id and stores nothing', async () => {
      await expect(
        h.port().recordMintReceipt(receipt({ userId: 'not-a-user' }), TAP_1),
      ).rejects.toThrow();
      expect(await h.links()).toEqual([]);
    });

    it('throws when the receipt write fails and stores nothing', async () => {
      await h.seedLink({
        _id: THEIRS,
        source: 'impact',
        user_id: OTHER_USER,
        offer_id: 50251,
        merchant_id: 778,
        destination_hash: HASH,
        deeplink: 'https://impact.example/theirs',
        click_date: [OLD_AT],
      });
      const before = await shot(() => h.links(), THEIRS);
      await expect(
        h.broken('receipt').recordMintReceipt(receipt(), TAP_1),
      ).rejects.toThrow();
      expect(await h.links()).toHaveLength(1);
      expect(await shot(() => h.links(), THEIRS)).toEqual(before);
    });

    it('ends 20 receipts at once for one identity with one row and 20 tap times (needs the unique index affiliate_destination_identity_unique_v1)', async () => {
      const taps = Array.from(
        { length: 20 },
        (_, index) => new Date(TAP_1.getTime() + index * 1000),
      );

      await Promise.all(
        taps.map((tap) => h.port().recordMintReceipt(receipt(), tap)),
      );

      const rows = await h.links();
      expect(rows).toHaveLength(1);
      const stored = (rows[0].click_date as Date[]).map((date) =>
        date.getTime(),
      );
      expect(stored).toHaveLength(20);
      expect([...stored].sort((a, b) => a - b)).toEqual(
        taps.map((tap) => tap.getTime()),
      );
    });
  });
}
