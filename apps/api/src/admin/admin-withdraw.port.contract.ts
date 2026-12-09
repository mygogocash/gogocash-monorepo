import { Types } from 'mongoose';

import { mongoSetUpdate } from 'src/common/mongo-query';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import { withPayoutCorrectionClockReset } from './payout-details-expiry/payout-details-expiry';
import type {
  AdminWithdrawPort,
  WithdrawFilter,
  WithdrawUpdate,
} from './admin-withdraw.port';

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
 * - Part 32e1, the approval transaction's withdrawal calls: a call that
 *   takes a token runs in its run. An in-run read sees the run's own write,
 *   and a read outside the run (`stored`) does not; a write with the token
 *   is gone when the run throws after it. A duplicate key a write meets
 *   inside a run rejects with `DuplicateKeyError`, spoils the token and ends
 *   the run, after one attempt even when the caller swallows it (#7278).
 *   The duplicate is the schema's own key: one pending manual withdrawal per
 *   member. Each write's filter gets a decoy per clause (another id, another
 *   status, a voided companion, another parent's companion, the parent
 *   itself), and each written field is seeded with another value first.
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
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): AdminWithdrawPort;
  /** True for the failure the broken port's store throws, as it threw it. */
  isStoreFailure(error: unknown): boolean;
  /** The transaction port over the same stores, for the runs a token comes from. */
  transactions(): TransactionPort;
  /** Every committed row of a store as stored, read outside the port and any run. */
  stored(kind: AdminWithdrawStore): Promise<Row[]>;
  /**
   * Runs `fn` with the clock the store stamps `updatedAt` with held at
   * `at`, and lets it go when `fn` settles.
   */
  withFrozenClock<T>(at: Date, fn: () => Promise<T>): Promise<T>;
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

/** A run that throws after `fn`'s writes: everything it wrote must be gone. */
const ROLLED_BACK = 'synthetic failure after the write';

/** What `settled` answers for a run that is still running after 20 s. */
const STILL_RUNNING = 'the run had not settled after 20 s';

/** What `swallowed` throws when the store runs its run again: the duplicate did not end it. */
const RUN_AGAIN =
  'synthetic stop: the run was run again after a swallowed duplicate';

