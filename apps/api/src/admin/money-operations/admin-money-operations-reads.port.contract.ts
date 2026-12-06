import { Types } from 'mongoose';

import { ORDER_NUMBER_KEY_FIELDS } from 'src/admin/rewards/compensation-order';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { AdminMoneyOperationsPort } from './admin-money-operations.port';
import { idOf, type SeedRow } from './admin-money-operations.port.contract';

/**
 * #6405 Part 4b: what every `AdminMoneyOperationsPort` adapter keeps for the
 * conversion and missing-order claim reads, written against the port only.
 * `admin-money-operations.port.contract.fake.spec.ts` runs it in CI on the
 * MongoDB adapter over in-memory models, and
 * `admin-money-operations.port.contract.mongo.spec.ts` on a real replica set.
 *
 * Seeds carry ids as 24 hex digits (`id`), stored as the store's own id.
 * An answered row is compared with each id read back as hex.
 */
export type AdminMoneyOperationsReadsHarness = {
  port(): AdminMoneyOperationsPort;
  /** A port whose store fails every read. */
  brokenPort(): AdminMoneyOperationsPort;
  /** Empties every collection. */
  reset(): Promise<void>;
  seedConversions(rows: readonly SeedRow[]): Promise<void>;
  seedClaims(rows: readonly SeedRow[]): Promise<void>;
  /** A port over the same claims whose claim read takes `msPerRow` per row. */
  slowClaimsPort(msPerRow: number): Promise<AdminMoneyOperationsPort>;
  /** The store's own "the read passed its time limit". */
  isTimeLimit(error: unknown): boolean;
};

const MINUTE = 60_000;
const T0 = new Date('2026-11-20T03:00:00.000Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * MINUTE);

const HELD = 'quarantined';
const REASON_A = 'unmatched_attribution';
const REASON_B = 'predates_mint';
const REASON_C = 'unconfirmed_first_approval';
const UNCLAIMED_REASON = 'unattributed_manual_link';

/** The held list's fields (`findHeldConversions`). */
const HELD_FIELDS = [
  'conversion_id',
  'offer_id',
  'offer_name',
  'user_id',
  'aff_sub1',
  'payout',
  'conversion_status',
  'sale_amount',
  'currency',
  'market',
  'flag_reason',
  'ingest_fx_pending',
  'createdAt',
  'datetime_conversion',
  'hold_release',
  'hold_keep',
  'raw',
  'merchant_id',
  'source',
] as const;

/** The claim fields (`findOpenClaims`). */
const CLAIM_FIELDS = [
  'user_id',
  'order_id',
  'orderId',
  'status',
  'offer_snapshot',
  'createdAt',
] as const;

/** A conversion with every field the reads name, and two they never read. */
function conversion(n: number, fields: Record<string, unknown> = {}): SeedRow {
  return {
    id: idOf(n),
    conversion_id: n,
    provider_conversion_id: `P-${n}`,
    offer_id: 900,
    offer_name: 'Shop One',
    user_id: `user-${n}`,
    aff_sub1: `aff-${n}`,
    payout: 12.5,
    sale_amount: 250,
    currency: 'THB',
    market: 'TH',
    conversion_status: HELD,
    flag_reason: REASON_A,
    ingest_fx_pending: false,
    createdAt: at(n),
    datetime_conversion: at(n),
    hold_release: { at: at(n) },
    hold_keep: { note: 'kept' },
    raw: { original_conversion_status: 'approved', partner_note: 'unread' },
    merchant_id: `m-${n}`,
    source: 'involve',
    adv_sub1: `ORD-${n}`,
    adv_sub2: 'booking',
    quest_payout_key: `qp-${n}`,
    // Two fields no read names.
    email_hint: 'never read',
    updatedAt: at(n),
    ...fields,
  };
}

function claim(n: number, fields: Record<string, unknown> = {}): SeedRow {
  return {
    id: idOf(n),
    user_id: new Types.ObjectId(idOf(500 + n)),
    order_id: `ORD-${n}`,
    orderId: `ORD-${n}`,
    status: 'pending',
    offer_snapshot: { name: 'Shop One' },
    createdAt: at(n),
    // A field the read does not name.
    remarks: 'never read',
    ...fields,
  };
}

/** A row with each ObjectId as hex. */
function hex(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.map(hex);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, hex(item)]),
    );
  }
  return value;
}

