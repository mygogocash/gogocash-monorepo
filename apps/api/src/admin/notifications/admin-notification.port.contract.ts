import { Types } from 'mongoose';

import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import type { AdminNotificationPort } from './admin-notification.port';

/**
 * The contract every `AdminNotificationPort` adapter keeps (#6402 Part 9).
 * The fake store runs it in CI (`admin-notification.port.contract.fake.spec.ts`);
 * a real replica set runs it with `npm run test:mongo`
 * (`admin-notification.port.contract.mongo.spec.ts`), which also pins what
 * only MongoDB has: the collection names and the repair of the legacy unique
 * index. Data is synthetic.
 *
 * Every filter clause has a decoy that differs from a wanted row in that
 * clause alone, every `$in` and `$or` branch has a row that matches through it
 * alone, every read pins its sort, its limit and the exact keys of its rows,
 * and every method throws on a store that is down.
 */
export interface AdminNotificationContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): AdminNotificationPort;
  /** Empties every store, and leaves the read marks' unique index as the schema declares it. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port. */
  store(kind: StoreKind, ...rows: Row[]): Promise<void>;
  /** Every read mark, read outside the port: its key, its admin and its read time only. */
  storedReads(): Promise<Row[]>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): AdminNotificationPort;
}

export type StoreKind =
  | 'withdrawals'
  | 'offers'
  | 'reservations'
  | 'conversions'
  | 'claims'
  | 'members'
  | 'reads';

type Row = Record<string, unknown>;

const at = (iso: string) => new Date(`2026-11-${iso}Z`);

/** A 24-hex id: a store's own prefix, then the row number. */
const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const withdrawalId = (n: number) => new Types.ObjectId(hexOf('6402a1', n));
const offerId = (n: number) => new Types.ObjectId(hexOf('6402b2', n));
const conversionId = (n: number) => new Types.ObjectId(hexOf('6402c3', n));
const claimId = (n: number) => new Types.ObjectId(hexOf('6402d4', n));
const memberId = (n: number) => new Types.ObjectId(hexOf('6402e5', n));
/** A reservation's id is the 64-hex digest of its identity, stored as text. */
const reservationId = (n: number) =>
  `${'0'.repeat(61)}${String(n).padStart(3, '0')}`;

const idsOf = (rows: Array<{ _id: string }>) => rows.map((row) => row._id);
const sorted = (values: readonly string[]) => [...values].sort();
const hex = (id: Types.ObjectId) => id.toHexString();

/** A pending withdrawal with every field the bell reads, and some it does not. */
function withdrawal(n: number, overrides: Row = {}): Row {
  return {
    _id: withdrawalId(n),
    user_id: memberId(n),
    status: 'pending',
    amount_net: 100 + n,
    currency: 'THB',
    method: 'bank',
    market: 'TH',
    createdAt: at(`10T0${n % 10}:00:00.000`),
    updatedAt: at('12T00:00:00.000'),
    ...overrides,
  };
}

function offer(n: number, overrides: Row = {}): Row {
  return {
    _id: offerId(n),
    offer_id: 8000 + n,
    status: 'pending_review',
    offer_name: `Stored Shop ${n}`,
    offer_name_display: `Synthetic Shop ${n}`,
    partner_display_name: `Synthetic Partner ${n}`,
    source: 'involve',
    countries_iso: ['TH'],
    createdAt: at(`10T0${n % 10}:00:00.000`),
    updatedAt: at('12T00:00:00.000'),
    ...overrides,
  };
}

function reservation(n: number, overrides: Row = {}): Row {
  return {
    _id: reservationId(n),
    status: 'provider_started',
    offer_id: 5000 + n,
    user_id: memberId(n),
    lease_expires_at: at(`10T0${n % 10}:00:00.000`),
    ...overrides,
  };
}

function conversion(n: number, overrides: Row = {}): Row {
  return {
    _id: conversionId(n),
    conversion_id: 700000 + n,
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    offer_name: `Synthetic Merchant ${n}`,
    user_id: memberId(n),
    datetime_conversion: at(`10T0${n % 10}:00:00.000`),
    ...overrides,
  };
}

function claim(n: number, overrides: Row = {}): Row {
  return {
    _id: claimId(n),
    status: 'pending',
    offer_name: `Synthetic Claim Shop ${n}`,
    user_id: memberId(n),
    createdAt: at(`10T0${n % 10}:00:00.000`),
    updatedAt: at('12T00:00:00.000'),
    ...overrides,
  };
}

