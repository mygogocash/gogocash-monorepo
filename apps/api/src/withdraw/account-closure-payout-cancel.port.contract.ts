import { Types } from 'mongoose';

import {
  runWithWriteFence,
  WriteFenceLostError,
  type WriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionPort } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import { ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY } from './account-closure-payout';
import type { AccountClosurePayoutPort } from './account-closure-payout.port';

/**
 * The behaviour every AccountClosurePayoutPort adapter keeps for the cancel
 * of a closure payout (#6405 Part 20b, PR B): the daily sweep's two reads and
 * the reject's reads and writes inside `TransactionPort.run`. It runs on the
 * real MongoDB adapter and transaction runner over a replica set
 * (`account-closure-payout-cancel.port.contract.mongo.spec.ts`) and on the
 * same adapter and runner over in-memory stand-ins
 * (`account-closure-payout-cancel.port.contract.fake.spec.ts`).
 *
 * The calls are the ones the PR A recordings pin
 * (`apps/api/src/test-support/recorded/account-closure-payout-cancel/`):
 * each filter clause has a decoy that differs in that clause alone, each
 * read is lean (a value the schema would cast is answered as stored), each
 * projection is pinned by stored fields it must leave out, each write seeds
 * a different value first and checks the stored row after, a failed run
 * commits none of its writes, and each refused call rejects instead of
 * answering nothing.
 */

type Row = Record<string, unknown>;
type Name = 'users' | 'withdraws';

export type AccountClosureCancelSeed = { users?: Row[]; withdraws?: Row[] };

export type AccountClosureCancelHarness = {
  port(): AccountClosurePayoutPort;
  /** Every read is refused (code 2) and every write too (code 166). */
  brokenPort(): AccountClosurePayoutPort;
  transactions(): TransactionPort;
  /** The transaction runner of the broken store. */
  brokenTransactions(): TransactionPort;
  /** Optional matcher for store-down read/write/null-increment errors (defaults to Mongo codes). */
  readErrorMatch?: Record<string, unknown>;
  writeErrorMatch?: Record<string, unknown>;
  nullIncrementErrorMatch?: Record<string, unknown>;
  /** Whether the store allows two rows with the same `(user_id.hex, idempotency_key)` differing only in BSON ObjectId vs string type (defaults true). */
  supportsMixedBsonTypeSameUserIdKey?: boolean;
  /** Optional extractor returning the session/token forwarded into `assertInSession` (defaults to `mongoSessionOf`). */
  sessionTokenOf?: (
    tx: import('src/data-access/transaction.port').TransactionToken,
  ) => unknown;
  reset(): Promise<void>;
  seed(rows: AccountClosureCancelSeed): Promise<void>;
  /** The committed rows of one collection, read outside any transaction. */
  stored(name: Name): Promise<Row[]>;
};

/** 6405, group 0x2b, then the row's number: the same id on every run. */
function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(`64052b${n.toString(16).padStart(18, '0')}`);
}

const MEMBER = oid(1);
const OTHER_MEMBER = oid(2);
const UNKNOWN_MEMBER = oid(3);
const ASKED_AGAIN_MEMBER = oid(4);
const ERASED_MEMBER = oid(5);
const BARE_MEMBER = oid(6);
const UNLISTED_MEMBER = oid(7);
const PAYOUT = oid(0x101);
const OTHER_PAYOUT = oid(0x102);
const KEY = ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY;
const UNSENT = ['pending', 'awaiting_payout_details'] as const;
const REASON = 'You cancelled your account deletion (contract).';

const STORED_AT = new Date('2026-11-20T03:00:00.000Z');
const ASKED_AT = new Date('2026-12-01T03:00:00.000Z');
const VOIDED_AT = new Date('2026-11-25T03:00:00.000Z');

function memberRow(id: Types.ObjectId, extra: Row = {}): Row {
  return {
    _id: id,
    id_firebase: `fb-cancel-${id.toHexString().slice(-4)}`,
    market: 'TH',
    withdraw_lock_seq: 4,
    deletion_requested_at: null,
    anonymized_at: null,
    createdAt: STORED_AT,
    updatedAt: STORED_AT,
    ...extra,
  };
}