/** A pending manual withdrawal of member 1: the schema allows one per member. */
const MANUAL_PENDING = { withdraw_mode: 'manual', status: 'pending' } as const;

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

    /** Runs `fn` in a run of the harness's transaction port. */
    const inRun = <T>(fn: (tx: TransactionToken) => Promise<T>) =>
      h.transactions().run(fn);

    /** Runs `fn` in a run that throws after it, and expects that throw. */
    const rolledBack = async (fn: (tx: TransactionToken) => Promise<unknown>) =>
      expect(
        inRun(async (tx) => {
          await fn(tx);
          throw new Error(ROLLED_BACK);
        }),
      ).rejects.toThrow(ROLLED_BACK);

    /**
     * What a run on the broken store settles to: its answer, its error, or
     * `STILL_RUNNING` after 20 s, so a run that never settles fails the
     * case's assertion, not the time limit.
     */
    const settled = async (run: Promise<unknown>): Promise<unknown> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stillRunning = new Promise<unknown>((resolve) => {
        timer = setTimeout(() => resolve(STILL_RUNNING), 20_000);
      });
      try {
        return await Promise.race([
          run.then(
            (answer: unknown) => answer,
            (error: unknown) => error,
          ),
          stillRunning,
        ]);
      } finally {
        clearTimeout(timer);
      }
    };

    /**
     * A run that swallows what `fn` throws and returns: a duplicate must
     * still end it, after one attempt. If the store runs it again (the
     * duplicate did not spoil the token), the second attempt throws
     * `RUN_AGAIN` before it writes, so the run ends, and the case awaits it
     * to the end (the session is closed) before it asserts.
     */
    const swallowed = async (
      fn: (tx: TransactionToken) => Promise<unknown>,
    ) => {
      let attempts = 0;
      const failure = await inRun(async (tx) => {
        attempts += 1;
        if (attempts > 1) throw new Error(RUN_AGAIN);
        await fn(tx).catch(() => undefined);
        return 'the run went on';
      }).then(
        (answer: unknown) => answer,
        (error: unknown) => error,
      );
      return { failure, attempts };
    };

    /** What a call in a run on the store that is down rejects with. */
    const brokenInRun = (fn: (tx: TransactionToken) => Promise<unknown>) =>
      settled(inRun(fn).then(() => 'resolved'));

    /** The stored withdrawals by id, read outside any run. */
    const storedById = async () =>
      new Map(
        (await h.stored('withdraws')).map((row) => [String(row._id), row]),
      );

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

    describe('the approval transaction (#6405 Part 32e1)', () => {
      /** The clock the store stamps `updatedAt` with during a write case. */
      const STAMP = at(500);
      const APPROVED_AT = new Date('2026-12-02T03:04:05.000Z');
      const parentId = withdrawId(1);

      /** Parent 1, its companions in two statuses, and a decoy for each companion filter clause. */
      const seedFamily = async () => {
        await h.store(
          'withdraws',
          withdraw(1, { status: 'approved' }),
          withdraw(2, { status: 'approved' }),
          // Live companions of parent 1: `mycashback_voided_at` missing, and null.
          withdraw(11, {
            parent_withdraw_id: parentId,
            status: 'approved',
            amount_total: '40.5',
            payout_correction_fields: ['bank_name'],
          }),
          withdraw(12, {
            parent_withdraw_id: parentId,
            status: 'approved',
            mycashback_voided_at: null,
            payout_correction_fields: ['bank_name'],
          }),
          // Decoys: a voided companion, a companion in another status, and
          // another parent's companion, each in parent 1's status otherwise.
          withdraw(13, {
            parent_withdraw_id: parentId,
            status: 'approved',
            mycashback_voided_at: at(30),
            payout_correction_fields: ['bank_name'],
          }),
          withdraw(14, {
            parent_withdraw_id: parentId,
            status: 'pending',
            payout_correction_fields: ['bank_name'],
          }),
          withdraw(15, {
            parent_withdraw_id: withdrawId(2),
            status: 'approved',
            payout_correction_fields: ['bank_name'],
          }),
        );
      };
      const LIVE_APPROVED = [11, 12].map((n) => String(withdrawId(n)));
      const UNTOUCHED = [1, 2, 13, 14, 15].map((n) => String(withdrawId(n)));

      /** The ask the service sends to a companion: new fields, and the clock removed. */
      const askUpdate = (): WithdrawUpdate =>
        withPayoutCorrectionClockReset(
          mongoSetUpdate({
            payout_correction_fields: ['account_number', 'account_name'],
            payout_correction_requested_at: APPROVED_AT,
            payout_correction_requested_by: 'synthetic-admin-1',
          }),
          true,
        );
      /** The clock fields an ask removes, stored on a companion first. */
      const CLOCK = {
        payout_correction_expires_at: at(40),
        payout_correction_noticed_at: at(41),
        payout_correction_reminded_at: at(42),
      };

      describe('withdrawInRun', () => {
        it('answers the withdrawal with this id through the schema, without the two hidden return fields, and not its twins', async () => {
          const target = withdraw(2, {
            amount_total: '125',
            status: 'approved',
          });
          await h.store(
            'withdraws',
            withdraw(1, { status: 'approved' }),
            target,
            withdraw(3, { status: 'approved' }),
          );

          const row = await inRun((tx) =>
            h.port().withdrawInRun(tx, withdrawId(2)),
          );

          expectPlainRow(row);
          expect(row).toEqual(without(h.asRead(target), HIDDEN));
          expect(row).toMatchObject({
            _id: withdrawId(2),
            amount_total: 125,
            withdraw_mode: 'auto',
            legacy_withdraw_note: 'synthetic withdraw note 2',
          });
          expect(row).not.toHaveProperty('return_reason');
          expect(row).not.toHaveProperty('return_evidence_file');
        });

        it('answers null for an id no withdrawal has', async () => {
          await h.store('withdraws', withdraw(1), withdraw(3));
          await expect(
            inRun((tx) => h.port().withdrawInRun(tx, withdrawId(2))),
          ).resolves.toBeNull();
        });

        it("sees the run's own write, which a read outside the run does not", async () => {
          await h.store('withdraws', withdraw(1, { status: 'pending' }));

          const [inside, outside] = await inRun(async (tx) => {
            await h
              .port()
              .casWithdrawInRun(
                tx,
                { _id: withdrawId(1), status: 'pending' },
                mongoSetUpdate({ status: 'approved' }),
              );
            return [
              await h.port().withdrawInRun(tx, withdrawId(1)),
              (await storedById()).get(String(withdrawId(1))),
            ];
          });

          expect(inside).toMatchObject({ status: 'approved' });
          expect(outside).toMatchObject({ status: 'pending' });
        });

        it("rejects on a failing store with the store's own failure", async () => {
          const failure = await brokenInRun((tx) =>
            h.brokenPort().withdrawInRun(tx, withdrawId(1)),
          );
          expect(h.isStoreFailure(failure)).toBe(true);
        });
      });

      describe('liveCompanionsInRun', () => {
        it('answers each live companion of this parent as stored, in any status, without the two hidden return fields', async () => {
          await seedFamily();

          const rows = await inRun((tx) =>
            h.port().liveCompanionsInRun(tx, parentId),
          );

          expectPlainRow(rows);
          const ids = [11, 12, 14].map((n) => String(withdrawId(n)));
          const all = await storedById();
          expect(byId(rows)).toEqual(
            ids.map((id) => without(all.get(id)!, HIDDEN)),
          );
          // Lean: the stored text stays a text, and no default is added.
          expect(byId(rows)[0].amount_total).toBe('40.5');
          expect(byId(rows)[0]).not.toHaveProperty('withdraw_mode');
        });

        it('answers an empty list for a parent with no live companion', async () => {
          await seedFamily();
          await expect(
            inRun((tx) => h.port().liveCompanionsInRun(tx, withdrawId(3))),
          ).resolves.toEqual([]);
        });

        it("sees the run's own write", async () => {
          await seedFamily();
          const rows = await inRun(async (tx) => {
            await h
              .port()
              .moveCompanionStatusInRun(
                tx,
                parentId,
                'approved',
                mongoSetUpdate({ status: 'paid' }),
              );
            return h.port().liveCompanionsInRun(tx, parentId);
          });
          expect(
            byId(rows).map((row) => [String(row._id), row.status]),
          ).toEqual([
            [String(withdrawId(11)), 'paid'],
            [String(withdrawId(12)), 'paid'],
            [String(withdrawId(14)), 'pending'],
          ]);
        });

        it("rejects on a failing store with the store's own failure", async () => {
          const failure = await brokenInRun((tx) =>
            h.brokenPort().liveCompanionsInRun(tx, parentId),
          );
          expect(h.isStoreFailure(failure)).toBe(true);
        });
      });

      describe('casWithdrawInRun', () => {
        /** The service's compare-and-set for an approval with a first slip. */
        const firstSlipCas = (status: string): WithdrawFilter => ({
          _id: withdrawId(2),
          status,
          $or: [
            { slip_file: { $exists: false } },
            { slip_file: null },
            { slip_file: '' },
          ],
        });
        const approve = (): WithdrawUpdate =>
          withPayoutCorrectionClockReset(
            mongoSetUpdate({
              status: 'approved',
              slip_file: 'synthetic/slip-2.png',
              approved_by: 'synthetic-admin-1',
              approved_at: APPROVED_AT,
            }),
            false,
          );

        it('writes the update to the withdrawal the compare-and-set matches only, and answers it after the write, as withdrawInRun reads it', async () => {
          // The target and a twin with every clause but the id.
          await h.store(
            'withdraws',
            withdraw(1),
            withdraw(2, { approved_by: 'synthetic-admin-0' }),
            withdraw(3),
          );

          const answer = await h.withFrozenClock(STAMP, () =>
            inRun((tx) =>
              h.port().casWithdrawInRun(tx, firstSlipCas('pending'), approve()),
            ),
          );

          const all = await storedById();
          const written = all.get(String(withdrawId(2)))!;
          expect(written).toEqual({
            ...withdraw(2),
            status: 'approved',
            slip_file: 'synthetic/slip-2.png',
            approved_by: 'synthetic-admin-1',
            approved_at: APPROVED_AT,
            updatedAt: STAMP,
          });
          expect(all.get(String(withdrawId(1)))).toEqual(withdraw(1));
          expect(all.get(String(withdrawId(3)))).toEqual(withdraw(3));
          expectPlainRow(answer);
          expect(answer).toEqual(without(h.asRead(written), HIDDEN));
        });

        it('misses, answering null and writing nothing, when the status changed since the read', async () => {
          await h.store('withdraws', withdraw(2, { status: 'rejected' }));
          await expect(
            inRun((tx) =>
              h.port().casWithdrawInRun(tx, firstSlipCas('pending'), approve()),
            ),
          ).resolves.toBeNull();
          await expect(h.stored('withdraws')).resolves.toEqual([
            withdraw(2, { status: 'rejected' }),
          ]);
        });

        it('misses when a slip is already stored, and the first slip of two runs wins once', async () => {
          await h.store(
            'withdraws',
            withdraw(1, { slip_file: 'synthetic/slip-0.png' }),
            withdraw(2),
          );
          const withSlip = { ...firstSlipCas('pending'), _id: withdrawId(1) };
          await expect(
            inRun((tx) => h.port().casWithdrawInRun(tx, withSlip, approve())),
          ).resolves.toBeNull();

          const first = await inRun((tx) =>
            h.port().casWithdrawInRun(tx, firstSlipCas('pending'), approve()),
          );
          const second = await inRun((tx) =>
            h.port().casWithdrawInRun(tx, firstSlipCas('pending'), approve()),
          );

          expect(first).toMatchObject({ status: 'approved' });
          expect(second).toBeNull();
          const all = await storedById();
          expect(all.get(String(withdrawId(1)))).toEqual(
            withdraw(1, { slip_file: 'synthetic/slip-0.png' }),
          );
        });

        it('removes the clock fields an ask unsets, with the fields it sets', async () => {
          await h.store('withdraws', withdraw(2, CLOCK));
          const ask = withPayoutCorrectionClockReset(
            mongoSetUpdate({
              status: 'awaiting_payout_details',
              payout_correction_fields: ['account_number'],
            }),
            true,
          );

          const answer = await inRun((tx) =>
            h
              .port()
              .casWithdrawInRun(
                tx,
                { _id: withdrawId(2), status: 'pending' },
                ask,
              ),
          );

          const [written] = await h.stored('withdraws');
          expect(written).toMatchObject({
            status: 'awaiting_payout_details',
            payout_correction_fields: ['account_number'],
          });
          for (const field of Object.keys(CLOCK)) {
            expect(written).not.toHaveProperty(field);
            expect(answer).not.toHaveProperty(field);
          }
        });

        it('stores a field the update sets to null as null, not removed', async () => {
          await h.store(
            'withdraws',
            withdraw(3, { mycashback_voided_at: at(30) }),
          );

          const answer = await inRun((tx) =>
            h
              .port()
              .casWithdrawInRun(
                tx,
                { _id: withdrawId(3), status: 'pending' },
                { $set: { status: 'approved', mycashback_voided_at: null } },
              ),
          );

          const [written] = await h.stored('withdraws');
          expect(written).toHaveProperty('mycashback_voided_at', null);
          expect(written).toHaveProperty('status', 'approved');
          expect(answer).toHaveProperty('mycashback_voided_at', null);
        });

        it('is gone when the run throws after it', async () => {
          await h.store('withdraws', withdraw(2));
          await rolledBack((tx) =>
            h.port().casWithdrawInRun(tx, firstSlipCas('pending'), approve()),
          );
          await expect(h.stored('withdraws')).resolves.toEqual([withdraw(2)]);
        });

        it("rejects a duplicate of the schema's key with DuplicateKeyError, spoils the token and ends the run with nothing written", async () => {
          const seeded = [
            withdraw(20, { ...MANUAL_PENDING, user_id: memberId(2) }),
            withdraw(21, {
              withdraw_mode: 'manual',
              status: 'approved',
              user_id: memberId(2),
            }),
          ];
          await h.store('withdraws', ...seeded);
          let duplicate: unknown;
          let afterDuplicate: unknown;

          const failure = await inRun(async (tx) => {
            duplicate = await h
              .port()
              .casWithdrawInRun(
                tx,
                { _id: withdrawId(21), status: 'approved' },
                mongoSetUpdate({ status: 'pending' }),
              )
              .catch((error: unknown) => error);
            afterDuplicate = await h
              .port()
              .withdrawInRun(tx, withdrawId(20))
              .catch((error: unknown) => error);
            throw duplicate;
          }).catch((error: unknown) => error);

          expect(duplicate).toBeInstanceOf(DuplicateKeyError);
          expect(afterDuplicate).toBe(duplicate);
          expect(failure).toBe(duplicate);
          expect(byId(await h.stored('withdraws'))).toEqual(seeded);
        });

        it('ends the run after one attempt when the caller swallows a duplicate key, keeping none of its earlier writes', async () => {
          const seeded = [
            withdraw(20, { ...MANUAL_PENDING, user_id: memberId(2) }),
            withdraw(21, {
              withdraw_mode: 'manual',
              status: 'approved',
              user_id: memberId(2),
            }),
            withdraw(22, { status: 'pending', user_id: memberId(3) }),
          ];
          await h.store('withdraws', ...seeded);

          let earlier: unknown;
          const { failure, attempts } = await swallowed(async (tx) => {
            // A write the run made before the duplicate: it must not commit.
            earlier = await h
              .port()
              .casWithdrawInRun(
                tx,
                { _id: withdrawId(22), status: 'pending' },
                mongoSetUpdate({ status: 'approved' }),
              );
            return h
              .port()
              .casWithdrawInRun(
                tx,
                { _id: withdrawId(21), status: 'approved' },
                mongoSetUpdate({ status: 'pending' }),
              );
          });

          expect(earlier).toMatchObject({
            _id: withdrawId(22),
            status: 'approved',
          });
          expect(failure).toBeInstanceOf(DuplicateKeyError);
          expect(attempts).toBe(1);
          expect(byId(await h.stored('withdraws'))).toEqual(seeded);
        });

        it("rejects on a failing store with the store's own error, not DuplicateKeyError", async () => {
          const failure = await brokenInRun((tx) =>
            h
              .brokenPort()
              .casWithdrawInRun(tx, firstSlipCas('pending'), approve()),
          );
          expect(h.isStoreFailure(failure)).toBe(true);
          expect(failure).not.toBeInstanceOf(DuplicateKeyError);
        });
      });

      describe('correctCompanionPayoutsInRun', () => {
        it('writes the ask to each live companion of this parent in this status, removes their clock, leaves every decoy as stored, and answers nothing', async () => {
          await seedFamily();
          const before = await storedById();

          const answer = await h.withFrozenClock(STAMP, () =>
            inRun((tx) =>
              h
                .port()
                .correctCompanionPayoutsInRun(
                  tx,
                  parentId,
                  'approved',
                  askUpdate(),
                ),
            ),
          );

          expect(answer).toBeUndefined();
          const all = await storedById();
          for (const id of LIVE_APPROVED) {
            expect(all.get(id)).toMatchObject({
              status: 'approved',
              payout_correction_fields: ['account_number', 'account_name'],
              payout_correction_requested_at: APPROVED_AT,
              payout_correction_requested_by: 'synthetic-admin-1',
              updatedAt: STAMP,
            });
          }
          for (const id of UNTOUCHED)
            expect(all.get(id)).toEqual(before.get(id));
        });

        it('removes the clock fields the ask unsets from the matched companions only', async () => {
          await h.store(
            'withdraws',
            withdraw(11, {
              parent_withdraw_id: parentId,
              status: 'approved',
              ...CLOCK,
            }),
            withdraw(14, {
              parent_withdraw_id: parentId,
              status: 'pending',
              ...CLOCK,
            }),
          );

          await inRun((tx) =>
            h
              .port()
              .correctCompanionPayoutsInRun(
                tx,
                parentId,
                'approved',
                askUpdate(),
              ),
          );

          const all = await storedById();
          for (const field of Object.keys(CLOCK)) {
            expect(all.get(String(withdrawId(11)))).not.toHaveProperty(field);
          }
          expect(all.get(String(withdrawId(14)))).toEqual(
            withdraw(14, {
              parent_withdraw_id: parentId,
              status: 'pending',
              ...CLOCK,
            }),
          );
        });

        it('is gone when the run throws after it', async () => {
          await seedFamily();
          const before = byId(await h.stored('withdraws'));
          await rolledBack((tx) =>
            h
              .port()
              .correctCompanionPayoutsInRun(
                tx,
                parentId,
                'approved',
                askUpdate(),
              ),
          );
          expect(byId(await h.stored('withdraws'))).toEqual(before);
        });

        it('rejects a duplicate key with DuplicateKeyError, spoils the token and ends the run after one attempt with nothing written', async () => {
          const seeded = [
            withdraw(20, { ...MANUAL_PENDING, user_id: memberId(2) }),
            withdraw(21, {
              parent_withdraw_id: parentId,
              status: 'pending',
              user_id: memberId(2),
            }),
          ];
          await h.store('withdraws', ...seeded);
          const toManual = mongoSetUpdate({ withdraw_mode: 'manual' });
          let afterDuplicate: unknown;

          const failure = await inRun(async (tx) => {
            const duplicate = await h
              .port()
              .correctCompanionPayoutsInRun(tx, parentId, 'pending', toManual)
              .catch((error: unknown) => error);
            afterDuplicate = await h
              .port()
              .liveCompanionsInRun(tx, parentId)
              .catch((error: unknown) => error);
            throw duplicate;
          }).catch((error: unknown) => error);
          const { failure: swallowedFailure, attempts } = await swallowed(
            (tx) =>
              h
                .port()
                .correctCompanionPayoutsInRun(
                  tx,
                  parentId,
                  'pending',
                  toManual,
                ),
          );

          expect(failure).toBeInstanceOf(DuplicateKeyError);
          expect(afterDuplicate).toBe(failure);
          expect(swallowedFailure).toBeInstanceOf(DuplicateKeyError);
          expect(attempts).toBe(1);
          expect(byId(await h.stored('withdraws'))).toEqual(seeded);
        });

        it("rejects on a failing store with the store's own error, not DuplicateKeyError", async () => {
          const failure = await brokenInRun((tx) =>
            h
              .brokenPort()
              .correctCompanionPayoutsInRun(
                tx,
                parentId,
                'approved',
                askUpdate(),
              ),
          );
          expect(h.isStoreFailure(failure)).toBe(true);
          expect(failure).not.toBeInstanceOf(DuplicateKeyError);
        });
      });

      describe('moveCompanionStatusInRun', () => {
        const toPaid = (): WithdrawUpdate =>
          withPayoutCorrectionClockReset(
            mongoSetUpdate({ status: 'paid' }),
            false,
          );

        it('moves each live companion of this parent in this status, answers how many matched, and leaves every decoy as stored', async () => {
          await seedFamily();
          const before = await storedById();

          const matched = await h.withFrozenClock(STAMP, () =>
            inRun((tx) =>
              h
                .port()
                .moveCompanionStatusInRun(tx, parentId, 'approved', toPaid()),
            ),
          );

          expect(matched).toBe(2);
          const all = await storedById();
          for (const id of LIVE_APPROVED) {
            expect(all.get(id)).toEqual({
              ...before.get(id),
              status: 'paid',
              updatedAt: STAMP,
            });
          }
          for (const id of UNTOUCHED)
            expect(all.get(id)).toEqual(before.get(id));
        });

        it('answers zero when no companion matches', async () => {
          await seedFamily();
          await expect(
            inRun((tx) =>
              h
                .port()
                .moveCompanionStatusInRun(tx, parentId, 'returned', toPaid()),
            ),
          ).resolves.toBe(0);
        });

        it('counts a matched companion the update left unchanged, as the store matched it', async () => {
          // Already paid, stamped at the held clock: the move changes nothing.
          const stored = withdraw(11, {
            parent_withdraw_id: parentId,
            status: 'paid',
            updatedAt: STAMP,
          });
          await h.store('withdraws', stored);

          const matched = await h.withFrozenClock(STAMP, () =>
            inRun((tx) =>
              h.port().moveCompanionStatusInRun(tx, parentId, 'paid', toPaid()),
            ),
          );

          expect(matched).toBe(1);
          await expect(h.stored('withdraws')).resolves.toEqual([stored]);
        });

        it('is gone when the run throws after it', async () => {
          await seedFamily();
          const before = byId(await h.stored('withdraws'));
          await rolledBack((tx) =>
            h
              .port()
              .moveCompanionStatusInRun(tx, parentId, 'approved', toPaid()),
          );
          expect(byId(await h.stored('withdraws'))).toEqual(before);
        });

        it("rejects a duplicate of the schema's key with DuplicateKeyError, spoils the token and ends the run after one attempt with nothing written", async () => {
          const seeded = [
            withdraw(20, { ...MANUAL_PENDING, user_id: memberId(2) }),
            withdraw(21, {
              parent_withdraw_id: parentId,
              withdraw_mode: 'manual',
              status: 'awaiting_payout_details',
              user_id: memberId(2),
            }),
          ];
          await h.store('withdraws', ...seeded);
          const toPending = mongoSetUpdate({ status: 'pending' });
          let afterDuplicate: unknown;

          const failure = await inRun(async (tx) => {
            const duplicate = await h
              .port()
              .moveCompanionStatusInRun(
                tx,
                parentId,
                'awaiting_payout_details',
                toPending,
              )
              .catch((error: unknown) => error);
            afterDuplicate = await h
              .port()
              .withdrawInRun(tx, withdrawId(21))
              .catch((error: unknown) => error);
            throw duplicate;
          }).catch((error: unknown) => error);
          const { failure: swallowedFailure, attempts } = await swallowed(
            (tx) =>
              h
                .port()
                .moveCompanionStatusInRun(
                  tx,
                  parentId,
                  'awaiting_payout_details',
                  toPending,
                ),
          );

          expect(failure).toBeInstanceOf(DuplicateKeyError);
          expect(afterDuplicate).toBe(failure);
          expect(swallowedFailure).toBeInstanceOf(DuplicateKeyError);
          expect(attempts).toBe(1);
          expect(byId(await h.stored('withdraws'))).toEqual(seeded);
        });

        it("rejects on a failing store with the store's own error, not DuplicateKeyError", async () => {
          const failure = await brokenInRun((tx) =>
            h
              .brokenPort()
              .moveCompanionStatusInRun(tx, parentId, 'approved', toPaid()),
          );
          expect(h.isStoreFailure(failure)).toBe(true);
          expect(failure).not.toBeInstanceOf(DuplicateKeyError);
        });
      });
    });
  });
}
