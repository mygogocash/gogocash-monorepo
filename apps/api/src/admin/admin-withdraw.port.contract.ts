import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { AdminWithdrawPort, WithdrawFilter } from './admin-withdraw.port';

/**
 * The contract every `AdminWithdrawPort` adapter keeps (#6405 Part 32d, the
 * withdrawal list and summary reads). In CI the real MongoDB adapter runs it
 * over in-memory models (`admin-withdraw.port.contract.fake.spec.ts`); a
 * real replica set runs it with `npm run test:mongo`
 * (`admin-withdraw.port.contract.mongo.spec.ts`). Data is synthetic.
 *
 * - Every filter case stores a decoy for each predicate: a row that matches
 *   all of the filter but that one clause, so a dropped clause lets the
 *   decoy in.
 * - Only the page is sorted. Every other list is compared by id, since
 *   MongoDB promises no order without a sort.
 * - The page reads through the schema: a stored text where the schema says
 *   number reads as the number, a path the row lacks reads as the schema's
 *   default, and `user_id` is the populated member. The lean reads answer
 *   each value as stored (the same text stays a text, no default).
 * - The two fields the withdrawal schema hides from every default read
 *   (`return_reason`, `return_evidence_file`) are stored on the rows of every
 *   read: the page answers them because it opts in, and no other read does.
 * - Every method rejects on a store that is down, with the store's own
 *   failure (`isStoreFailure`), and none throws at once.
 */
export interface AdminWithdrawContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): AdminWithdrawPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in the order given. */
  store(kind: AdminWithdrawStore, ...rows: Row[]): Promise<void>;
  /**
   * A stored withdrawal as the withdrawal schema reads it back: the
   * schema's defaults for the paths the row lacks, each value cast to its
   * path's type, every stored field kept.
   */
  asRead(row: Row): Row;
  /** A port whose database fails every read. */
  brokenPort(): AdminWithdrawPort;
  /** True for the failure the broken port's store throws, as it threw it. */
  isStoreFailure(error: unknown): boolean;
}

export type AdminWithdrawStore = 'withdraws' | 'users';

type Row = Record<string, unknown>;

const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const oid = (hex: string) => new Types.ObjectId(hex);
const memberId = (n: number) => oid(hexOf('6405d2b', n));
const withdrawId = (n: number) => oid(hexOf('6405d2c', n));

/** A clock-free base for every stored date: 1 Dec 2026 12:00 in Bangkok. */
const BASE = Date.parse('2026-12-01T05:00:00.000Z');
const at = (minutes: number) => new Date(BASE + minutes * 60_000);

/** A row with its `undefined` values left out, so no store writes them as null. */
function defined(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
}

/** A stored member: the four populated fields, an id the unique key needs, and two fields the page must not answer. */
function member(n: number, overrides: Row = {}): Row {
  return defined({
    _id: memberId(n),
    id_firebase: `synthetic-firebase-${n}`,
    username: `synthetic_member_${n}`,
    email: `member${n}@example.test`,
    address: `${n} Synthetic Road`,
    id_crossmint: `synthetic-crossmint-${n}`,
    legacy_member_note: `synthetic member note ${n}`,
    ...overrides,
  });
}

/**
 * A stored withdrawal: a parent in Thailand, pending, with both hidden
 * return fields stored and one field the schema does not declare.
 * `withdraw_mode`, `chain_record_attempts` and `mycashback_voided_at` are
 * left out, so the page shows the schema's defaults for them.
 */
function withdraw(n: number, overrides: Row = {}): Row {
  return defined({
    _id: withdrawId(n),
    user_id: memberId(1),
    amount_total: 100 + n,
    percent_fee: 3,
    withdraw_fee_final: 15,
    method: 'bank',
    status: 'pending',
    currency: 'THB',
    bank_name: 'Synthetic Bank',
    account_number: `000-0-0000${n}`,
    account_name: `Synthetic Member ${n}`,
    market: 'TH',
    return_reason: `synthetic return reason ${n}`,
    return_evidence_file: `synthetic/evidence-${n}.png`,
    legacy_withdraw_note: `synthetic withdraw note ${n}`,
    createdAt: at(n),
    updatedAt: at(n),
    __v: 0,
    ...overrides,
  });
}

/** Parents in Thailand: the filter the list and the summary send, narrowed to one market. */
const THAI_PARENTS: () => WithdrawFilter = () => ({
  market: 'TH',
  parent_withdraw_id: null,
});