function payoutRow(id: Types.ObjectId, extra: Row = {}): Row {
  return {
    _id: id,
    user_id: MEMBER,
    idempotency_key: KEY,
    status: 'pending',
    rejection_reason: 'an older reason',
    coupon_id: oid(0x301),
    amount_net: 1234.56,
    amount_total: 1234.56,
    withdraw_fee_final: 0,
    currency: 'THB',
    createdAt: STORED_AT,
    updatedAt: STORED_AT,
    ...extra,
  };
}

/** A MyCashback half of `PAYOUT`: no idempotency key, live by default. */
function halfRow(id: Types.ObjectId, extra: Row = {}): Row {
  return {
    _id: id,
    user_id: MEMBER,
    parent_withdraw_id: PAYOUT,
    mycashback_voided_at: null,
    status: 'pending',
    amount_net: 100.5,
    createdAt: STORED_AT,
    updatedAt: STORED_AT,
    ...extra,
  };
}

/** The row without `updatedAt`, which a write stamps with the clock. */
function withoutStamp(row: Row | undefined): Row {
  const { updatedAt: _stamp, ...rest } = row ?? {};
  return rest;
}

function byId(rows: readonly Row[]): Row[] {
  return [...rows].sort((left, right) =>
    String(left._id).localeCompare(String(right._id)),
  );
}

/** A distinct value as type and text, so an ObjectId and its hex differ. */
function typed(value: unknown): string {
  return value instanceof Types.ObjectId
    ? `ObjectId(${value.toHexString()})`
    : `${typeof value}(${String(value)})`;
}

