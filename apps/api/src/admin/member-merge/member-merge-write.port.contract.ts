import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import { MergedAccountUnresolvedError } from 'src/user/merged-account';
import { inviterChainReaches } from 'src/user/referral-chain';

import { memberMergePointer } from './member-merge-facts';
import { mergedReferredByReader } from './member-merge-record-movers';
import {
  MemberMergeBusyError,
  type MemberMergeClaim,
  type MemberMergeFinish,
  type MemberMergeWritePort,
} from './member-merge-write.port';

/**
 * The contract every `MemberMergeWritePort` adapter keeps (#6405 Part 5,
 * PR B), written against the port and `TransactionPort` only.
 * `member-merge-write.port.contract.fake.spec.ts` runs it in CI on the
 * MongoDB adapter over in-memory models, and
 * `member-merge-write.port.contract.mongo.spec.ts` on a real replica set.
 * Data is synthetic.
 *
 * - Every filter clause has a decoy that differs from the answered or
 *   written row in that clause alone, stored before it.
 * - Every write inside a run has a test in which the run fails right after
 *   it and nothing it wrote is stored, and every read inside a run has one
 *   in which it sees a row the same run wrote: a call that leaves the run's
 *   session out fails one of them.
 * - Every method rejects on a store that is down, and the two refusals that
 *   end a run (a committed merge id, a row another open transaction is
 *   writing) reach the caller after one attempt.
 * - The money suites run the merge's writes in the write's order (claim,
 *   both locks, the re-check reads, the pointer, the list, the finish):
 *   a failure after any write leaves every row as it was; a second merge
 *   with the same merge id is refused, answers the first's record and
 *   writes nothing; two workers merging the same pair at once end in one
 *   merge, one duplicate and one stored record, in 5 rounds.
 */
type Row = Record<string, unknown>;
export type MemberMergeWriteStoreKind =
  'users' | 'merges' | 'withdraws' | 'memberships';

export interface MemberMergeWriteContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): MemberMergeWritePort;
  /** The transaction port of the same store. */
  transactions(): TransactionPort;
  /** Empties every store and drops the merge records' indexes. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, committed, outside the port. */
  store(kind: MemberMergeWriteStoreKind, ...rows: Row[]): Promise<void>;
  /** Writes one row exactly as given inside the run of `tx`, outside the port. */
  storeIn(
    tx: TransactionToken,
    kind: MemberMergeWriteStoreKind,
    row: Row,
  ): Promise<void>;
  /** Every committed row, read outside the port, in the order stored. */
  stored(kind: MemberMergeWriteStoreKind): Promise<Row[]>;
  /** A port and transactions on a store whose every read and write fails. */
  broken(): { port: MemberMergeWritePort; transactions: TransactionPort };
  /** False when relational schema enforces ObjectId format on `memberships.user_id`. */
  supportsBsonMixedMembershipIds?: boolean;
}