const HIDDEN = ['return_reason', 'return_evidence_file'] as const;
const SUMMARY_FIELDS = [
  '_id',
  'status',
  'method',
  'amount_total',
  'percent_fee',
  'withdraw_fee_final',
  'currency',
  'bank_name',
  'createdAt',
] as const;
const COMPANION_SUMMARY_FIELDS = [
  '_id',
  'parent_withdraw_id',
  'amount_total',
  'status',
] as const;

const hexes = (values: readonly unknown[]) =>
  values.map((value) => String(value)).sort();
const byId = <T extends Row>(rows: readonly T[]) =>
  [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));
const only = (row: Row, fields: readonly string[]) =>
  Object.fromEntries(
    Object.entries(row).filter(([key]) => fields.includes(key)),
  );
const without = (row: Row, fields: readonly string[]) =>
  Object.fromEntries(
    Object.entries(row).filter(([key]) => !fields.includes(key)),
  );

export function describeAdminWithdrawPortContract(
  name: string,
  harness: () => AdminWithdrawContractHarness,
): void {
  describe(`AdminWithdrawPort contract: ${name}`, () => {
    let h: AdminWithdrawContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /** What a call on the store that is down rejects with; the call must not throw at once. */
    const failureOf = async (call: () => Promise<unknown>) => {
      let pending: Promise<unknown> | undefined;
      expect(() => {
        pending = call();
      }).not.toThrow();
      return pending!.then(
        () => 'resolved',
        (error: unknown) => error,
      );
    };

    describe('withdrawerIds', () => {
      it('answers each member with a withdrawal the scope matches once, and no member outside it', async () => {
        await h.store(
          'withdraws',
          withdraw(1, { user_id: memberId(1) }),
          withdraw(2, { user_id: memberId(1) }),
          withdraw(3, { user_id: memberId(2) }),
          // Decoys: a Vietnamese parent, and a Thai companion.
          withdraw(4, { user_id: memberId(3), market: 'VN' }),
          withdraw(5, {
            user_id: memberId(4),
            parent_withdraw_id: withdrawId(1),
          }),
        );

        const ids = await h.port().withdrawerIds(THAI_PARENTS());

        expect(hexes(ids)).toEqual(hexes([memberId(1), memberId(2)]));
        expect(ids).toHaveLength(2);
        for (const id of ids) expect(id).toBeInstanceOf(Types.ObjectId);
      });

      it('answers an empty list when no withdrawal is in scope', async () => {
        await h.store('withdraws', withdraw(1, { market: 'VN' }));
        await expect(h.port().withdrawerIds(THAI_PARENTS())).resolves.toEqual(
          [],
        );
      });

      it("rejects on a failing store with the store's own failure", async () => {
        const failure = await failureOf(() =>
          h.brokenPort().withdrawerIds(THAI_PARENTS()),
        );
        expect(h.isStoreFailure(failure)).toBe(true);
      });
    });

    describe('matchingWithdrawers', () => {
      const pattern = { $regex: 'needle', $options: 'i' };

      it('answers the ids of the given members whose email or username matches, case-insensitively, and no other', async () => {
        await h.store(
          'users',
          member(1, { email: 'NEEDLE.one@example.test' }),
          member(2, { username: 'has-Needle-2' }),
          // Decoys: a match outside the ids, and an id with no match.
          member(3, { email: 'needle.three@example.test' }),
          member(4),
        );

        const ids = await h
          .port()
          .matchingWithdrawers(
            [memberId(1), memberId(2), memberId(4)],
            pattern,
          );

        expect(hexes(ids)).toEqual(hexes([memberId(1), memberId(2)]));
        expect(ids).toHaveLength(2);
        for (const id of ids) expect(id).toBeInstanceOf(Types.ObjectId);
      });

      it('answers an empty list when no id is given', async () => {
        await h.store('users', member(1, { email: 'needle.one@example.test' }));
        await expect(
          h.port().matchingWithdrawers([], pattern),
        ).resolves.toEqual([]);
      });

      it("rejects on a failing store with the store's own failure", async () => {
        const failure = await failureOf(() =>
          h.brokenPort().matchingWithdrawers([memberId(1)], pattern),
        );
        expect(h.isStoreFailure(failure)).toBe(true);
      });
    });

    describe('withdrawPage', () => {
      /** Four Thai parents (created at minutes 1 to 4) and two newer decoys. */
      const seedPage = async () => {
        await h.store(
          'users',
          member(1),
          // No username and no address: the page shows the address default.
          member(2, { username: undefined, address: undefined }),
        );
        await h.store(
          'withdraws',
          withdraw(1, { user_id: memberId(1), amount_total: '125' }),
          withdraw(2, { user_id: memberId(2) }),
          withdraw(3, { user_id: memberId(1) }),
          // A member no row has.
          withdraw(4, { user_id: memberId(9) }),
          // Decoys, newer than every parent: a Vietnamese parent and a Thai companion.
          withdraw(5, { market: 'VN' }),
          withdraw(6, { parent_withdraw_id: withdrawId(1) }),
        );
      };
      const ids = (rows: readonly Row[]) => rows.map((row) => String(row._id));

      it('answers the page newest first, after the skip, at most the limit', async () => {
        await seedPage();
        const rows = await h.port().withdrawPage(THAI_PARENTS(), {
          skip: 1,
          limit: 2,
          sortDirection: -1,
        });
        expect(ids(rows)).toEqual([
          String(withdrawId(3)),
          String(withdrawId(2)),
        ]);
      });

      it('answers the page oldest first when the direction is 1', async () => {
        await seedPage();
        const rows = await h.port().withdrawPage(THAI_PARENTS(), {
          skip: 0,
          limit: 3,
          sortDirection: 1,
        });
        expect(ids(rows)).toEqual([
          String(withdrawId(1)),
          String(withdrawId(2)),
          String(withdrawId(3)),
        ]);
      });

      it('answers an empty list for a page after the last row', async () => {
        await seedPage();
        await expect(
          h.port().withdrawPage(THAI_PARENTS(), {
            skip: 4,
            limit: 2,
            sortDirection: -1,
          }),
        ).resolves.toEqual([]);
      });

      it('answers each row through the schema, with every stored field, both hidden return fields, and the member populated with four fields', async () => {
        await seedPage();
        const rows = await h.port().withdrawPage(THAI_PARENTS(), {
          skip: 0,
          limit: 1,
          sortDirection: 1,
        });

        expectPlainRow(rows);
        expect(rows).toHaveLength(1);
        const stored = withdraw(1, {
          user_id: memberId(1),
          amount_total: '125',
        });
        expect(rows[0]).toEqual({
          ...h.asRead(stored),
          user_id: {
            _id: memberId(1),
            username: 'synthetic_member_1',
            email: 'member1@example.test',
            address: '1 Synthetic Road',
          },
        });
        // Through the schema: the stored text is the number, and the paths
        // the row lacks read as the schema's defaults.
        expect(rows[0]).toMatchObject({
          amount_total: 125,
          withdraw_mode: 'auto',
          chain_record_attempts: 0,
          mycashback_voided_at: null,
          return_reason: 'synthetic return reason 1',
          return_evidence_file: 'synthetic/evidence-1.png',
          legacy_withdraw_note: 'synthetic withdraw note 1',
        });
        expectPlainRow(rows[0].user_id);
        expect((rows[0].user_id as Row)._id).toBeInstanceOf(Types.ObjectId);
      });

      it("populates a member without a username or address with the schema's address default and no username", async () => {
        await seedPage();
        const [row] = await h.port().withdrawPage(THAI_PARENTS(), {
          skip: 1,
          limit: 1,
          sortDirection: 1,
        });
        expect(row._id).toEqual(withdrawId(2));
        expect(row.user_id).toEqual({
          _id: memberId(2),
          email: 'member2@example.test',
          address: '',
        });
      });

      it('answers a row whose member does not exist, with user_id null', async () => {
        await seedPage();
        const [row] = await h.port().withdrawPage(THAI_PARENTS(), {
          skip: 0,
          limit: 1,
          sortDirection: -1,
        });
        expect(row._id).toEqual(withdrawId(4));
        expect(row).toHaveProperty('user_id', null);
      });

      it("rejects on a failing store with the store's own failure", async () => {
        const failure = await failureOf(() =>
          h.brokenPort().withdrawPage(THAI_PARENTS(), {
            skip: 0,
            limit: 10,
            sortDirection: -1,
          }),
        );
        expect(h.isStoreFailure(failure)).toBe(true);
      });
    });

    describe('countWithdraws', () => {
      it('counts every withdrawal the filter matches and no decoy', async () => {
        await h.store(
          'withdraws',
          withdraw(1),
          withdraw(2),
          withdraw(3, { status: 'paid' }),
          withdraw(4, { market: 'VN' }),
          withdraw(5, { parent_withdraw_id: withdrawId(1) }),
        );
        await expect(h.port().countWithdraws(THAI_PARENTS())).resolves.toBe(3);
      });

      it('answers zero when none matches', async () => {
        await h.store('withdraws', withdraw(1, { market: 'VN' }));
        await expect(h.port().countWithdraws(THAI_PARENTS())).resolves.toBe(0);
      });

      it("rejects on a failing store with the store's own failure", async () => {
        const failure = await failureOf(() =>
          h.brokenPort().countWithdraws(THAI_PARENTS()),
        );
        expect(h.isStoreFailure(failure)).toBe(true);
      });
    });

    describe('liveCompanionsOf', () => {
      /** Companions of parents 1 and 2 that still settle, and three decoys. */
      const live = [
        // `mycashback_voided_at` missing, and an amount stored as a text.
        withdraw(11, {
          parent_withdraw_id: withdrawId(1),
          amount_total: '40.5',
          status: 'approved',
        }),
        withdraw(12, {
          parent_withdraw_id: withdrawId(2),
          mycashback_voided_at: null,
        }),
      ];
      const seedCompanions = async () => {
        await h.store(
          'withdraws',
          withdraw(1),
          withdraw(2),
          withdraw(3),
          ...live,
          // Decoys: a voided companion of parent 1, and a live companion of parent 3.
          withdraw(13, {
            parent_withdraw_id: withdrawId(1),
            mycashback_voided_at: at(30),
          }),
          withdraw(14, { parent_withdraw_id: withdrawId(3) }),
        );
      };

      it("answers 'all': each live companion of the given parents as stored, without the two hidden return fields", async () => {
        await seedCompanions();
        const rows = await h
          .port()
          .liveCompanionsOf([withdrawId(1), withdrawId(2)], 'all');

        expectPlainRow(rows);
        expect(byId(rows)).toEqual(live.map((row) => without(row, HIDDEN)));
        // Lean: the stored text stays a text, and no default is added.
        expect(byId(rows)[0].amount_total).toBe('40.5');
        expect(byId(rows)[0]).not.toHaveProperty('withdraw_mode');
        expect(byId(rows)[0]).not.toHaveProperty('mycashback_voided_at');
      });

      it("answers 'summary': each live companion's id, parent, amount and status only", async () => {
        await seedCompanions();
        const rows = await h
          .port()
          .liveCompanionsOf([withdrawId(1), withdrawId(2)], 'summary');

        expectPlainRow(rows);
        expect(byId(rows)).toEqual(
          live.map((row) => only(row, COMPANION_SUMMARY_FIELDS)),
        );
      });

      it('answers an empty list for no parent', async () => {
        await seedCompanions();
        await expect(h.port().liveCompanionsOf([], 'all')).resolves.toEqual([]);
        await expect(h.port().liveCompanionsOf([], 'summary')).resolves.toEqual(
          [],
        );
      });

      it("rejects on a failing store with the store's own failure, for both field sets", async () => {
        for (const fields of ['all', 'summary'] as const) {
          const failure = await failureOf(() =>
            h.brokenPort().liveCompanionsOf([withdrawId(1)], fields),
          );
          expect(h.isStoreFailure(failure)).toBe(true);
        }
      });
    });

    describe('withdrawSummaryParents', () => {
      it('answers the nine summary fields of each withdrawal the filter matches, as stored, and no decoy', async () => {
        const matching = [
          // No fee stored, and an amount stored as a text.
          withdraw(1, { withdraw_fee_final: undefined, amount_total: '99.5' }),
          withdraw(2, { status: 'paid', method: 'promptpay' }),
        ];
        await h.store(
          'withdraws',
          ...matching,
          withdraw(3, { market: 'VN' }),
          withdraw(4, { parent_withdraw_id: withdrawId(1) }),
        );

        const rows = await h.port().withdrawSummaryParents(THAI_PARENTS());

        expectPlainRow(rows);
        expect(byId(rows)).toEqual(
          matching.map((row) => only(row, SUMMARY_FIELDS)),
        );
        expect(byId(rows)[0]).not.toHaveProperty('withdraw_fee_final');
        expect(byId(rows)[0].amount_total).toBe('99.5');
      });

      it('answers an empty list when none matches', async () => {
        await h.store('withdraws', withdraw(1, { market: 'VN' }));
        await expect(
          h.port().withdrawSummaryParents(THAI_PARENTS()),
        ).resolves.toEqual([]);
      });

      it("rejects on a failing store with the store's own failure", async () => {
        const failure = await failureOf(() =>
          h.brokenPort().withdrawSummaryParents(THAI_PARENTS()),
        );
        expect(h.isStoreFailure(failure)).toBe(true);
      });
    });
  });
}