export function describeAccountClosureCancelPortContract(
  name: string,
  harness: () => AccountClosureCancelHarness,
) {
  describe(`AccountClosurePayoutPort cancel contract (${name})`, () => {
    beforeEach(async () => {
      await harness().reset();
    });

    async function rowOf(collection: Name, id: Types.ObjectId): Promise<Row> {
      const rows = await harness().stored(collection);
      const row = rows.find((one) => String(one._id) === id.toHexString());
      if (!row) throw new Error(`no stored row ${id.toHexString()}`);
      return row;
    }

    // --- the daily sweep's reads ---------------------------------------

    it('closurePayoutOwnersInStatuses answers each owner of a closure payout in the statuses once, as stored', async () => {
      const {
        port,
        seed,
        supportsMixedBsonTypeSameUserIdKey = true,
      } = harness();
      const textUser = supportsMixedBsonTypeSameUserIdKey
        ? MEMBER.toHexString()
        : UNKNOWN_MEMBER.toHexString();
      await seed({
        withdraws: [
          payoutRow(oid(0x110), { user_id: MEMBER }),
          payoutRow(oid(0x111), {
            user_id: OTHER_MEMBER,
            status: 'awaiting_payout_details',
          }),
          // A re-filed attempt key under `${KEY}:*` (#3113 Call 4): kept too.
          payoutRow(oid(0x113), {
            user_id: oid(0x28),
            idempotency_key: `${KEY}:2`,
          }),
          // A member stored as text: another value, kept as stored.
          payoutRow(oid(0x112), { user_id: textUser }),
          // Decoys, each differing from a kept payout in one clause.
          payoutRow(oid(0x120), { user_id: oid(0x21), status: 'approved' }),
          payoutRow(oid(0x121), { user_id: oid(0x22), status: 'PENDING' }),
          payoutRow(oid(0x122), {
            user_id: oid(0x23),
            idempotency_key: 'withdraw:ordinary',
          }),
          payoutRow(oid(0x123), {
            user_id: oid(0x24),
            idempotency_key: KEY.toUpperCase(),
          }),
          payoutRow(oid(0x125), {
            user_id: oid(0x29),
            idempotency_key: 'account-closure:v10',
          }),
          halfRow(oid(0x124), { user_id: oid(0x25) }),
        ],
      });

      const owners = await port().closurePayoutOwnersInStatuses(KEY, UNSENT);

      expect(owners.map(typed).sort()).toStrictEqual(
        [
          typed(MEMBER),
          typed(OTHER_MEMBER),
          typed(oid(0x28)),
          typed(textUser),
        ].sort(),
      );
    });

    it('closurePayoutOwnersInStatuses matches the key and statuses it is given, not fixed ones', async () => {
      const { port, seed } = harness();
      await seed({
        withdraws: [
          payoutRow(oid(0x130), { user_id: MEMBER }),
          payoutRow(oid(0x131), { user_id: OTHER_MEMBER, status: 'approved' }),
          payoutRow(oid(0x132), {
            user_id: oid(0x26),
            idempotency_key: 'account-closure:v2',
          }),
        ],
      });

      await expect(
        port().closurePayoutOwnersInStatuses(KEY, ['approved']),
      ).resolves.toStrictEqual([OTHER_MEMBER]);
      await expect(
        port().closurePayoutOwnersInStatuses('account-closure:v2', UNSENT),
      ).resolves.toStrictEqual([oid(0x26)]);
    });

    it('closurePayoutOwnersInStatuses answers an empty list when no payout matches', async () => {
      const { port, seed } = harness();
      await expect(
        port().closurePayoutOwnersInStatuses(KEY, UNSENT),
      ).resolves.toStrictEqual([]);
      await seed({
        withdraws: [payoutRow(oid(0x140), { status: 'rejected' })],
      });

      await expect(
        port().closurePayoutOwnersInStatuses(KEY, UNSENT),
      ).resolves.toStrictEqual([]);
    });

    it('membersWithNoDeletion answers only the _id of each listed member with no deletion pending or done', async () => {
      const { port, seed } = harness();
      await seed({
        users: [
          memberRow(MEMBER),
          // Both fields absent: a null filter matches a missing field.
          { _id: BARE_MEMBER, id_firebase: 'fb-cancel-bare', market: 'VN' },
          // Decoys, each differing from a kept member in one clause.
          memberRow(ASKED_AGAIN_MEMBER, { deletion_requested_at: ASKED_AT }),
          memberRow(ERASED_MEMBER, { anonymized_at: ASKED_AT }),
          memberRow(UNLISTED_MEMBER),
        ],
      });

      const members = await port().membersWithNoDeletion([
        MEMBER,
        BARE_MEMBER,
        ASKED_AGAIN_MEMBER,
        ERASED_MEMBER,
        UNKNOWN_MEMBER,
      ]);

      members.forEach((member) => expectPlainRow(member));
      expect(byId(members)).toStrictEqual(
        byId([{ _id: MEMBER }, { _id: BARE_MEMBER }]),
      );
    });

    it('membersWithNoDeletion answers an empty list when no listed member matches', async () => {
      const { port, seed } = harness();
      await seed({
        users: [
          memberRow(ASKED_AGAIN_MEMBER, { deletion_requested_at: ASKED_AT }),
          memberRow(UNLISTED_MEMBER),
        ],
      });

      await expect(
        port().membersWithNoDeletion([ASKED_AGAIN_MEMBER, UNKNOWN_MEMBER]),
      ).resolves.toStrictEqual([]);
    });

    // --- the reject's reads, inside the run ----------------------------

    it('closurePayoutsInTransaction answers _id, idempotency_key, status and coupon_id of every member closure payout in the key family, as stored', async () => {
      const {
        port,
        transactions,
        seed,
        supportsMixedBsonTypeSameUserIdKey = true,
      } = harness();
      await seed({
        withdraws: [
          // Decoys, each differing from the payout in one clause.
          payoutRow(oid(0x150), { user_id: OTHER_MEMBER }),
          ...(supportsMixedBsonTypeSameUserIdKey
            ? [payoutRow(oid(0x151), { user_id: MEMBER.toHexString() })]
            : []),
          payoutRow(oid(0x152), { idempotency_key: 'withdraw:ordinary' }),
          payoutRow(oid(0x153), { idempotency_key: 'account-closure:v10' }),
          payoutRow(PAYOUT, { status: 'PENDING', coupon_id: 'coupon-as-text' }),
          payoutRow(oid(0x154), {
            idempotency_key: `${KEY}:2`,
            status: 'rejected',
            coupon_id: oid(0x302),
          }),
        ],
      });

      const payouts = await transactions().run((tx) =>
        port().closurePayoutsInTransaction(tx, MEMBER, KEY),
      );

      payouts.forEach((payout) => expectPlainRow(payout));
      expect(byId(payouts)).toStrictEqual(
        byId([
          {
            _id: PAYOUT,
            idempotency_key: KEY,
            status: 'PENDING',
            coupon_id: 'coupon-as-text',
          },
          {
            _id: oid(0x154),
            idempotency_key: `${KEY}:2`,
            status: 'rejected',
            coupon_id: oid(0x302),
          },
        ]),
      );
    });

    it('closurePayoutsInTransaction leaves absent fields absent and answers an empty list when only decoys are stored', async () => {
      const { port, transactions, seed } = harness();
      await seed({
        withdraws: [
          { _id: PAYOUT, user_id: MEMBER, idempotency_key: KEY },
          payoutRow(OTHER_PAYOUT, {
            user_id: OTHER_MEMBER,
            idempotency_key: 'account-closure:v2',
          }),
        ],
      });

      await expect(
        transactions().run((tx) =>
          port().closurePayoutsInTransaction(tx, MEMBER, KEY),
        ),
      ).resolves.toStrictEqual([{ _id: PAYOUT, idempotency_key: KEY }]);
      await expect(
        transactions().run((tx) =>
          port().closurePayoutsInTransaction(tx, OTHER_MEMBER, KEY),
        ),
      ).resolves.toStrictEqual([]);
    });

    it("closurePayoutsInTransaction reads the run's own write", async () => {
      const { port, transactions, seed } = harness();
      await seed({ withdraws: [payoutRow(PAYOUT)] });

      const read = await transactions().run(async (tx) => {
        await port().rejectClosurePayoutInStatus(tx, PAYOUT, 'pending', REASON);
        return port().closurePayoutsInTransaction(tx, MEMBER, KEY);
      });

      expect(read).toStrictEqual([
        {
          _id: PAYOUT,
          idempotency_key: KEY,
          status: 'rejected',
          coupon_id: oid(0x301),
        },
      ]);
    });

    it("liveHalvesOf reads the run's own write", async () => {
      const { port, transactions, seed } = harness();
      await seed({ withdraws: [halfRow(oid(0x17a))] });

      const read = await transactions().run(async (tx) => {
        await expect(
          port().rejectLiveHalvesInStatus(tx, PAYOUT, 'pending'),
        ).resolves.toBe(1);
        return port().liveHalvesOf(tx, PAYOUT);
      });

      expect(read).toStrictEqual([{ _id: oid(0x17a), status: 'rejected' }]);
    });

    it('liveHalvesOf answers _id and status of every live half of the payout, as stored', async () => {
      const { port, transactions, seed } = harness();
      await seed({
        withdraws: [
          payoutRow(PAYOUT),
          halfRow(oid(0x160)),
          // Absent void stamp: live too.
          halfRow(oid(0x161), { mycashback_voided_at: undefined }),
          halfRow(oid(0x162), { status: 'APPROVED' }),
          // Decoys, each differing from a live half in one clause.
          halfRow(oid(0x170), { mycashback_voided_at: VOIDED_AT }),
          halfRow(oid(0x171), { parent_withdraw_id: OTHER_PAYOUT }),
          halfRow(oid(0x172), { parent_withdraw_id: PAYOUT.toHexString() }),
        ].map(absentKeysOut),
      });

      const halves = await transactions().run((tx) =>
        port().liveHalvesOf(tx, PAYOUT),
      );

      halves.forEach((half) => expectPlainRow(half));
      expect(byId(halves)).toStrictEqual([
        { _id: oid(0x160), status: 'pending' },
        { _id: oid(0x161), status: 'pending' },
        { _id: oid(0x162), status: 'APPROVED' },
      ]);
    });

    // --- the reject's writes, inside the run ---------------------------

    it('lockMemberWithNoDeletion adds one to withdraw_lock_seq and answers only _id', async () => {
      const { port, transactions, seed } = harness();
      const startedAt = new Date();
      await seed({
        users: [
          memberRow(OTHER_MEMBER, { withdraw_lock_seq: 7 }),
          memberRow(MEMBER),
        ],
      });

      const locked = await transactions().run((tx) =>
        port().lockMemberWithNoDeletion(tx, MEMBER),
      );

      expectPlainRow(locked);
      expect(locked).toStrictEqual({ _id: MEMBER });
      const stored = await rowOf('users', MEMBER);
      expect(withoutStamp(stored)).toStrictEqual(
        withoutStamp(memberRow(MEMBER, { withdraw_lock_seq: 5 })),
      );
      expect((stored.updatedAt as Date).getTime()).toBeGreaterThanOrEqual(
        startedAt.getTime(),
      );
      expect(await rowOf('users', OTHER_MEMBER)).toStrictEqual(
        memberRow(OTHER_MEMBER, { withdraw_lock_seq: 7 }),
      );
    });

    it('lockMemberWithNoDeletion starts withdraw_lock_seq at 1 for a member with none stored', async () => {
      const { port, transactions, seed } = harness();
      const bare = absentKeysOut(
        memberRow(MEMBER, { withdraw_lock_seq: undefined }),
      );
      await seed({ users: [bare] });

      await expect(
        transactions().run((tx) => port().lockMemberWithNoDeletion(tx, MEMBER)),
      ).resolves.toStrictEqual({ _id: MEMBER });

      expect(withoutStamp(await rowOf('users', MEMBER))).toStrictEqual(
        withoutStamp({ ...bare, withdraw_lock_seq: 1 }),
      );
    });

    it('lockMemberWithNoDeletion propagates the refusal of a null withdraw_lock_seq and writes nothing', async () => {
      const { port, transactions, seed, stored } = harness();
      await seed({
        users: [
          memberRow(MEMBER, { withdraw_lock_seq: null }),
          memberRow(OTHER_MEMBER),
        ],
      });
      const before = await stored('users');

      await expect(
        transactions().run(async (tx) => {
          await port().lockMemberWithNoDeletion(tx, OTHER_MEMBER);
          await port().lockMemberWithNoDeletion(tx, MEMBER);
        }),
      ).rejects.toMatchObject(
        harness().nullIncrementErrorMatch ?? { code: 14 },
      );
      expect(await stored('users')).toStrictEqual(before);
    });

    it('lockMemberWithNoDeletion answers null and writes nothing for a member asked to delete again, erased, or unknown', async () => {
      const { port, transactions, seed, stored } = harness();
      await seed({
        users: [
          memberRow(ASKED_AGAIN_MEMBER, { deletion_requested_at: ASKED_AT }),
          memberRow(ERASED_MEMBER, { anonymized_at: ASKED_AT }),
        ],
      });
      const before = await stored('users');

      for (const id of [ASKED_AGAIN_MEMBER, ERASED_MEMBER, UNKNOWN_MEMBER]) {
        await expect(
          transactions().run((tx) => port().lockMemberWithNoDeletion(tx, id)),
        ).resolves.toBeNull();
      }
      expect(await stored('users')).toStrictEqual(before);
    });

    it('rejectClosurePayoutInStatus rejects the payout in the stored status with the reason', async () => {
      const { port, transactions, seed } = harness();
      const startedAt = new Date();
      await seed({
        withdraws: [
          // Same status, another _id: stored first, so a filter without the
          // _id takes it.
          payoutRow(OTHER_PAYOUT, { user_id: OTHER_MEMBER, status: 'PENDING' }),
          payoutRow(PAYOUT, { status: 'PENDING' }),
        ],
      });

      await expect(
        transactions().run((tx) =>
          port().rejectClosurePayoutInStatus(tx, PAYOUT, 'PENDING', REASON),
        ),
      ).resolves.toBe(true);

      const rejected = await rowOf('withdraws', PAYOUT);
      expect(withoutStamp(rejected)).toStrictEqual(
        withoutStamp(
          payoutRow(PAYOUT, { status: 'rejected', rejection_reason: REASON }),
        ),
      );
      expect((rejected.updatedAt as Date).getTime()).toBeGreaterThanOrEqual(
        startedAt.getTime(),
      );
      expect(await rowOf('withdraws', OTHER_PAYOUT)).toStrictEqual(
        payoutRow(OTHER_PAYOUT, { user_id: OTHER_MEMBER, status: 'PENDING' }),
      );
    });

    it('rejectClosurePayoutInStatus answers false and writes nothing when the stored status differs', async () => {
      const { port, transactions, seed, stored } = harness();
      await seed({
        withdraws: [
          payoutRow(PAYOUT, { status: 'approved' }),
          payoutRow(OTHER_PAYOUT, { user_id: OTHER_MEMBER, status: 'pending' }),
        ],
      });
      const before = await stored('withdraws');

      for (const [id, status] of [
        [PAYOUT, 'pending'],
        [OTHER_PAYOUT, 'PENDING'],
        [oid(0x1ff), 'pending'],
      ] as const) {
        await expect(
          transactions().run((tx) =>
            port().rejectClosurePayoutInStatus(tx, id, status, REASON),
          ),
        ).resolves.toBe(false);
      }
      expect(await stored('withdraws')).toStrictEqual(before);
    });

    it('rejectLiveHalvesInStatus rejects every live half in the stored status and answers the matched count', async () => {
      const { port, transactions, seed } = harness();
      const startedAt = new Date();
      const decoys = [
        halfRow(oid(0x180), { mycashback_voided_at: VOIDED_AT }),
        halfRow(oid(0x181), { status: 'approved' }),
        halfRow(oid(0x182), { status: 'PENDING' }),
        halfRow(oid(0x183), { parent_withdraw_id: OTHER_PAYOUT }),
        halfRow(oid(0x184), { parent_withdraw_id: PAYOUT.toHexString() }),
      ];
      await seed({
        withdraws: [
          ...decoys,
          halfRow(oid(0x185)),
          halfRow(oid(0x186), { mycashback_voided_at: undefined }),
        ].map(absentKeysOut),
      });

      await expect(
        transactions().run((tx) =>
          port().rejectLiveHalvesInStatus(tx, PAYOUT, 'pending'),
        ),
      ).resolves.toBe(2);

      const live = await rowOf('withdraws', oid(0x185));
      const liveNoVoidField = await rowOf('withdraws', oid(0x186));
      expect(withoutStamp(live)).toStrictEqual(
        withoutStamp(halfRow(oid(0x185), { status: 'rejected' })),
      );
      for (const half of [live, liveNoVoidField]) {
        expect((half.updatedAt as Date).getTime()).toBeGreaterThanOrEqual(
          startedAt.getTime(),
        );
      }
      expect(withoutStamp(liveNoVoidField)).toStrictEqual(
        withoutStamp(
          absentKeysOut(
            halfRow(oid(0x186), {
              mycashback_voided_at: undefined,
              status: 'rejected',
            }),
          ),
        ),
      );
      for (const decoy of decoys) {
        expect(
          await rowOf('withdraws', decoy._id as Types.ObjectId),
        ).toStrictEqual(decoy);
      }
    });

    it('rejectLiveHalvesInStatus answers 0 and writes nothing when no live half is in the status', async () => {
      const { port, transactions, seed, stored } = harness();
      await seed({
        withdraws: [
          halfRow(oid(0x190), { status: 'approved' }),
          halfRow(oid(0x191), { mycashback_voided_at: VOIDED_AT }),
        ],
      });
      const before = await stored('withdraws');

      await expect(
        transactions().run((tx) =>
          port().rejectLiveHalvesInStatus(tx, PAYOUT, 'pending'),
        ),
      ).resolves.toBe(0);
      expect(await stored('withdraws')).toStrictEqual(before);
    });

    it('a run that fails after the lock, the reject and the halves commits none of them', async () => {
      const { port, transactions, seed, stored } = harness();
      await seed({
        users: [memberRow(MEMBER)],
        withdraws: [payoutRow(PAYOUT), halfRow(oid(0x1a0))],
      });
      const users = await stored('users');
      const withdraws = await stored('withdraws');
      const failure = new Error('a failure after the writes');

      await expect(
        transactions().run(async (tx) => {
          await expect(
            port().lockMemberWithNoDeletion(tx, MEMBER),
          ).resolves.toStrictEqual({ _id: MEMBER });
          await expect(
            port().rejectClosurePayoutInStatus(tx, PAYOUT, 'pending', REASON),
          ).resolves.toBe(true);
          await expect(
            port().rejectLiveHalvesInStatus(tx, PAYOUT, 'pending'),
          ).resolves.toBe(1);
          throw failure;
        }),
      ).rejects.toBe(failure);

      expect(await stored('users')).toStrictEqual(users);
      expect(await stored('withdraws')).toStrictEqual(withdraws);
    });

    // --- the scheduler write fence -------------------------------------

    it("assertWriteFence asserts the job's fence with the run's own session", async () => {
      const { port, transactions } = harness();
      const sessions: unknown[] = [];
      const fence: WriteFence = {
        assertInSession: async (session) => {
          sessions.push(session);
        },
        assertHeld: () => Promise.reject(new Error('not used by the reject')),
      };

      const runSession = await runWithWriteFence(fence, () =>
        transactions().run(async (tx) => {
          await port().assertWriteFence(tx);
          return harness().sessionTokenOf
            ? harness().sessionTokenOf!(tx)
            : mongoSessionOf(tx);
        }),
      );

      expect(sessions).toHaveLength(1);
      expect(sessions[0]).toBe(runSession);
    });

    it('assertWriteFence answers and writes nothing when no fence is set', async () => {
      const { port, transactions, seed, stored } = harness();
      await seed({ users: [memberRow(MEMBER)] });
      const before = await stored('users');

      await expect(
        transactions().run((tx) => port().assertWriteFence(tx)),
      ).resolves.toBeUndefined();
      expect(await stored('users')).toStrictEqual(before);
    });

    it('assertWriteFence refused by a lost fence aborts the run and nothing of it commits', async () => {
      const { port, transactions, seed, stored } = harness();
      await seed({ users: [memberRow(MEMBER)] });
      const before = await stored('users');
      const fence: WriteFence = {
        assertInSession: () => Promise.reject(new WriteFenceLostError()),
        assertHeld: () => Promise.reject(new WriteFenceLostError()),
      };

      await expect(
        runWithWriteFence(fence, () =>
          transactions().run(async (tx) => {
            await port().lockMemberWithNoDeletion(tx, MEMBER);
            await port().assertWriteFence(tx);
          }),
        ),
      ).rejects.toBeInstanceOf(WriteFenceLostError);
      expect(await stored('users')).toStrictEqual(before);
    });

    // --- refusals ------------------------------------------------------

    it('closurePayoutOwnersInStatuses propagates a refused withdrawal read', async () => {
      const h = harness();
      await expect(
        h.brokenPort().closurePayoutOwnersInStatuses(KEY, UNSENT),
      ).rejects.toMatchObject(h.readErrorMatch ?? { code: 2 });
    });

    it('membersWithNoDeletion propagates a refused member read', async () => {
      const h = harness();
      await expect(
        h.brokenPort().membersWithNoDeletion([MEMBER]),
      ).rejects.toMatchObject(h.readErrorMatch ?? { code: 2 });
    });

    it('closurePayoutsInTransaction propagates a refused read through the run', async () => {
      const h = harness();
      const { brokenPort, brokenTransactions } = h;
      await expect(
        brokenTransactions().run((tx) =>
          brokenPort().closurePayoutsInTransaction(tx, MEMBER, KEY),
        ),
      ).rejects.toMatchObject(h.readErrorMatch ?? { code: 2 });
    });

    it('liveHalvesOf propagates a refused read through the run', async () => {
      const h = harness();
      const { brokenPort, brokenTransactions } = h;
      await expect(
        brokenTransactions().run((tx) => brokenPort().liveHalvesOf(tx, PAYOUT)),
      ).rejects.toMatchObject(h.readErrorMatch ?? { code: 2 });
    });

    it('lockMemberWithNoDeletion propagates a refused write through the run', async () => {
      const h = harness();
      const { brokenPort, brokenTransactions } = h;
      await expect(
        brokenTransactions().run((tx) =>
          brokenPort().lockMemberWithNoDeletion(tx, MEMBER),
        ),
      ).rejects.toMatchObject(h.writeErrorMatch ?? { code: 166 });
    });

    it('rejectClosurePayoutInStatus propagates a refused write through the run', async () => {
      const h = harness();
      const { brokenPort, brokenTransactions } = h;
      await expect(
        brokenTransactions().run((tx) =>
          brokenPort().rejectClosurePayoutInStatus(
            tx,
            PAYOUT,
            'pending',
            REASON,
          ),
        ),
      ).rejects.toMatchObject(h.writeErrorMatch ?? { code: 166 });
    });

    it('rejectLiveHalvesInStatus propagates a refused write through the run', async () => {
      const h = harness();
      const { brokenPort, brokenTransactions } = h;
      await expect(
        brokenTransactions().run((tx) =>
          brokenPort().rejectLiveHalvesInStatus(tx, PAYOUT, 'pending'),
        ),
      ).rejects.toMatchObject(h.writeErrorMatch ?? { code: 166 });
    });
  });
}

/**
 * The row without its `undefined` keys: the driver would store each as
 * `null`, and a row named for an absent field must not hold a null one.
 */
function absentKeysOut(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
}