/** A seed as the store answers it: `id` is `_id`, each id as hex. */
function asAnswered(
  { id, ...fields }: SeedRow,
  keys?: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = { _id: id };
  for (const [key, value] of Object.entries(fields)) {
    if (!keys || keys.includes(key)) out[key] = hex(value);
  }
  return out;
}

/** The seed without one of its fields. */
function omit(row: SeedRow, key: string): SeedRow {
  return Object.fromEntries(
    Object.entries(row).filter(([field]) => field !== key),
  ) as SeedRow;
}

const idsOf = (rows: readonly Record<string, unknown>[]) =>
  rows.map((row) => row.conversion_id);

export function describeAdminMoneyOperationsReadsContract(
  name: string,
  makeHarness: () => AdminMoneyOperationsReadsHarness,
): void {
  describe(`AdminMoneyOperationsPort conversion and claim reads contract (${name}, #6405 Part 4b)`, () => {
    let harness: AdminMoneyOperationsReadsHarness;
    let port: AdminMoneyOperationsPort;

    beforeEach(async () => {
      harness = makeHarness();
      await harness.reset();
      port = harness.port();
    });

    describe('findHeldConversions', () => {
      beforeEach(async () => {
        await harness.seedConversions([
          conversion(1, { createdAt: at(30) }),
          conversion(2, { flag_reason: REASON_B, createdAt: at(10) }),
          conversion(3, { flag_reason: REASON_C, createdAt: at(0) }),
          conversion(4, { conversion_status: 'approved', createdAt: at(0) }),
          conversion(5, { createdAt: at(20) }),
        ]);
      });

      it('answers the held rows with a listed reason, oldest first, with the held fields only', async () => {
        const rows = await port.findHeldConversions([REASON_A, REASON_B], 10);
        expectPlainRow(rows);
        expect(idsOf(rows)).toEqual([2, 5, 1]);
        expect(hex(rows[1])).toEqual(
          asAnswered(conversion(5, { createdAt: at(20) }), HELD_FIELDS),
        );
      });

      it('answers at most `limit` rows, the oldest', async () => {
        const rows = await port.findHeldConversions([REASON_A, REASON_B], 2);
        expect(idsOf(rows)).toEqual([2, 5]);
      });

      it('rejects on a failing store instead of answering no rows', async () => {
        await expect(
          harness.brokenPort().findHeldConversions([REASON_A], 10),
        ).rejects.toThrow();
      });
    });

    describe('findHeldConversionPage', () => {
      beforeEach(async () => {
        // Stored out of id order, so only the id breaks the createdAt tie.
        await harness.seedConversions([
          conversion(13, { flag_reason: UNCLAIMED_REASON, createdAt: at(1) }),
          conversion(12, { flag_reason: UNCLAIMED_REASON, createdAt: at(1) }),
          conversion(11, { flag_reason: UNCLAIMED_REASON, createdAt: at(2) }),
          conversion(14, { flag_reason: UNCLAIMED_REASON, createdAt: at(3) }),
          conversion(15, { flag_reason: REASON_A, createdAt: at(0) }),
          conversion(16, {
            flag_reason: UNCLAIMED_REASON,
            conversion_status: 'pending',
            createdAt: at(0),
          }),
        ]);
      });

      it('answers one page by createdAt then id, and how many match in all', async () => {
        const first = await port.findHeldConversionPage(UNCLAIMED_REASON, {
          skip: 0,
          limit: 3,
        });
        expectPlainRow(first.rows);
        expect(idsOf(first.rows)).toEqual([12, 13, 11]);
        expect(first.total).toBe(4);
        const second = await port.findHeldConversionPage(UNCLAIMED_REASON, {
          skip: 1,
          limit: 2,
        });
        expect(idsOf(second.rows)).toEqual([13, 11]);
        expect(second.total).toBe(4);
      });

      it('answers the Unclaimed fields only: one field of raw, every order-number key, no member', async () => {
        const { rows } = await port.findHeldConversionPage(UNCLAIMED_REASON, {
          skip: 3,
          limit: 1,
        });
        const seeded = conversion(14, {
          flag_reason: UNCLAIMED_REASON,
          createdAt: at(3),
        });
        expect(hex(rows[0])).toEqual({
          ...asAnswered(seeded, [
            'conversion_id',
            'source',
            'offer_id',
            'offer_name',
            'market',
            'payout',
            'sale_amount',
            'currency',
            'datetime_conversion',
            'ingest_fx_pending',
            'createdAt',
            ...ORDER_NUMBER_KEY_FIELDS,
          ]),
          raw: { original_conversion_status: 'approved' },
        });
      });

      it('answers no rows past the end, with the total still counted', async () => {
        await expect(
          port.findHeldConversionPage(UNCLAIMED_REASON, { skip: 4, limit: 3 }),
        ).resolves.toEqual({ rows: [], total: 4 });
        await expect(
          port.findHeldConversionPage('no_such_reason', { skip: 0, limit: 3 }),
        ).resolves.toEqual({ rows: [], total: 0 });
      });

      it('rejects on a failing store instead of answering an empty page', async () => {
        await expect(
          harness
            .brokenPort()
            .findHeldConversionPage(UNCLAIMED_REASON, { skip: 0, limit: 3 }),
        ).rejects.toThrow();
      });
    });

    describe('findOpenClaims', () => {
      beforeEach(async () => {
        await harness.seedClaims([
          claim(1),
          claim(2, { status: 'rejected' }),
          claim(3, { status: 'approved' }),
          omit(claim(4), 'status'),
        ]);
      });

      it('answers every claim that is not rejected, one with no status too, with the claim fields only', async () => {
        const rows = await port.findOpenClaims(10, 60_000);
        expectPlainRow(rows);
        const answered = rows
          .map((row) => hex(row) as Record<string, unknown>)
          .sort((a, b) => String(a._id).localeCompare(String(b._id)));
        expect(answered).toEqual([
          asAnswered(claim(1), CLAIM_FIELDS),
          asAnswered(claim(3, { status: 'approved' }), CLAIM_FIELDS),
          asAnswered(omit(claim(4), 'status'), CLAIM_FIELDS),
        ]);
      });

      it('answers at most `limit` claims', async () => {
        expect(await port.findOpenClaims(2, 60_000)).toHaveLength(2);
      });

      it('gives up and rejects once the read has run for `maxTimeMs`', async () => {
        const slow = await harness.slowClaimsPort(100);
        const outcome = await slow.findOpenClaims(10, 50).then(
          () => 'answered',
          (error: unknown) => error,
        );
        expect(harness.isTimeLimit(outcome)).toBe(true);
      });

      it('rejects on a failing store instead of answering no claims', async () => {
        await expect(
          harness.brokenPort().findOpenClaims(10, 60_000),
        ).rejects.toThrow();
      });
    });

    describe('findInvolveConversionOrderKeys', () => {
      beforeEach(async () => {
        await harness.seedConversions([
          conversion(21),
          omit(conversion(22), 'source'),
          conversion(23, { source: null }),
          conversion(24, { source: 'optimise' }),
        ]);
      });

      it('answers the order-number keys of an Involve row, of one with no source and of one with a null source', async () => {
        const row = await port.findInvolveConversionOrderKeys('21');
        expectPlainRow(row);
        expect(hex(row)).toEqual(
          asAnswered(conversion(21), ORDER_NUMBER_KEY_FIELDS),
        );
        expect(
          (await port.findInvolveConversionOrderKeys('22'))?.conversion_id,
        ).toBe(22);
        expect(
          (await port.findInvolveConversionOrderKeys('23'))?.conversion_id,
        ).toBe(23);
      });

      it('answers null for a row of another source, and for an id it does not hold', async () => {
        await expect(port.findInvolveConversionOrderKeys('24')).resolves.toBe(
          null,
        );
        await expect(port.findInvolveConversionOrderKeys('99')).resolves.toBe(
          null,
        );
      });

      it('rejects a conversion_id that is not a number', async () => {
        await expect(
          port.findInvolveConversionOrderKeys('not-a-number'),
        ).rejects.toThrow();
      });

      it('rejects on a failing store instead of answering null', async () => {
        await expect(
          harness.brokenPort().findInvolveConversionOrderKeys('21'),
        ).rejects.toThrow();
      });
    });

    describe('findInvolveConversionStatus', () => {
      beforeEach(async () => {
        await harness.seedConversions([
          conversion(31, { conversion_status: 'pending' }),
          omit(conversion(32, { conversion_status: 'approved' }), 'source'),
          conversion(33, { source: 'accesstrade' }),
        ]);
      });

      it('answers the status alone, with no id, of an Involve row or one with no source', async () => {
        const row = await port.findInvolveConversionStatus(31);
        expectPlainRow(row);
        expect(row).toEqual({ conversion_status: 'pending' });
        await expect(port.findInvolveConversionStatus(32)).resolves.toEqual({
          conversion_status: 'approved',
        });
      });

      it('answers null for a row of another source, and for an id it does not hold', async () => {
        await expect(port.findInvolveConversionStatus(33)).resolves.toBe(null);
        await expect(port.findInvolveConversionStatus(99)).resolves.toBe(null);
      });

      it('rejects on a failing store instead of answering null', async () => {
        await expect(
          harness.brokenPort().findInvolveConversionStatus(31),
        ).rejects.toThrow();
      });
    });

    describe('countConversionsMadeBetween', () => {
      const from = at(100);
      const to = at(200);
      const made = (n: number, when: Date, fields: Record<string, unknown>) =>
        conversion(n, { datetime_conversion: when, ...fields });

      beforeEach(async () => {
        await harness.seedConversions([
          made(41, from, { source: 'optimise' }),
          made(42, to, { source: 'optimise' }),
          made(43, at(150), { source: 'optimise', offer_id: 901 }),
          made(44, new Date(from.getTime() - 1), { source: 'optimise' }),
          made(45, new Date(to.getTime() + 1), { source: 'optimise' }),
          made(46, at(150), { source: 'involve' }),
        ]);
      });

      it('counts the rows of the source made from `from` to `to`, both ends included', async () => {
        await expect(
          port.countConversionsMadeBetween({ source: 'optimise', from, to }),
        ).resolves.toBe(3);
      });

      it('counts only the offer given, when one is', async () => {
        await expect(
          port.countConversionsMadeBetween({
            source: 'optimise',
            from,
            to,
            offerId: 901,
          }),
        ).resolves.toBe(1);
        await expect(
          port.countConversionsMadeBetween({
            source: 'optimise',
            from,
            to,
            offerId: 900,
          }),
        ).resolves.toBe(2);
      });

      it('rejects on a failing store instead of answering zero', async () => {
        await expect(
          harness
            .brokenPort()
            .countConversionsMadeBetween({ source: 'optimise', from, to }),
        ).rejects.toThrow();
      });
    });

    describe('findConversion', () => {
      beforeEach(async () => {
        await harness.seedConversions([
          conversion(51),
          conversion(52, { source: 'optimise' }),
        ]);
      });

      it('answers the row with every stored field, as a plain row, whatever its source', async () => {
        const row = await port.findConversion('51');
        expectPlainRow(row);
        expect(hex(row)).toEqual(asAnswered(conversion(51)));
        expect((await port.findConversion('52'))?.source).toBe('optimise');
      });

      it('answers null for a conversion_id it does not hold', async () => {
        await expect(port.findConversion('99')).resolves.toBe(null);
      });

      it('rejects a conversion_id that is not a number', async () => {
        await expect(port.findConversion('not-a-number')).rejects.toThrow();
      });

      it('rejects on a failing store instead of answering null', async () => {
        await expect(
          harness.brokenPort().findConversion('51'),
        ).rejects.toThrow();
      });
    });
  });
}