function member(n: number, overrides: Row = {}): Row {
  return {
    _id: memberId(n),
    username: `synthetic-member-${n}`,
    email: `synthetic-${n}@example.invalid`,
    id_firebase: `synthetic-firebase-${n}`,
    ...overrides,
  };
}

const ME = 'admin-me';
const OTHER = 'admin-other';
const key = (n: number) => `w:${hexOf('6402a1', n)}`;
const readMark = (itemKey: string, admin: string, readAt: Date): Row => ({
  item_key: itemKey,
  read_by_admin_id: admin,
  read_at: readAt,
});
const T0 = at('14T00:00:00.000');
const T1 = at('15T05:00:00.000');

export function describeAdminNotificationPortContract(
  name: string,
  harness: () => AdminNotificationContractHarness,
): void {
  describe(`AdminNotificationPort contract: ${name}`, () => {
    let h: AdminNotificationContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('pendingWithdrawals', () => {
      it('answers no rows for an empty store', async () => {
        await expect(h.port().pendingWithdrawals('all', 10)).resolves.toEqual(
          [],
        );
      });

      it('answers the fields the bell reads and no other, the ids as text, as plain rows', async () => {
        await h.store('withdrawals', withdrawal(1));
        const rows = await h.port().pendingWithdrawals('all', 10);
        expect(rows).toHaveLength(1);
        expectExactPortRow(rows[0], [
          '_id',
          'user_id',
          'amount_net',
          'currency',
          'createdAt',
        ]);
        expect(rows[0]).toEqual({
          _id: hex(withdrawalId(1)),
          user_id: hex(memberId(1)),
          amount_net: 101,
          currency: 'THB',
          createdAt: at('10T01:00:00.000'),
        });
      });

      it('leaves out a field the withdrawal lacks, and a member id that is null or empty', async () => {
        await h.store(
          'withdrawals',
          { _id: withdrawalId(1), status: 'pending' },
          withdrawal(2, { user_id: null, currency: null }),
          withdrawal(3, { user_id: '' }),
        );
        const rows = await h.port().pendingWithdrawals('all', 10);
        const byId = new Map(rows.map((row) => [row._id, row]));
        expect(byId.get(hex(withdrawalId(1)))).toStrictEqual({
          _id: hex(withdrawalId(1)),
        });
        expectExactPortRow(byId.get(hex(withdrawalId(2))), [
          '_id',
          'amount_net',
          'currency',
          'createdAt',
        ]);
        expect(byId.get(hex(withdrawalId(2)))?.currency).toBeNull();
        expectExactPortRow(byId.get(hex(withdrawalId(3))), [
          '_id',
          'amount_net',
          'currency',
          'createdAt',
        ]);
      });

      it('excludes a withdrawal that differs only in its status', async () => {
        await h.store(
          'withdrawals',
          withdrawal(1),
          withdrawal(2, { status: 'paid' }),
          withdrawal(3, { status: 'awaiting_payout_details' }),
        );
        const rows = await h.port().pendingWithdrawals('all', 10);
        expect(idsOf(rows)).toEqual([hex(withdrawalId(1))]);
      });

      it('orders by createdAt, newest first, for rows stored out of order', async () => {
        await h.store(
          'withdrawals',
          withdrawal(2),
          withdrawal(4),
          withdrawal(1),
          withdrawal(3),
        );
        const rows = await h.port().pendingWithdrawals('all', 10);
        expect(idsOf(rows)).toEqual(
          [4, 3, 2, 1].map((n) => hex(withdrawalId(n))),
        );
      });

      it('answers at most the limit, the newest, and a newer decoy takes no place', async () => {
        await h.store(
          'withdrawals',
          withdrawal(1),
          withdrawal(2),
          withdrawal(3),
          withdrawal(9, { status: 'rejected' }),
        );
        const rows = await h.port().pendingWithdrawals('all', 2);
        expect(idsOf(rows)).toEqual([
          hex(withdrawalId(3)),
          hex(withdrawalId(2)),
        ]);
      });

      describe('in a set of markets', () => {
        beforeEach(async () => {
          await h.store(
            'withdrawals',
            withdrawal(1, { market: 'TH' }),
            withdrawal(2, { market: 'VN' }),
            withdrawal(3, { market: 'SG' }),
            // Stored before markets were recorded: no market at all.
            (() => {
              const { market: _omit, ...row } = withdrawal(4);
              return row;
            })(),
            withdrawal(5, { market: null }),
          );
        });

        it('reads every market for head office', async () => {
          const rows = await h.port().pendingWithdrawals('all', 10);
          expect(sorted(idsOf(rows))).toEqual(
            sorted([1, 2, 3, 4, 5].map((n) => hex(withdrawalId(n)))),
          );
        });

        it('reads the home market with the rows that have no market or a null one, each through its own branch', async () => {
          const rows = await h.port().pendingWithdrawals(['TH'], 10);
          expect(sorted(idsOf(rows))).toEqual(
            sorted([1, 4, 5].map((n) => hex(withdrawalId(n)))),
          );
        });

        it('reads only the named market when the home market is not in the set', async () => {
          const rows = await h.port().pendingWithdrawals(['VN'], 10);
          expect(idsOf(rows)).toEqual([hex(withdrawalId(2))]);
        });

        it('reads each named market', async () => {
          const rows = await h.port().pendingWithdrawals(['VN', 'SG'], 10);
          expect(sorted(idsOf(rows))).toEqual(
            sorted([2, 3].map((n) => hex(withdrawalId(n)))),
          );
        });

        it('reads nothing for an empty set', async () => {
          await expect(h.port().pendingWithdrawals([], 10)).resolves.toEqual(
            [],
          );
        });
      });
    });

    describe('pendingReviewOffers', () => {
      it('answers no rows for an empty store', async () => {
        await expect(h.port().pendingReviewOffers('all', 10)).resolves.toEqual(
          [],
        );
      });

      it('answers the fields the bell reads and no other, the id as text, as plain rows', async () => {
        await h.store('offers', offer(1));
        const rows = await h.port().pendingReviewOffers('all', 10);
        expect(rows).toHaveLength(1);
        expectExactPortRow(rows[0], [
          '_id',
          'offer_name',
          'offer_name_display',
          'partner_display_name',
          'source',
          'createdAt',
        ]);
        expect(rows[0]).toEqual({
          _id: hex(offerId(1)),
          offer_name: 'Stored Shop 1',
          offer_name_display: 'Synthetic Shop 1',
          partner_display_name: 'Synthetic Partner 1',
          source: 'involve',
          createdAt: at('10T01:00:00.000'),
        });
      });

      it('leaves out a field the offer lacks', async () => {
        await h.store('offers', { _id: offerId(1), status: 'pending_review' });
        await expect(
          h.port().pendingReviewOffers('all', 10),
        ).resolves.toStrictEqual([{ _id: hex(offerId(1)) }]);
      });

      it('excludes an offer that differs only in its status', async () => {
        await h.store(
          'offers',
          offer(1),
          offer(2, { status: 'live' }),
          offer(3, { status: 'rejected' }),
        );
        const rows = await h.port().pendingReviewOffers('all', 10);
        expect(idsOf(rows)).toEqual([hex(offerId(1))]);
      });

      it('orders by createdAt, newest first, and answers at most the limit', async () => {
        await h.store('offers', offer(2), offer(3), offer(1));
        const all = await h.port().pendingReviewOffers('all', 10);
        expect(idsOf(all)).toEqual([3, 2, 1].map((n) => hex(offerId(n))));
        const two = await h.port().pendingReviewOffers('all', 2);
        expect(idsOf(two)).toEqual([3, 2].map((n) => hex(offerId(n))));
      });

      describe('in a set of markets', () => {
        beforeEach(async () => {
          await h.store(
            'offers',
            offer(1, { countries_iso: ['TH'] }),
            // Global through the flag alone: its tokens name another market.
            offer(2, { countries_iso: ['SG'], is_global: true }),
            offer(3, { countries_iso: ['INTERNATIONAL'] }),
            offer(4, { countries_iso: ['GLOBAL'] }),
            offer(5, { countries_iso: ['SG'] }),
            offer(6, { countries_iso: ['SG'], is_global: false }),
            offer(7, { countries_iso: ['VN', 'TH'] }),
          );
        });

        it('reads every offer for head office', async () => {
          const rows = await h.port().pendingReviewOffers('all', 10);
          expect(rows).toHaveLength(7);
        });

        it('reads an offer of the market, a global one, an international one and a GLOBAL-token one, each through its own branch', async () => {
          const rows = await h.port().pendingReviewOffers(['TH'], 10);
          expect(sorted(idsOf(rows))).toEqual(
            sorted([1, 2, 3, 4, 7].map((n) => hex(offerId(n)))),
          );
        });

        it('reads an offer that holds one of several named markets', async () => {
          const rows = await h.port().pendingReviewOffers(['VN'], 10);
          expect(sorted(idsOf(rows))).toEqual(
            sorted([2, 3, 4, 7].map((n) => hex(offerId(n)))),
          );
        });

        it('reads nothing for an empty set', async () => {
          await expect(h.port().pendingReviewOffers([], 10)).resolves.toEqual(
            [],
          );
        });
      });
    });

    describe('stuckReservations', () => {
      it('answers no rows for an empty store', async () => {
        await expect(h.port().stuckReservations(10)).resolves.toEqual([]);
      });

      it('answers the fields the bell reads and no other, the digest id as stored, as plain rows', async () => {
        await h.store('reservations', reservation(1));
        const rows = await h.port().stuckReservations(10);
        expect(rows).toHaveLength(1);
        expectExactPortRow(rows[0], ['_id', 'offer_id', 'lease_expires_at']);
        expect(rows[0]).toEqual({
          _id: reservationId(1),
          offer_id: 5001,
          lease_expires_at: at('10T01:00:00.000'),
        });
      });

      it('leaves out a field the reservation lacks', async () => {
        await h.store('reservations', {
          _id: reservationId(1),
          status: 'provider_started',
        });
        await expect(h.port().stuckReservations(10)).resolves.toStrictEqual([
          { _id: reservationId(1) },
        ]);
      });

      it('excludes a reservation that differs only in its status', async () => {
        await h.store(
          'reservations',
          reservation(1),
          reservation(2, { status: 'provider_succeeded' }),
          reservation(3, { status: 'reserved' }),
        );
        const rows = await h.port().stuckReservations(10);
        expect(idsOf(rows)).toEqual([reservationId(1)]);
      });

      it('orders by lease_expires_at, earliest first, and answers at most the limit', async () => {
        await h.store(
          'reservations',
          reservation(2),
          reservation(3),
          reservation(1),
        );
        const all = await h.port().stuckReservations(10);
        expect(idsOf(all)).toEqual([1, 2, 3].map(reservationId));
        const two = await h.port().stuckReservations(2);
        expect(idsOf(two)).toEqual([1, 2].map(reservationId));
      });
    });

    describe('onHoldConversions', () => {
      it('answers no rows for an empty store', async () => {
        await expect(h.port().onHoldConversions(10)).resolves.toEqual([]);
      });

      it('answers the fields the bell reads and no other, the id as text, as plain rows', async () => {
        await h.store('conversions', conversion(1));
        const rows = await h.port().onHoldConversions(10);
        expect(rows).toHaveLength(1);
        expectExactPortRow(rows[0], [
          '_id',
          'conversion_id',
          'offer_name',
          'datetime_conversion',
        ]);
        expect(rows[0]).toEqual({
          _id: hex(conversionId(1)),
          conversion_id: 700001,
          offer_name: 'Synthetic Merchant 1',
          datetime_conversion: at('10T01:00:00.000'),
        });
      });

      it('keeps a conversion id stored as text as text, and leaves out a field the conversion lacks', async () => {
        await h.store(
          'conversions',
          conversion(1, { conversion_id: '700001' }),
          {
            _id: conversionId(2),
            conversion_status: 'quarantined',
            flag_reason: 'unmatched_attribution',
          },
        );
        const rows = await h.port().onHoldConversions(10);
        const byId = new Map(rows.map((row) => [row._id, row]));
        expect(byId.get(hex(conversionId(1)))?.conversion_id).toBe('700001');
        expect(byId.get(hex(conversionId(2)))).toStrictEqual({
          _id: hex(conversionId(2)),
        });
      });

      it('excludes a conversion that differs only in its status, and one that differs only in its freeze reason', async () => {
        await h.store(
          'conversions',
          conversion(1),
          conversion(2, { conversion_status: 'approved' }),
          conversion(3, { flag_reason: 'duplicate_order' }),
          (() => {
            const { flag_reason: _omit, ...row } = conversion(4);
            return row;
          })(),
        );
        const rows = await h.port().onHoldConversions(10);
        expect(idsOf(rows)).toEqual([hex(conversionId(1))]);
      });

      it('orders by datetime_conversion, newest first, and answers at most the limit', async () => {
        await h.store(
          'conversions',
          conversion(2),
          conversion(3),
          conversion(1),
        );
        const all = await h.port().onHoldConversions(10);
        expect(idsOf(all)).toEqual([3, 2, 1].map((n) => hex(conversionId(n))));
        const two = await h.port().onHoldConversions(2);
        expect(idsOf(two)).toEqual([3, 2].map((n) => hex(conversionId(n))));
      });
    });

    describe('openMissingOrderClaims', () => {
      it('answers no rows for an empty store', async () => {
        await expect(h.port().openMissingOrderClaims(10)).resolves.toEqual([]);
      });

      it('answers the fields the bell reads and no other, the id as text, as plain rows', async () => {
        await h.store('claims', claim(1));
        const rows = await h.port().openMissingOrderClaims(10);
        expect(rows).toHaveLength(1);
        expectExactPortRow(rows[0], [
          '_id',
          'offer_name',
          'status',
          'createdAt',
        ]);
        expect(rows[0]).toEqual({
          _id: hex(claimId(1)),
          offer_name: 'Synthetic Claim Shop 1',
          status: 'pending',
          createdAt: at('10T01:00:00.000'),
        });
      });

      it('leaves out a field the claim lacks', async () => {
        await h.store('claims', { _id: claimId(1), status: 'under_review' });
        await expect(
          h.port().openMissingOrderClaims(10),
        ).resolves.toStrictEqual([
          { _id: hex(claimId(1)), status: 'under_review' },
        ]);
      });

      it('reads a pending claim and a claim under review, each through its own branch, and no finished claim', async () => {
        await h.store(
          'claims',
          claim(1, { status: 'pending' }),
          claim(2, { status: 'under_review' }),
          claim(3, { status: 'approved' }),
          claim(4, { status: 'rejected' }),
        );
        const rows = await h.port().openMissingOrderClaims(10);
        expect(idsOf(rows)).toEqual([2, 1].map((n) => hex(claimId(n))));
      });

      it('orders by createdAt, newest first, and answers at most the limit', async () => {
        await h.store('claims', claim(2), claim(3), claim(1));
        const all = await h.port().openMissingOrderClaims(10);
        expect(idsOf(all)).toEqual([3, 2, 1].map((n) => hex(claimId(n))));
        const two = await h.port().openMissingOrderClaims(2);
        expect(idsOf(two)).toEqual([3, 2].map((n) => hex(claimId(n))));
      });
    });

    describe('memberNames', () => {
      it('answers each asked member that is stored, the id as text and the name as stored, as plain rows', async () => {
        await h.store(
          'members',
          member(1),
          member(2, { username: '  Padded Name  ' }),
          member(3),
        );
        const rows = await h
          .port()
          .memberNames([hex(memberId(1)), hex(memberId(2)), hex(memberId(9))]);
        for (const row of rows) expectExactPortRow(row, ['_id', 'username']);
        expect([...rows].sort((a, b) => a._id.localeCompare(b._id))).toEqual([
          { _id: hex(memberId(1)), username: 'synthetic-member-1' },
          { _id: hex(memberId(2)), username: '  Padded Name  ' },
        ]);
      });

      it('leaves out a name the member lacks', async () => {
        await h.store('members', {
          _id: memberId(1),
          email: 'x@example.invalid',
        });
        const rows = await h.port().memberNames([hex(memberId(1))]);
        expect(rows).toStrictEqual([{ _id: hex(memberId(1)) }]);
        expectPlainRow(rows);
      });

      it('fails a read whose id is not an id', async () => {
        await h.store('members', member(1));
        await expect(h.port().memberNames(['not-an-id'])).rejects.toThrow();
      });
    });

    describe('readItemKeys', () => {
      it('answers no keys when this admin marked none', async () => {
        await expect(
          h.port().readItemKeys([key(1), key(2)], ME),
        ).resolves.toEqual([]);
      });

      it('answers each asked key this admin marked, each through its own branch, and no other', async () => {
        await h.store(
          'reads',
          readMark(key(1), ME, T0),
          readMark(key(2), ME, T0),
          // This admin's mark on a key not asked.
          readMark(key(3), ME, T0),
          // Another admin's mark on an asked key this admin never marked.
          readMark(key(4), OTHER, T0),
          // Another admin's mark on an asked key this admin marked too.
          readMark(key(1), OTHER, T0),
        );
        const keys = await h
          .port()
          .readItemKeys([key(1), key(2), key(4), key(5)], ME);
        expect(sorted(keys)).toEqual([key(1), key(2)]);
      });
    });

    describe('markRead', () => {
      it('adds one mark per new key for this admin, with the read time, and counts them', async () => {
        await expect(
          h.port().markRead([key(1), key(2)], ME, T1),
        ).resolves.toEqual({ outcome: 'marked', inserted: 2 });
        const stored = await h.storedReads();
        expect(
          [...stored].sort((a, b) =>
            String(a.item_key).localeCompare(String(b.item_key)),
          ),
        ).toEqual([readMark(key(1), ME, T1), readMark(key(2), ME, T1)]);
      });

      it('keeps a mark this admin already has, with its first read time, and does not count it', async () => {
        await h.store('reads', readMark(key(1), ME, T0));
        await expect(
          h.port().markRead([key(1), key(2)], ME, T1),
        ).resolves.toEqual({ outcome: 'marked', inserted: 1 });
        const stored = await h.storedReads();
        expect(stored).toHaveLength(2);
        expect(stored).toEqual(
          expect.arrayContaining([
            readMark(key(1), ME, T0),
            readMark(key(2), ME, T1),
          ]),
        );
      });

      it("never changes another admin's mark on the key, and adds this admin's own", async () => {
        await h.store('reads', readMark(key(1), OTHER, T0));
        await expect(h.port().markRead([key(1)], ME, T1)).resolves.toEqual({
          outcome: 'marked',
          inserted: 1,
        });
        const stored = await h.storedReads();
        expect(stored).toHaveLength(2);
        expect(stored).toEqual(
          expect.arrayContaining([
            readMark(key(1), OTHER, T0),
            readMark(key(1), ME, T1),
          ]),
        );
      });

      it('leaves one mark when two marks of one new key race, and counts it once', async () => {
        const results = await Promise.all([
          h.port().markRead([key(1)], ME, T1),
          h.port().markRead([key(1)], ME, T1),
        ]);
        for (const result of results) expect(result.outcome).toBe('marked');
        expect(results.reduce((sum, result) => sum + result.inserted, 0)).toBe(
          1,
        );
        expect(await h.storedReads()).toEqual([readMark(key(1), ME, T1)]);
      });
    });

    describe('ensureReadIndex', () => {
      it('answers ready on a store that keeps one mark per admin and item, and changes nothing', async () => {
        await h.store('reads', readMark(key(1), OTHER, T0));
        await expect(h.port().ensureReadIndex()).resolves.toBe('ready');
        expect(await h.storedReads()).toEqual([readMark(key(1), OTHER, T0)]);
      });

      it('leaves a store on which two admins each mark one key, and one admin marks it once', async () => {
        await h.port().ensureReadIndex();
        await h.port().markRead([key(1)], OTHER, T0);
        await expect(h.port().markRead([key(1)], ME, T1)).resolves.toEqual({
          outcome: 'marked',
          inserted: 1,
        });
        await expect(h.port().markRead([key(1)], ME, T1)).resolves.toEqual({
          outcome: 'marked',
          inserted: 0,
        });
        expect(await h.storedReads()).toHaveLength(2);
      });
    });

    describe('a database failure', () => {
      it('makes every read throw, never an empty answer', async () => {
        const broken = h.brokenPort();
        await expect(broken.pendingWithdrawals('all', 10)).rejects.toThrow();
        await expect(broken.pendingWithdrawals(['TH'], 10)).rejects.toThrow();
        await expect(broken.pendingReviewOffers('all', 10)).rejects.toThrow();
        await expect(broken.pendingReviewOffers(['TH'], 10)).rejects.toThrow();
        await expect(broken.stuckReservations(10)).rejects.toThrow();
        await expect(broken.onHoldConversions(10)).rejects.toThrow();
        await expect(broken.openMissingOrderClaims(10)).rejects.toThrow();
        await expect(broken.memberNames([hex(memberId(1))])).rejects.toThrow();
        await expect(broken.readItemKeys([key(1)], ME)).rejects.toThrow();
      });

      it('makes a mark throw, never a count or a repair outcome', async () => {
        await expect(
          h.brokenPort().markRead([key(1)], ME, T1),
        ).rejects.toThrow();
      });

      it('makes the index check throw, never ready', async () => {
        await expect(h.brokenPort().ensureReadIndex()).rejects.toThrow();
      });
    });
  });
}