/** A fixed 24-hex id in lower case: `6405b5`, the kind, then the row number. */
const hexOf = (kind: number, n: number): string =>
  `6405b5${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
const MEMBER = 1;
const RECORD = 2;

/** The fields `lockMember` answers, `_id` included. */
const LOCKED_FIELDS = [
  '_id',
  'username',
  'market',
  'wallet_frozen',
  'disabled',
  'anonymized_at',
  'deletion_requested_at',
  'deletion_scheduled_for',
  'merged_into_user_id',
  'mycashback_linked_ids',
];

/** The fields `membershipsIn` answers; never `_id`. */
const MEMBERSHIP_FIELDS = [
  'source',
  'status',
  'end_date',
  'tier_id',
  'provider_entitlement_id',
  'provider_environment',
  'provider_status',
  'provider_store',
  'will_renew',
];

const NOW = new Date('2026-12-05T08:00:00.000Z');
const EARLIER = new Date('2026-11-01T03:00:00.000Z');

/** A member row with every field the write reads set, and some it never asks for. */
const member = (id: Types.ObjectId, over: Row = {}): Row => ({
  _id: id,
  username: `Member ${id.toHexString().slice(-4)}`,
  email: `member-${id.toHexString().slice(-4)}@example.com`,
  market: 'TH',
  wallet_frozen: false,
  disabled: false,
  anonymized_at: null,
  deletion_requested_at: null,
  deletion_scheduled_for: null,
  merged_into_user_id: null,
  mycashback_linked_ids: [],
  merged_account_ids: [],
  credit_score: 480,
  withdraw_lock_seq: 4,
  quest_task_award_lock_seq: 7,
  session_version: 3,
  sessions_revoked_at: EARLIER,
  ...over,
});

/**
 * Merge pointers that are not an account id, as a copy from MongoDB can
 * hold them (#5165 L4). Each still means "merged": the lock answers it as
 * stored, so the re-check refuses the merge, and the pointer write leaves
 * it as it is. PostgreSQL keeps them in `merged_into_user_id_raw` (#9101).
 */
const POINTERS_NOT_IDS: Array<[string, unknown]> = [
  ['a string that is not an id', 'not-an-id'],
  ['a blank', ''],
  ['zero', 0],
  ['false', false],
  ['an object', {}],
];

const membership = (userId: unknown, n: number): Row => ({
  user_id: userId,
  source: 'gogopass',
  status: 'active',
  end_date: new Date(Date.UTC(2027, 0, n)),
  tier_id: new Types.ObjectId(hexOf(9, n)),
  provider_entitlement_id: `ent-${n}`,
  provider_environment: 'production',
  provider_status: 'active',
  provider_store: 'app_store',
  will_renew: true,
  // Never asked for.
  price_minor: 9900,
});

const moved = (n: number) => ({ points: n, conversions: n * 2 });

const claimOf = (
  ids: { mergeId: string; kept: string; closed: string },
  over: Partial<MemberMergeClaim> = {},
): MemberMergeClaim => ({
  mergeId: ids.mergeId,
  keptId: ids.kept,
  closedId: ids.closed,
  mergedById: 'admin-6405',
  mergedByLabel: 'super.admin',
  reason: 'One person signed up twice.',
  pictures: [{ name: 'id-card.jpg', type: 'image/jpeg' }] as never,
  startedAt: NOW,
  moved: moved(0) as never,
  ...over,
});

const finishOf = (ids: {
  mergeId: string;
  kept: string;
  closed: string;
}): MemberMergeFinish => ({
  mergedAt: NOW,
  moved: moved(3) as never,
  result: {
    mergeId: ids.mergeId,
    mergedAt: NOW.toISOString(),
    keptUserId: ids.kept,
    closedUserId: ids.closed,
  } as never,
  audit: {
    conversionHashesLeft: 0,
    moved: { points: 3 },
    left: { points: 0 },
    removed: {},
  },
  movedIds: { points: ['6405b5090000000000000001'] },
  removedIds: { push_devices: ['6405b5090000000000000002'] },
  movedIdsTruncated: ['conversions'],
});

/** The record fields a claim stores, as stored. */
const claimedFields = (claim: MemberMergeClaim): Row => ({
  merge_id: claim.mergeId,
  status: 'running',
  kept_user_id: new Types.ObjectId(claim.keptId),
  closed_user_id: new Types.ObjectId(claim.closedId),
  merged_by_id: claim.mergedById,
  merged_by_label: claim.mergedByLabel,
  reason: claim.reason,
  pictures: claim.pictures,
  started_at: claim.startedAt,
  moved: claim.moved,
});

const pick = (row: Row | undefined, keys: readonly string[]): Row =>
  Object.fromEntries(
    keys.filter((key) => row && key in row).map((key) => [key, row![key]]),
  );

/** A stored row without `createdAt` and `updatedAt`. */
const withoutStamps = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(
      ([key]) => key !== 'updatedAt' && key !== 'createdAt',
    ),
  );

/** Stored rows compared as plain data, independent of order. */
const canonical = (rows: Row[]): string[] =>
  rows
    .map((row) =>
      JSON.stringify(
        Object.fromEntries(
          Object.entries(row).sort(([a], [b]) => a.localeCompare(b)),
        ),
      ),
    )
    .sort();

const byId = (rows: Row[], id: Types.ObjectId | string): Row | undefined =>
  rows.find((row) => String(row._id) === String(id));

/** A test fails here if a refusal came back as a retry loop instead. */
async function settledWithin<T>(
  promise: Promise<T>,
  ms = 8_000,
): Promise<{ value?: T; error?: unknown; pending?: true }> {
  let timer: NodeJS.Timeout | undefined;
  const pending = new Promise<{ pending: true }>((resolve) => {
    timer = setTimeout(() => resolve({ pending: true }), ms);
  });
  try {
    return await Promise.race([
      promise.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      ),
      pending,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Calls one port method in a run on the broken store and checks the METHOD
 * rejected, not only the run: on MongoDB a failed read or write aborts the
 * transaction, so the run rejects at commit even when an adapter swallows
 * the error and answers an empty list, null or a named result.
 */
async function expectMethodRejectsInRun<T>(
  transactions: TransactionPort,
  call: (tx: TransactionToken) => Promise<T>,
): Promise<void> {
  const answers: unknown[] = [];
  await expect(
    transactions.run(async (tx) => {
      try {
        answers.push({ resolved: await call(tx) });
      } catch (error) {
        answers.push('rejected');
        throw error;
      }
    }),
  ).rejects.toThrow();
  expect(answers).toEqual(['rejected']);
}

/** A run held open at a point until `open()`. */
function gate() {
  let open: () => void = () => undefined;
  let reach: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const reached = new Promise<void>((resolve) => (reach = resolve));
  return {
    wait: async () => {
      reach();
      await opened;
    },
    reached,
    open: () => open(),
  };
}

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

type Step = 'claim' | 'locks' | 'pointer' | 'list' | 'finish';
const STEPS: readonly Step[] = ['claim', 'locks', 'pointer', 'list', 'finish'];

class PlannedFailure extends Error {
  constructor(readonly after: Step) {
    super(`a planned failure after the ${after}`);
  }
}

/**
 * The merge write's data access, in its order, inside one run: what
 * `member-merge-write.ts` `mergeInTransaction` sends, without the movers and
 * the activity entry. Answers the record id.
 */
async function mergeIn(
  port: MemberMergeWritePort,
  tx: TransactionToken,
  ids: { mergeId: string; kept: string; closed: string },
  options: { failAfter?: Step; pause?: () => Promise<void> } = {},
): Promise<string> {
  const fail = (step: Step) => {
    if (options.failAfter === step) throw new PlannedFailure(step);
  };
  const recordId = await port.claimRecord(tx, claimOf(ids));
  fail('claim');
  const keptFirst = ids.kept < ids.closed;
  const first = await port.lockMember(tx, keptFirst ? ids.kept : ids.closed);
  const second = await port.lockMember(tx, keptFirst ? ids.closed : ids.kept);
  if (!first || !second) throw new Error('a member is missing');
  fail('locks');
  for (const id of [ids.kept, ids.closed]) {
    await port.withdrawalStatusesIn(tx, id);
    await port.membershipsIn(tx, id);
  }
  await options.pause?.();
  if (
    (await port.pointClosedAtKept(tx, ids.kept, ids.closed, NOW)) !== 'pointed'
  ) {
    throw new Error('the closed account was not pointed');
  }
  fail('pointer');
  if ((await port.listClosedOnKept(tx, ids.kept, ids.closed)) !== 'listed') {
    throw new Error('the kept account did not list the closed one');
  }
  fail('list');
  if ((await port.finishRecord(tx, recordId, finishOf(ids))) !== 'done') {
    throw new Error('the record was not finished');
  }
  fail('finish');
  return recordId;
}

export function describeMemberMergeWritePortContract(
  name: string,
  harness: () => MemberMergeWriteContractHarness,
): void {
  describe(`MemberMergeWritePort contract: ${name}`, () => {
    let h: MemberMergeWriteContractHarness;
    let round = 0;
    const KEPT = new Types.ObjectId(hexOf(MEMBER, 0xa1));
    const CLOSED = new Types.ObjectId(hexOf(MEMBER, 0xa2));
    const DECOY = new Types.ObjectId(hexOf(MEMBER, 0xa0));
    const ids = (mergeId = 'merge-6405-b') => ({
      mergeId,
      kept: KEPT.toHexString(),
      closed: CLOSED.toHexString(),
    });

    beforeEach(async () => {
      h = harness();
      await h.reset();
      await h.port().ensureRecordIndexes();
      round += 1;
    });

    const run = <T>(fn: (tx: TransactionToken) => Promise<T>) =>
      h.transactions().run(fn);

    /** Committed rows without the timestamps Mongoose stamps on a write. */
    const stored = async (kind: MemberMergeWriteStoreKind): Promise<Row[]> =>
      (await h.stored(kind)).map(withoutStamps);

    /** Stores the three members, the decoy first. */
    const storeMembers = () =>
      h.store('users', member(DECOY), member(KEPT), member(CLOSED));

    /** Every committed row of every store, to compare before and after. */
    const everything = async () => ({
      users: canonical(await stored('users')),
      merges: canonical(await stored('merges')),
      withdraws: canonical(await stored('withdraws')),
      memberships: canonical(await stored('memberships')),
    });

    describe('ensureRecordIndexes', () => {
      it('builds the unique merge_id index, so a committed merge id refuses a second claim', async () => {
        await h.reset();
        await run((tx) => h.port().claimRecord(tx, claimOf(ids('before'))));
        await run((tx) => h.port().claimRecord(tx, claimOf(ids('before'))));
        expect(await stored('merges')).toHaveLength(2);
        await h.reset();

        await h.port().ensureRecordIndexes();
        await run((tx) => h.port().claimRecord(tx, claimOf(ids())));
        await expect(
          run((tx) => h.port().claimRecord(tx, claimOf(ids()))),
        ).rejects.toBeInstanceOf(DuplicateKeyError);
        expect(await stored('merges')).toHaveLength(1);
      });

      it('rejects on a failing store', async () => {
        await expect(h.broken().port.ensureRecordIndexes()).rejects.toThrow();
      });
    });

    describe('findRecord', () => {
      it('answers the committed record under the merge id, not another stored before it', async () => {
        await run((tx) =>
          h.port().claimRecord(tx, claimOf(ids('merge-decoy'))),
        );
        await run((tx) => h.port().claimRecord(tx, claimOf(ids())));

        const record = await h.port().findRecord('merge-6405-b');

        expectPlainRow(record);
        expect(
          pick(
            record as unknown as Row,
            Object.keys(claimedFields(claimOf(ids()))),
          ),
        ).toEqual(claimedFields(claimOf(ids())));
      });

      it('answers null for a merge id no record has', async () => {
        await run((tx) =>
          h.port().claimRecord(tx, claimOf(ids('merge-decoy'))),
        );
        await expect(h.port().findRecord('merge-6405-b')).resolves.toBeNull();
      });

      it('rejects on a failing store instead of answering null', async () => {
        await expect(
          h.broken().port.findRecord('merge-6405-b'),
        ).rejects.toThrow();
      });
    });

    describe('replayScopeRows', () => {
      it('answers the _id and market of each of the two members, and no other member', async () => {
        await h.store(
          'users',
          member(DECOY, { market: 'VN' }),
          member(KEPT, { market: 'TH' }),
          member(CLOSED, { market: 'SG' }),
        );

        const rows = await h
          .port()
          .replayScopeRows(KEPT.toHexString(), CLOSED.toHexString());

        expectPlainRow(rows);
        expect(
          rows
            .map((row) => ({ ...row, _id: String(row._id) }))
            .sort((a, b) => a._id.localeCompare(b._id)),
        ).toEqual([
          { _id: KEPT.toHexString(), market: 'TH' },
          { _id: CLOSED.toHexString(), market: 'SG' },
        ]);
      });

      it('answers only the members that are stored', async () => {
        await h.store('users', member(DECOY), member(CLOSED));
        const rows = await h
          .port()
          .replayScopeRows(KEPT.toHexString(), CLOSED.toHexString());
        expect(rows.map((row) => String(row._id))).toEqual([
          CLOSED.toHexString(),
        ]);
      });

      it('rejects on a failing store instead of answering an empty list', async () => {
        await expect(
          h
            .broken()
            .port.replayScopeRows(KEPT.toHexString(), CLOSED.toHexString()),
        ).rejects.toThrow();
      });
    });

    describe('claimRecord', () => {
      it("inserts the running record with the claim's fields, and answers its id", async () => {
        const recordId = await run((tx) =>
          h.port().claimRecord(tx, claimOf(ids())),
        );

        const [record] = await stored('merges');
        expect(recordId).toMatch(/^[0-9a-f]{24}$/);
        expect(String(record._id)).toBe(recordId);
        expect(
          pick(record, Object.keys(claimedFields(claimOf(ids())))),
        ).toEqual(claimedFields(claimOf(ids())));
      });

      it('commits nothing when the run fails after the claim', async () => {
        await expect(
          run(async (tx) => {
            await h.port().claimRecord(tx, claimOf(ids()));
            throw new PlannedFailure('claim');
          }),
        ).rejects.toBeInstanceOf(PlannedFailure);
        expect(await stored('merges')).toEqual([]);
      });

      it('refuses a merge id a committed record holds with DuplicateKeyError, after one attempt, and commits nothing', async () => {
        await run((tx) => h.port().claimRecord(tx, claimOf(ids())));
        const before = await everything();
        let attempts = 0;

        const outcome = await settledWithin(
          run(async (tx) => {
            attempts += 1;
            return h
              .port()
              .claimRecord(tx, claimOf(ids(), { reason: 'Another reason.' }));
          }),
        );

        expect(outcome.error).toBeInstanceOf(DuplicateKeyError);
        expect(attempts).toBe(1);
        expect(await everything()).toEqual(before);
      });

      it('ends the run on a duplicate even when fn swallows it: nothing of the run commits', async () => {
        await storeMembers();
        await run((tx) => h.port().claimRecord(tx, claimOf(ids())));
        const before = await everything();

        const outcome = await settledWithin(
          run(async (tx) => {
            await h.port().lockMember(tx, KEPT.toHexString());
            await h
              .port()
              .claimRecord(tx, claimOf(ids()))
              .catch(() => undefined);
            return 'swallowed';
          }),
        );

        expect(outcome.error).toBeInstanceOf(DuplicateKeyError);
        expect(await everything()).toEqual(before);
      });

      it("refuses a merge id another open transaction is claiming with MemberMergeBusyError on 'merge_record', after one attempt", async () => {
        const held = gate();
        const first = run(async (tx) => {
          const recordId = await h.port().claimRecord(tx, claimOf(ids()));
          await held.wait();
          return recordId;
        });
        await held.reached;
        let attempts = 0;
        try {
          const outcome = await settledWithin(
            run(async (tx) => {
              attempts += 1;
              return h.port().claimRecord(tx, claimOf(ids()));
            }),
          );
          expect(outcome.error).toBeInstanceOf(MemberMergeBusyError);
          expect((outcome.error as MemberMergeBusyError).on).toBe(
            'merge_record',
          );
          expect(attempts).toBe(1);
        } finally {
          held.open();
        }
        const recordId = await first;
        const records = await stored('merges');
        expect(records.map((row) => String(row._id))).toEqual([recordId]);
      });

      it('rejects on a failing store, as neither a duplicate nor a busy row', async () => {
        const broken = h.broken();
        const answers: string[] = [];
        const outcome = await settledWithin(
          broken.transactions.run(async (tx) => {
            try {
              await broken.port.claimRecord(tx, claimOf(ids()));
              answers.push('resolved');
            } catch (error) {
              answers.push('rejected');
              throw error;
            }
          }),
        );
        expect(answers).toEqual(['rejected']);
        expect(outcome.error).toBeInstanceOf(Error);
        expect(outcome.error).not.toBeInstanceOf(DuplicateKeyError);
        expect(outcome.error).not.toBeInstanceOf(MemberMergeBusyError);
      });
    });

    describe('lockMember', () => {
      it("adds 1 to that member's two lock counters only, and answers the row with the re-check's fields", async () => {
        await storeMembers();

        const row = await run((tx) =>
          h.port().lockMember(tx, KEPT.toHexString()),
        );

        expectPlainRow(row);
        expect(Object.keys(row as Row).sort()).toEqual(
          [...LOCKED_FIELDS].sort(),
        );
        expect(pick(row as Row, LOCKED_FIELDS)).toEqual(
          pick(member(KEPT), LOCKED_FIELDS),
        );
        const users = await stored('users');
        expect(byId(users, KEPT)).toEqual({
          ...member(KEPT),
          withdraw_lock_seq: 5,
          quest_task_award_lock_seq: 8,
        });
        expect(byId(users, DECOY)).toEqual(member(DECOY));
        expect(byId(users, CLOSED)).toEqual(member(CLOSED));
      });

      it('answers null for an id no member has, and changes nothing', async () => {
        await h.store('users', member(DECOY));
        await expect(
          run((tx) => h.port().lockMember(tx, KEPT.toHexString())),
        ).resolves.toBeNull();
        expect(await stored('users')).toEqual([member(DECOY)]);
      });

      it.each(POINTERS_NOT_IDS)(
        'answers a merge pointer that is %s exactly as stored, so the re-check refuses the merge',
        async (_label, pointer) => {
          await h.store(
            'users',
            member(DECOY),
            member(KEPT, { merged_into_user_id: pointer }),
          );

          const row = await run((tx) =>
            h.port().lockMember(tx, KEPT.toHexString()),
          );

          expect(row?.merged_into_user_id).toEqual(pointer);
          expect(memberMergePointer(row?.merged_into_user_id)).toEqual({
            merged: true,
            keptId: null,
          });
        },
      );

      it('commits nothing when the run fails after the lock', async () => {
        await storeMembers();
        const before = await everything();
        await expect(
          run(async (tx) => {
            await h.port().lockMember(tx, KEPT.toHexString());
            throw new PlannedFailure('locks');
          }),
        ).rejects.toBeInstanceOf(PlannedFailure);
        expect(await everything()).toEqual(before);
      });

      it("refuses a member another open transaction is writing with MemberMergeBusyError on 'member', after one attempt", async () => {
        await storeMembers();
        const held = gate();
        const first = run(async (tx) => {
          await h.port().lockMember(tx, KEPT.toHexString());
          await held.wait();
        });
        await held.reached;
        let attempts = 0;
        try {
          const outcome = await settledWithin(
            run(async (tx) => {
              attempts += 1;
              return h.port().lockMember(tx, KEPT.toHexString());
            }),
          );
          expect(outcome.error).toBeInstanceOf(MemberMergeBusyError);
          expect((outcome.error as MemberMergeBusyError).on).toBe('member');
          expect(attempts).toBe(1);
        } finally {
          held.open();
        }
        await first;
        expect(byId(await stored('users'), KEPT)).toMatchObject({
          withdraw_lock_seq: 5,
          quest_task_award_lock_seq: 8,
        });
      });

      it('rejects on a failing store instead of answering null', async () => {
        const broken = h.broken();
        await expectMethodRejectsInRun(broken.transactions, (tx) =>
          broken.port.lockMember(tx, KEPT.toHexString()),
        );
      });
    });

    describe('withdrawalStatusesIn', () => {
      it("answers the status of each of the member's withdrawals under either id form, and nothing else of the row", async () => {
        await h.store(
          'withdraws',
          { user_id: DECOY, status: 'decoy-id', amount_minor: 100 },
          {
            user_id: DECOY.toHexString(),
            status: 'decoy-text',
            amount_minor: 100,
          },
          { user_id: KEPT, status: 'pending', amount_minor: 100 },
          {
            user_id: KEPT.toHexString(),
            status: 'approved',
            amount_minor: 100,
          },
        );

        const rows = await run((tx) =>
          h.port().withdrawalStatusesIn(tx, KEPT.toHexString()),
        );

        expectPlainRow(rows);
        expect(rows.map((row) => Object.keys(row))).toEqual([
          ['status'],
          ['status'],
        ]);
        expect(rows.map((row) => row.status).sort()).toEqual([
          'approved',
          'pending',
        ]);
      });

      it('sees a withdrawal the same run wrote', async () => {
        const rows = await run(async (tx) => {
          await h.storeIn(tx, 'withdraws', {
            user_id: KEPT,
            status: 'processing',
          });
          return h.port().withdrawalStatusesIn(tx, KEPT.toHexString());
        });
        expect(rows).toEqual([{ status: 'processing' }]);
      });

      it('rejects on a failing store instead of answering an empty list', async () => {
        const broken = h.broken();
        await expectMethodRejectsInRun(broken.transactions, (tx) =>
          broken.port.withdrawalStatusesIn(tx, KEPT.toHexString()),
        );
      });
    });

    describe('membershipsIn', () => {
      it("answers at most 10 of the member's rows, with the rule fields only and no id", async () => {
        await h.store(
          'memberships',
          membership(DECOY, 1),
          ...Array.from({ length: 11 }, (_, n) => membership(KEPT, n + 2)),
        );

        const rows = await run((tx) =>
          h.port().membershipsIn(tx, KEPT.toHexString()),
        );

        expectPlainRow(rows);
        expect(rows).toHaveLength(10);
        for (const row of rows) {
          expect(Object.keys(row).sort()).toEqual(
            [...MEMBERSHIP_FIELDS].sort(),
          );
        }
        expect(rows.map((row) => row.provider_entitlement_id)).not.toContain(
          'ent-1',
        );
      });

      it("does not answer a membership stored under the id's hex text: the path holds ObjectIds", async () => {
        if (h.supportsBsonMixedMembershipIds === false) {
          await expect(
            run((tx) => h.port().membershipsIn(tx, KEPT.toHexString())),
          ).resolves.toEqual([]);
          return;
        }
        await h.store('memberships', membership(KEPT.toHexString(), 1));
        await expect(
          run((tx) => h.port().membershipsIn(tx, KEPT.toHexString())),
        ).resolves.toEqual([]);
      });

      it('sees a membership the same run wrote', async () => {
        const rows = await run(async (tx) => {
          await h.storeIn(tx, 'memberships', membership(KEPT, 1));
          return h.port().membershipsIn(tx, KEPT.toHexString());
        });
        expect(rows.map((row) => row.provider_entitlement_id)).toEqual([
          'ent-1',
        ]);
      });

      it('rejects on a failing store instead of answering an empty list', async () => {
        const broken = h.broken();
        await expectMethodRejectsInRun(broken.transactions, (tx) =>
          broken.port.membershipsIn(tx, KEPT.toHexString()),
        );
      });
    });

    describe('keptNameRowIn', () => {
      it("answers the kept account's _id, username, anonymized_at and market only, not another stored before it", async () => {
        await storeMembers();

        const row = await run((tx) =>
          h.port().keptNameRowIn(tx, KEPT.toHexString()),
        );

        expectPlainRow(row);
        expect(row).toEqual(
          pick(member(KEPT), ['_id', 'username', 'anonymized_at', 'market']),
        );
      });

      it('answers null for an id no row has', async () => {
        await h.store('users', member(DECOY));
        await expect(
          run((tx) => h.port().keptNameRowIn(tx, KEPT.toHexString())),
        ).resolves.toBeNull();
      });

      it('sees an account the same run wrote', async () => {
        const row = await run(async (tx) => {
          await h.storeIn(
            tx,
            'users',
            member(KEPT, { username: 'Written in the run' }),
          );
          return h.port().keptNameRowIn(tx, KEPT.toHexString());
        });
        expect(row).toMatchObject({ username: 'Written in the run' });
      });

      it('rejects on a failing store instead of answering null', async () => {
        const broken = h.broken();
        await expectMethodRejectsInRun(broken.transactions, (tx) =>
          broken.port.keptNameRowIn(tx, KEPT.toHexString()),
        );
      });
    });

    describe('inviterRowIn', () => {
      const FRIEND = new Types.ObjectId(hexOf(MEMBER, 0xa3));

      it("answers the member's _id, referred_by and merge pointer only, not another stored before it", async () => {
        await h.store(
          'users',
          member(DECOY, { referred_by: CLOSED.toHexString() }),
          member(KEPT, { referred_by: FRIEND.toHexString() }),
        );

        const row = await run((tx) =>
          h.port().inviterRowIn(tx, KEPT.toHexString()),
        );

        expectPlainRow(row);
        expect(row).toEqual({
          _id: KEPT,
          referred_by: FRIEND.toHexString(),
          merged_into_user_id: null,
        });
      });

      it('answers a merge pointer to an account as that account id', async () => {
        await h.store('users', member(CLOSED, { merged_into_user_id: KEPT }));

        await expect(
          run((tx) => h.port().inviterRowIn(tx, CLOSED.toHexString())),
        ).resolves.toEqual({ _id: CLOSED, merged_into_user_id: KEPT });
      });

      it('answers a merge pointer that is not an id exactly as stored, for the walk to refuse', async () => {
        await h.store(
          'users',
          member(CLOSED, { merged_into_user_id: 'not-an-id' }),
        );

        await expect(
          run((tx) => h.port().inviterRowIn(tx, CLOSED.toHexString())),
        ).resolves.toEqual({ _id: CLOSED, merged_into_user_id: 'not-an-id' });
      });

      it('answers null for an id no row has', async () => {
        await h.store('users', member(DECOY));
        await expect(
          run((tx) => h.port().inviterRowIn(tx, KEPT.toHexString())),
        ).resolves.toBeNull();
      });

      it('sees a member the same run wrote', async () => {
        const row = await run(async (tx) => {
          await h.storeIn(
            tx,
            'users',
            member(KEPT, { referred_by: FRIEND.toHexString() }),
          );
          return h.port().inviterRowIn(tx, KEPT.toHexString());
        });
        expect(row).toMatchObject({ referred_by: FRIEND.toHexString() });
      });

      it('rejects on a failing store instead of answering null', async () => {
        const broken = h.broken();
        await expectMethodRejectsInRun(broken.transactions, (tx) =>
          broken.port.inviterRowIn(tx, KEPT.toHexString()),
        );
      });

      describe('under the merge loop check', () => {
        /**
         * The check `friendsMover` runs before a friend moves: does the
         * kept account's inviter chain reach the friend? Every hop is read
         * through this port, in the run.
         */
        const keptChainReaches = (
          tx: TransactionToken,
          friend: Types.ObjectId,
        ) =>
          inviterChainReaches(
            mergedReferredByReader({
              keptId: KEPT,
              closedId: CLOSED,
              inviterRow: (id) => h.port().inviterRowIn(tx, id.toHexString()),
            }),
            KEPT.toHexString(),
            friend.toHexString(),
          );

        it('finds a loop through an inviter link the same run wrote', async () => {
          await h.store(
            'users',
            member(FRIEND, { referred_by: CLOSED.toHexString() }),
          );

          await expect(
            run(async (tx) => {
              await h.storeIn(
                tx,
                'users',
                member(KEPT, { referred_by: FRIEND.toHexString() }),
              );
              return keptChainReaches(tx, FRIEND);
            }),
          ).resolves.toBe(true);
        });

        it('reads the closed account as merged into the kept one, so a chain through it stops there', async () => {
          // The kept account was invited by the closed one, which was
          // invited by the friend. Once merged, that chain is the kept
          // account itself, so the friend may move.
          await h.store(
            'users',
            member(KEPT, { referred_by: CLOSED.toHexString() }),
            member(CLOSED, { referred_by: FRIEND.toHexString() }),
            member(FRIEND),
          );

          await expect(run((tx) => keptChainReaches(tx, FRIEND))).resolves.toBe(
            false,
          );
        });

        it('refuses a merge link it cannot follow instead of reading it as not merged', async () => {
          await h.store(
            'users',
            member(KEPT, { referred_by: DECOY.toHexString() }),
            member(DECOY, { merged_into_user_id: 'not-an-id' }),
            member(FRIEND),
          );

          await expect(
            run((tx) => keptChainReaches(tx, FRIEND)),
          ).rejects.toThrow(MergedAccountUnresolvedError);
        });
      });
    });

    describe('pointClosedAtKept', () => {
      it('points the closed account at the kept one and ends its sessions, changing nothing else', async () => {
        await storeMembers();

        await expect(
          run((tx) =>
            h
              .port()
              .pointClosedAtKept(
                tx,
                KEPT.toHexString(),
                CLOSED.toHexString(),
                NOW,
              ),
          ),
        ).resolves.toBe('pointed');

        const users = await stored('users');
        expect(byId(users, CLOSED)).toEqual({
          ...member(CLOSED),
          merged_into_user_id: KEPT,
          sessions_revoked_at: NOW,
          session_version: 4,
        });
        expect(byId(users, DECOY)).toEqual(member(DECOY));
        expect(byId(users, KEPT)).toEqual(member(KEPT));
      });

      it('points a closed account that stores no pointer field at all', async () => {
        const withoutPointer = member(CLOSED);
        delete withoutPointer.merged_into_user_id;
        await h.store('users', withoutPointer);
        await expect(
          run((tx) =>
            h
              .port()
              .pointClosedAtKept(
                tx,
                KEPT.toHexString(),
                CLOSED.toHexString(),
                NOW,
              ),
          ),
        ).resolves.toBe('pointed');
        expect(byId(await stored('users'), CLOSED)).toMatchObject({
          merged_into_user_id: KEPT,
        });
      });

      it("answers 'stale' and changes nothing for a closed account that already stores a pointer", async () => {
        await h.store(
          'users',
          member(DECOY),
          member(CLOSED, { merged_into_user_id: DECOY }),
        );
        const before = await everything();
        await expect(
          run((tx) =>
            h
              .port()
              .pointClosedAtKept(
                tx,
                KEPT.toHexString(),
                CLOSED.toHexString(),
                NOW,
              ),
          ),
        ).resolves.toBe('stale');
        expect(await everything()).toEqual(before);
      });

      it.each(POINTERS_NOT_IDS)(
        "answers 'stale' and changes nothing for a closed account whose stored pointer is %s",
        async (_label, pointer) => {
          await h.store(
            'users',
            member(DECOY),
            member(CLOSED, { merged_into_user_id: pointer }),
          );
          const before = await everything();
          await expect(
            run((tx) =>
              h
                .port()
                .pointClosedAtKept(
                  tx,
                  KEPT.toHexString(),
                  CLOSED.toHexString(),
                  NOW,
                ),
            ),
          ).resolves.toBe('stale');
          expect(await everything()).toEqual(before);
        },
      );

      it("answers 'stale' for an id no account has", async () => {
        await h.store('users', member(DECOY));
        await expect(
          run((tx) =>
            h
              .port()
              .pointClosedAtKept(
                tx,
                KEPT.toHexString(),
                CLOSED.toHexString(),
                NOW,
              ),
          ),
        ).resolves.toBe('stale');
        expect(await stored('users')).toEqual([member(DECOY)]);
      });

      it('commits nothing when the run fails after the pointer', async () => {
        await storeMembers();
        const before = await everything();
        await expect(
          run(async (tx) => {
            await h
              .port()
              .pointClosedAtKept(
                tx,
                KEPT.toHexString(),
                CLOSED.toHexString(),
                NOW,
              );
            throw new PlannedFailure('pointer');
          }),
        ).rejects.toBeInstanceOf(PlannedFailure);
        expect(await everything()).toEqual(before);
      });

      it("rejects on a failing store instead of answering 'stale'", async () => {
        const broken = h.broken();
        await expectMethodRejectsInRun(broken.transactions, (tx) =>
          broken.port.pointClosedAtKept(
            tx,
            KEPT.toHexString(),
            CLOSED.toHexString(),
            NOW,
          ),
        );
      });
    });

    describe('listClosedOnKept', () => {
      it("adds the closed id to the kept account's merged_account_ids once, keeping the ids it holds", async () => {
        const held = new Types.ObjectId(hexOf(MEMBER, 0xb1));
        await h.store(
          'users',
          member(DECOY),
          member(KEPT, { merged_account_ids: [held] }),
        );

        await expect(
          run((tx) =>
            h
              .port()
              .listClosedOnKept(tx, KEPT.toHexString(), CLOSED.toHexString()),
          ),
        ).resolves.toBe('listed');
        await expect(
          run((tx) =>
            h
              .port()
              .listClosedOnKept(tx, KEPT.toHexString(), CLOSED.toHexString()),
          ),
        ).resolves.toBe('listed');

        const users = await stored('users');
        expect(byId(users, KEPT)).toEqual(
          member(KEPT, { merged_account_ids: [held, CLOSED] }),
        );
        expect(byId(users, DECOY)).toEqual(member(DECOY));
      });

      it("answers 'missing' for an id no account has", async () => {
        await h.store('users', member(DECOY));
        await expect(
          run((tx) =>
            h
              .port()
              .listClosedOnKept(tx, KEPT.toHexString(), CLOSED.toHexString()),
          ),
        ).resolves.toBe('missing');
        expect(await stored('users')).toEqual([member(DECOY)]);
      });

      it('commits nothing when the run fails after the list', async () => {
        await storeMembers();
        const before = await everything();
        await expect(
          run(async (tx) => {
            await h
              .port()
              .listClosedOnKept(tx, KEPT.toHexString(), CLOSED.toHexString());
            throw new PlannedFailure('list');
          }),
        ).rejects.toBeInstanceOf(PlannedFailure);
        expect(await everything()).toEqual(before);
      });

      it("rejects on a failing store instead of answering 'missing'", async () => {
        const broken = h.broken();
        await expectMethodRejectsInRun(broken.transactions, (tx) =>
          broken.port.listClosedOnKept(
            tx,
            KEPT.toHexString(),
            CLOSED.toHexString(),
          ),
        );
      });
    });

    describe('finishRecord', () => {
      const finishedFields = (finish: MemberMergeFinish): Row => ({
        status: 'done',
        merged_at: finish.mergedAt,
        moved: finish.moved,
        result: finish.result,
        audit: finish.audit,
        moved_ids: finish.movedIds,
        removed_ids: finish.removedIds,
        moved_ids_truncated: finish.movedIdsTruncated,
        late_sweep_due: true,
      });

      it("stores that record as done with the finish's fields and late_sweep_due, and no other record", async () => {
        const decoyId = await run((tx) =>
          h.port().claimRecord(tx, claimOf(ids('merge-decoy'))),
        );
        const recordId = await run((tx) =>
          h.port().claimRecord(tx, claimOf(ids())),
        );

        await expect(
          run((tx) => h.port().finishRecord(tx, recordId, finishOf(ids()))),
        ).resolves.toBe('done');

        const merges = await stored('merges');
        const record = byId(merges, recordId);
        expect(
          pick(record, Object.keys(finishedFields(finishOf(ids())))),
        ).toEqual(finishedFields(finishOf(ids())));
        expect(pick(record, ['merge_id', 'reason', 'started_at'])).toEqual(
          pick(claimedFields(claimOf(ids())), [
            'merge_id',
            'reason',
            'started_at',
          ]),
        );
        expect(byId(merges, decoyId)).toMatchObject({ status: 'running' });
        expect(byId(merges, decoyId)).not.toHaveProperty('late_sweep_due');
      });

      it("answers 'stale' and changes nothing for a record that is not running", async () => {
        const recordId = new Types.ObjectId(hexOf(RECORD, 1));
        await h.store('merges', {
          _id: recordId,
          ...claimedFields(claimOf(ids())),
          status: 'done',
        });
        const before = await everything();
        await expect(
          run((tx) =>
            h.port().finishRecord(tx, recordId.toHexString(), finishOf(ids())),
          ),
        ).resolves.toBe('stale');
        expect(await everything()).toEqual(before);
      });

      it("answers 'stale' for an id no record has", async () => {
        await run((tx) =>
          h.port().claimRecord(tx, claimOf(ids('merge-decoy'))),
        );
        const before = await everything();
        await expect(
          run((tx) =>
            h.port().finishRecord(tx, hexOf(RECORD, 2), finishOf(ids())),
          ),
        ).resolves.toBe('stale');
        expect(await everything()).toEqual(before);
      });

      it('commits nothing when the run fails after the finish', async () => {
        const recordId = await run((tx) =>
          h.port().claimRecord(tx, claimOf(ids())),
        );
        const before = await everything();
        await expect(
          run(async (tx) => {
            await h.port().finishRecord(tx, recordId, finishOf(ids()));
            throw new PlannedFailure('finish');
          }),
        ).rejects.toBeInstanceOf(PlannedFailure);
        expect(await everything()).toEqual(before);
      });

      it("rejects on a failing store instead of answering 'stale'", async () => {
        const broken = h.broken();
        await expectMethodRejectsInRun(broken.transactions, (tx) =>
          broken.port.finishRecord(tx, hexOf(RECORD, 1), finishOf(ids())),
        );
      });
    });

    describe('the merge in one run', () => {
      it.each(STEPS)(
        'rollback: a failure after the %s leaves every row as it was',
        async (step) => {
          await storeMembers();
          const before = await everything();

          await expect(
            run((tx) => mergeIn(h.port(), tx, ids(), { failAfter: step })),
          ).rejects.toBeInstanceOf(PlannedFailure);

          expect(await everything()).toEqual(before);
        },
      );

      it('commits every write of a merge that does not fail', async () => {
        await storeMembers();

        const recordId = await run((tx) => mergeIn(h.port(), tx, ids()));

        const users = await stored('users');
        expect(byId(users, KEPT)).toEqual(
          member(KEPT, {
            withdraw_lock_seq: 5,
            quest_task_award_lock_seq: 8,
            merged_account_ids: [CLOSED],
          }),
        );
        expect(byId(users, CLOSED)).toEqual(
          member(CLOSED, {
            withdraw_lock_seq: 5,
            quest_task_award_lock_seq: 8,
            merged_into_user_id: KEPT,
            sessions_revoked_at: NOW,
            session_version: 4,
          }),
        );
        expect(byId(users, DECOY)).toEqual(member(DECOY));
        const merges = await stored('merges');
        expect(merges.map((row) => String(row._id))).toEqual([recordId]);
        expect(merges[0]).toMatchObject({
          status: 'done',
          late_sweep_due: true,
        });
      });

      it("the 11000 lock and replay: a second merge with the same merge id is refused, answers the first merge's record, and writes nothing", async () => {
        await storeMembers();
        await run((tx) => mergeIn(h.port(), tx, ids()));
        const first = await h.port().findRecord('merge-6405-b');
        const before = await everything();
        let attempts = 0;

        const outcome = await settledWithin(
          run(async (tx) => {
            attempts += 1;
            return mergeIn(h.port(), tx, ids());
          }),
        );

        expect(outcome.error).toBeInstanceOf(DuplicateKeyError);
        expect(attempts).toBe(1);
        const replay = await h.port().findRecord('merge-6405-b');
        expect(replay).toEqual(first);
        expect(replay).toMatchObject({
          status: 'done',
          result: finishOf(ids()).result,
        });
        expect(await everything()).toEqual(before);
      });

      it('two workers merging the same pair at once: one merge, one duplicate, one stored record (5 rounds)', async () => {
        for (let n = 1; n <= 5; n += 1) {
          const kept = new Types.ObjectId(hexOf(MEMBER, 0x100 * round + 2 * n));
          const closed = new Types.ObjectId(
            hexOf(MEMBER, 0x100 * round + 2 * n + 1),
          );
          const pair = {
            mergeId: `merge-race-${round}-${n}`,
            kept: kept.toHexString(),
            closed: closed.toHexString(),
          };
          await h.store('users', member(kept), member(closed));
          const bothIn = gate();
          let inside = 0;

          const worker = async (): Promise<'merged' | 'duplicate'> => {
            for (let attempt = 1; attempt <= 100; attempt += 1) {
              try {
                await run((tx) =>
                  mergeIn(h.port(), tx, pair, {
                    pause: async () => {
                      inside += 1;
                      if (inside === 1)
                        await Promise.race([bothIn.wait(), delay(200)]);
                      else bothIn.open();
                    },
                  }),
                );
                return 'merged';
              } catch (error) {
                if (error instanceof DuplicateKeyError) {
                  const record = await h.port().findRecord(pair.mergeId);
                  if (record?.status !== 'done')
                    throw new Error('no finished record');
                  return 'duplicate';
                }
                if (!(error instanceof MemberMergeBusyError)) throw error;
                bothIn.open();
                await delay(10 * attempt);
              }
            }
            throw new Error('a worker never settled');
          };

          const outcomes = await Promise.all([worker(), worker()]);

          expect(outcomes.sort()).toEqual(['duplicate', 'merged']);
          const records = (await stored('merges')).filter(
            (row) => row.merge_id === pair.mergeId,
          );
          expect(records).toHaveLength(1);
          expect(records[0]).toMatchObject({ status: 'done' });
          const users = await stored('users');
          expect(byId(users, kept)).toEqual(
            member(kept, {
              withdraw_lock_seq: 5,
              quest_task_award_lock_seq: 8,
              merged_account_ids: [closed],
            }),
          );
          expect(byId(users, closed)).toEqual(
            member(closed, {
              withdraw_lock_seq: 5,
              quest_task_award_lock_seq: 8,
              merged_into_user_id: kept,
              sessions_revoked_at: NOW,
              session_version: 4,
            }),
          );
        }
      });
    });
  });
}
