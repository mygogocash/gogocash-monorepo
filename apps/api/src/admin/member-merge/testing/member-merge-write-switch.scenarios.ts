import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  ADMIN_V2_MEMBER_MERGE_ACCOUNT_BUSY_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE,
  ADMIN_V2_MEMBER_MERGE_RUNNING_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_UNAVAILABLE_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_UNKNOWN_KEPT_NAME,
  ADMIN_V2_MEMBER_MERGE_WITHDRAWAL_MESSAGE,
  adminV2MemberMergeAlreadyMessage,
  type AdminV2MemberMergeResponse,
} from '@gogocash/contracts';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { HQ_ACCESS, type AdminGeoAccess } from '../../scope/admin-geo-scope';
import { MEMBER_MERGE_MOVE_FIELDS } from '../member-merge-collection-inventory';
import { emptyMemberMergeMoved } from '../member-merge-movers';
import {
  MemberMergeRetryLaterException,
  type runMemberMerge,
  type MemberMergeWriteDeps,
  type MemberMergeWriteInput,
} from '../member-merge-write';
import type { MemberMergeWritePort } from '../member-merge-write.port';
import type {
  MemberMergeWriteContractHarness,
  MemberMergeWriteStoreKind,
} from '../member-merge-write.port.contract';

/**
 * #6405 Part 6b: `runMemberMerge` (`member-merge-write.ts`) on
 * `MemberMergeWritePort` and `TransactionPort`. The write-port contract pins
 * each adapter method; these scenarios pin what the write asks of the port
 * and how it answers what the port says: each moved call's arguments and
 * order, the two refusals that end a run (a busy row, the claim's
 * duplicate), the three named answers (`'stale'`, `'missing'`, `'stale'`)
 * and a failing method, with nothing committed after a refusal.
 *
 * They run beside the contract on both legs: in CI on the real adapter over
 * in-memory models (`member-merge-write.port.contract.fake.spec.ts`) and on
 * a replica set (`member-merge-write.port.contract.mongo.spec.ts`). The
 * busy-row cases hold a real open transaction on the row; the named answers
 * and the failing methods are spied answers of the real adapter.
 *
 * The record model the deps still carry (the late trail's, #6405 Part 5
 * PR D) throws on any use: the movers here move nothing and have no
 * after-commit pass, so the write must never reach it.
 */

type Row = Record<string, unknown>;

/** A fixed 24-hex id in lower case: `6405b6`, the kind, then the row number. */
const hexOf = (kind: number, n: number): string =>
  `6405b6${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;

const NOW = new Date('2026-12-05T08:00:00.000Z');
const EARLIER = new Date('2026-11-01T03:00:00.000Z');
const ACTOR = { id: 'admin-6405', label: 'super.admin' };
const THAILAND: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

/** The port methods the write calls; `ensureRecordIndexes` first. */
const PORT_METHODS = [
  'ensureRecordIndexes',
  'findRecord',
  'replayScopeRows',
  'claimRecord',
  'lockMember',
  'withdrawalStatusesIn',
  'membershipsIn',
  'keptNameRowIn',
  'inviterRowIn',
  'pointClosedAtKept',
  'listClosedOnKept',
  'finishRecord',
] as const;
type PortMethod = (typeof PORT_METHODS)[number];

/** One call the write made: the method, its token (or none) and its other arguments. */
type PortCall = { method: PortMethod; tx: unknown; args: unknown[] };

/** Methods whose first argument is the run's token. */
const IN_RUN: ReadonlySet<PortMethod> = new Set([
  'claimRecord',
  'lockMember',
  'withdrawalStatusesIn',
  'membershipsIn',
  'keptNameRowIn',
  'inviterRowIn',
  'pointClosedAtKept',
  'listClosedOnKept',
  'finishRecord',
]);

const member = (id: Types.ObjectId, over: Row = {}): Row => ({
  _id: id,
  username: `Member ${id.toHexString().slice(-4)}`,
  market: 'TH',
  wallet_frozen: false,
  disabled: false,
  anonymized_at: null,
  deletion_requested_at: null,
  deletion_scheduled_for: null,
  merged_into_user_id: null,
  mycashback_linked_ids: [],
  merged_account_ids: [],
  withdraw_lock_seq: 4,
  quest_task_award_lock_seq: 7,
  session_version: 3,
  sessions_revoked_at: EARLIER,
  ...over,
});

/** A renewing GoGoPass, as the both-pass block reads it. */
const renewingPass = (userId: Types.ObjectId): Row => ({
  user_id: userId,
  source: 'revenuecat',
  status: 'active',
  provider_entitlement_id: 'gogopass',
  provider_environment: 'production',
  provider_status: 'active',
  will_renew: true,
  end_date: new Date('2027-02-01T00:00:00.000Z'),
});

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
          Object.entries(withoutStamps(row)).sort(([a], [b]) =>
            a.localeCompare(b),
          ),
        ),
      ),
    )
    .sort();

const byId = (rows: Row[], id: Types.ObjectId): Row | undefined =>
  rows.find((row) => String(row._id) === id.toHexString());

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

async function settle<T>(promise: Promise<T>): Promise<T | Error> {
  try {
    return await promise;
  } catch (error) {
    return error as Error;
  }
}

/**
 * The merge runner comes in from the spec: the #5862 501 gate
 * (`member-merge-501-gate.spec.ts`) fails on any non-spec source that calls
 * the write itself, and this helper is not a spec.
 */
type MemberMergeRunner = (
  deps: MemberMergeWriteDeps,
  input: MemberMergeWriteInput,
) => ReturnType<typeof runMemberMerge>;

export function describeMemberMergeWriteSwitch(
  name: string,
  harness: () => MemberMergeWriteContractHarness,
  runMerge: MemberMergeRunner,
): void {
  describe(`member merge write on MemberMergeWritePort (#6405 Part 6b): ${name}`, () => {
    // Closed sorts before kept, so the locks go closed first (hex order).
    const CLOSED = new Types.ObjectId(hexOf(1, 0xb1));
    const KEPT = new Types.ObjectId(hexOf(1, 0xb2));
    const OTHER = new Types.ObjectId(hexOf(1, 0xb3));
    const ABROAD = new Types.ObjectId(hexOf(1, 0xb4));
    const MERGE_ID = 'merge-6405-6b';

    let h: MemberMergeWriteContractHarness;
    let port: MemberMergeWritePort;
    let calls: PortCall[];
    let appended: Row[];
    let reads: Row[];
    const savedSwitch = process.env.MEMBER_MERGE_ENABLED;

    beforeAll(() => {
      process.env.MEMBER_MERGE_ENABLED = '1';
    });
    afterAll(() => {
      if (savedSwitch === undefined) delete process.env.MEMBER_MERGE_ENABLED;
      else process.env.MEMBER_MERGE_ENABLED = savedSwitch;
    });

    beforeEach(async () => {
      h = harness();
      await h.reset();
      // Built on another adapter instance: the write's once-per-port memo
      // and the spies below see only `port`. A held transaction then never
      // waits on an index build.
      await h.port().ensureRecordIndexes();
      port = h.port();
      calls = [];
      appended = [];
      reads = [];
      // Every port method is spied on with the real answer let through.
      for (const method of PORT_METHODS) {
        const real = (
          port[method] as (...args: unknown[]) => Promise<unknown>
        ).bind(port);
        jest.spyOn(port, method).mockImplementation(((...args: unknown[]) => {
          calls.push(
            IN_RUN.has(method)
              ? { method, tx: args[0], args: args.slice(1) }
              : { method, tx: undefined, args },
          );
          return real(...args);
        }) as never);
      }
      await h.store('users', member(CLOSED), member(KEPT), member(OTHER));
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    const deps = (): MemberMergeWriteDeps => ({
      writePort: port,
      transactions: h.transactions(),
      memberMergeModel: new Proxy(
        {},
        {
          get: (_target, key) => {
            throw new Error(
              `the write reached the record model (${String(key)}) itself, not through MemberMergeWritePort`,
            );
          },
        },
      ) as never,
      adminActivity: {
        appendRequired: async (entry) => {
          appended.push(entry as unknown as Row);
        },
        appendRequiredInTx: async (entry) => {
          appended.push(entry as unknown as Row);
        },
        appendRead: async (entry) => {
          reads.push(entry as unknown as Row);
        },
      },
      movers: [{ fields: MEMBER_MERGE_MOVE_FIELDS, move: async () => ({}) }],
    });

    const input = (
      over: Partial<MemberMergeWriteInput> = {},
    ): MemberMergeWriteInput => ({
      keptUserId: KEPT.toHexString(),
      closedUserId: CLOSED.toHexString(),
      reason: 'One person signed up twice.',
      mergeId: MERGE_ID,
      pictures: [{ fileName: 'id-card.jpg', contentType: 'image/jpeg' }],
      actor: ACTOR,
      access: HQ_ACCESS,
      now: NOW,
      ...over,
    });

    const merge = (over: Partial<MemberMergeWriteInput> = {}) =>
      runMerge(deps(), input(over));

    const stored = async (kind: MemberMergeWriteStoreKind) =>
      (await h.stored(kind)).map(withoutStamps);

    const everything = async () => ({
      users: canonical(await h.stored('users')),
      merges: canonical(await h.stored('merges')),
      withdraws: canonical(await h.stored('withdraws')),
      memberships: canonical(await h.stored('memberships')),
    });

    const methodsCalled = () => calls.map((call) => call.method);
    const callsOf = (method: PortMethod) =>
      calls.filter((call) => call.method === method);

    /** Spies the next answer of one method, after the beforeEach spy. */
    const answerNext = (method: PortMethod, answer: () => Promise<unknown>) =>
      (jest.mocked(port[method]) as jest.Mock).mockImplementationOnce(
        (...args: unknown[]) => {
          calls.push(
            IN_RUN.has(method)
              ? { method, tx: args[0], args: args.slice(1) }
              : { method, tx: undefined, args },
          );
          return answer();
        },
      );

    describe('a merge that goes through', () => {
      it('sends the claim, both locks in hex order, the re-check reads, the pointer, the list and the finish through the port, in one run', async () => {
        const answer = await merge();

        expect(methodsCalled()).toEqual([
          'ensureRecordIndexes',
          'findRecord',
          'claimRecord',
          'lockMember',
          'lockMember',
          'withdrawalStatusesIn',
          'membershipsIn',
          'withdrawalStatusesIn',
          'membershipsIn',
          'pointClosedAtKept',
          'listClosedOnKept',
          'finishRecord',
        ]);
        expect(callsOf('findRecord')[0].args).toEqual([MERGE_ID]);
        expect(callsOf('claimRecord')[0].args).toEqual([
          {
            mergeId: MERGE_ID,
            keptId: KEPT.toHexString(),
            closedId: CLOSED.toHexString(),
            mergedById: ACTOR.id,
            mergedByLabel: ACTOR.label,
            reason: 'One person signed up twice.',
            pictures: [{ fileName: 'id-card.jpg', contentType: 'image/jpeg' }],
            startedAt: NOW,
            moved: emptyMemberMergeMoved(),
          },
        ]);
        expect(callsOf('lockMember').map((call) => call.args)).toEqual([
          [CLOSED.toHexString()],
          [KEPT.toHexString()],
        ]);
        expect(
          calls
            .filter(
              (call) =>
                call.method === 'withdrawalStatusesIn' ||
                call.method === 'membershipsIn',
            )
            .map((call) => call.args),
        ).toEqual([
          [KEPT.toHexString()],
          [KEPT.toHexString()],
          [CLOSED.toHexString()],
          [CLOSED.toHexString()],
        ]);
        expect(callsOf('pointClosedAtKept')[0].args).toEqual([
          KEPT.toHexString(),
          CLOSED.toHexString(),
          NOW,
        ]);
        expect(callsOf('listClosedOnKept')[0].args).toEqual([
          KEPT.toHexString(),
          CLOSED.toHexString(),
        ]);
        const recordId = await (jest.mocked(port.claimRecord).mock.results[0]
          .value as Promise<string>);
        const { duplicate, ...result } = answer;
        expect(duplicate).toBe(false);
        expect(callsOf('finishRecord')[0].args).toEqual([
          recordId,
          {
            mergedAt: NOW,
            moved: emptyMemberMergeMoved(),
            result,
            audit: expect.any(Object),
            movedIds: expect.any(Object),
            removedIds: expect.any(Object),
            movedIdsTruncated: [],
          },
        ]);
        // One run: every in-run method got the same live token.
        const tokens = new Set(
          calls.filter((call) => IN_RUN.has(call.method)).map((c) => c.tx),
        );
        expect(tokens.size).toBe(1);

        expect(answer).toMatchObject({
          mergeId: MERGE_ID,
          mergedAt: NOW.toISOString(),
          mergedBy: ACTOR.label,
          keptUserId: KEPT.toHexString(),
          closedUserId: CLOSED.toHexString(),
        });
        const users = await stored('users');
        expect(byId(users, CLOSED)).toEqual(
          member(CLOSED, {
            withdraw_lock_seq: 5,
            quest_task_award_lock_seq: 8,
            merged_into_user_id: KEPT,
            sessions_revoked_at: NOW,
            session_version: 4,
          }),
        );
        expect(byId(users, KEPT)).toEqual(
          member(KEPT, {
            withdraw_lock_seq: 5,
            quest_task_award_lock_seq: 8,
            merged_account_ids: [CLOSED],
          }),
        );
        expect(byId(users, OTHER)).toEqual(member(OTHER));
        const merges = await stored('merges');
        expect(merges).toHaveLength(1);
        expect(String(merges[0]._id)).toBe(recordId);
        expect(merges[0]).toMatchObject({
          merge_id: MERGE_ID,
          status: 'done',
          result,
          late_sweep_due: true,
        });
        expect(appended).toHaveLength(1);
      });

      it('hands the movers a loop-check read that goes through the port, in the same run (#9101)', async () => {
        const rows: unknown[] = [];
        await runMerge(
          {
            ...deps(),
            movers: [
              {
                fields: MEMBER_MERGE_MOVE_FIELDS,
                move: async (context) => {
                  rows.push(await context.inviterRow?.(KEPT));
                  return {};
                },
              },
            ],
          },
          input(),
        );

        expect(callsOf('inviterRowIn').map((call) => call.args)).toEqual([
          [KEPT.toHexString()],
        ]);
        const tokens = new Set(
          calls.filter((call) => IN_RUN.has(call.method)).map((c) => c.tx),
        );
        expect(tokens.size).toBe(1);
        expect(rows).toEqual([{ _id: KEPT, merged_into_user_id: null }]);
      });

      it('builds the record index once per port, before the first claim', async () => {
        await merge();
        await merge({
          mergeId: `${MERGE_ID}-second`,
          keptUserId: KEPT.toHexString(),
          closedUserId: OTHER.toHexString(),
        });

        expect(callsOf('ensureRecordIndexes')).toHaveLength(1);
        expect(methodsCalled().indexOf('ensureRecordIndexes')).toBeLessThan(
          methodsCalled().indexOf('claimRecord'),
        );
      });

      it('lets an unsent withdrawal on the closed member alone through: the re-check reads each member under its own id', async () => {
        await h.store('withdraws', {
          user_id: CLOSED.toHexString(),
          status: 'pending',
        });

        const answer = await merge();

        expect(answer.duplicate).toBe(false);
      });

      it('lets a renewing GoGoPass on the closed member alone through: the re-check reads each member under its own id', async () => {
        await h.store('memberships', renewingPass(CLOSED));

        const answer = await merge();

        expect(answer.duplicate).toBe(false);
      });
    });

    describe('a replay', () => {
      it('reads the finished record and both members through the port, and answers it as a duplicate without a claim', async () => {
        const first = await merge();
        calls.length = 0;

        const again = await merge();

        expect(again).toEqual({ ...first, duplicate: true });
        expect(methodsCalled()).toEqual(['findRecord', 'replayScopeRows']);
        expect(callsOf('findRecord')[0].args).toEqual([MERGE_ID]);
        expect(callsOf('replayScopeRows')[0].args).toEqual([
          KEPT.toHexString(),
          CLOSED.toHexString(),
        ]);
        expect(reads).toHaveLength(1);
      });

      it('refuses 403 out of scope when the stored closed member is outside the admin markets', async () => {
        await h.store('users', member(ABROAD, { market: 'VN' }));
        await h.store('merges', {
          merge_id: MERGE_ID,
          status: 'done',
          kept_user_id: KEPT,
          closed_user_id: ABROAD,
          result: { mergeId: MERGE_ID, keptUserId: KEPT.toHexString() },
        });

        const refusal = await settle(
          merge({ closedUserId: ABROAD.toHexString(), access: THAILAND }),
        );

        expect(refusal).toBeInstanceOf(ForbiddenException);
        expect((refusal as ForbiddenException).getResponse()).toMatchObject({
          code: ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE,
        });
        expect(reads).toEqual([]);
      });

      it("replays a merge id committed between the lookup and the claim: the claim's duplicate, read again through findRecord", async () => {
        const first = await merge();
        const before = await everything();
        calls.length = 0;
        // The lookup misses the record, as if it committed just after.
        answerNext('findRecord', async () => null);

        const again = await merge();

        expect(again).toEqual({ ...first, duplicate: true });
        expect(methodsCalled()).toEqual([
          'findRecord',
          'claimRecord',
          'findRecord',
          'replayScopeRows',
        ]);
        expect(await everything()).toEqual(before);
      });
    });

    describe('refusals end the run and commit nothing', () => {
      it('answers 503 still running, after one attempt, while another open transaction claims the merge id', async () => {
        const held = gate();
        const transactions = h.transactions();
        const holder = transactions.run(async (tx: TransactionToken) => {
          const id = await h.port().claimRecord(tx, {
            mergeId: MERGE_ID,
            keptId: KEPT.toHexString(),
            closedId: CLOSED.toHexString(),
            mergedById: 'admin-other',
            mergedByLabel: 'other.admin',
            reason: 'Held open.',
            pictures: [],
            startedAt: NOW,
            moved: emptyMemberMergeMoved(),
          });
          await held.wait();
          return id;
        });
        await held.reached;
        const before = await everything();
        let refusal: unknown;
        try {
          refusal = await settle(merge());
        } finally {
          held.open();
        }

        expect(refusal).toEqual(
          new MemberMergeRetryLaterException(
            ADMIN_V2_MEMBER_MERGE_RUNNING_MESSAGE,
          ),
        );
        expect(refusal).toBeInstanceOf(MemberMergeRetryLaterException);
        expect(callsOf('claimRecord')).toHaveLength(1);
        expect(callsOf('lockMember')).toEqual([]);
        // Only the holder's record commits, once it lets go.
        const holderId = await holder;
        const after = await everything();
        expect(after.users).toEqual(before.users);
        expect(after.withdraws).toEqual(before.withdraws);
        expect(after.memberships).toEqual(before.memberships);
        expect((await stored('merges')).map((row) => String(row._id))).toEqual([
          holderId,
        ]);
      });

      it('answers 503 account busy, after one attempt, while another open transaction writes a member', async () => {
        const held = gate();
        const holder = h.transactions().run(async (tx: TransactionToken) => {
          await h.port().lockMember(tx, KEPT.toHexString());
          await held.wait();
        });
        await held.reached;
        const before = await everything();
        let refusal: unknown;
        try {
          refusal = await settle(merge());
        } finally {
          held.open();
        }
        await holder;

        expect(refusal).toEqual(
          new MemberMergeRetryLaterException(
            ADMIN_V2_MEMBER_MERGE_ACCOUNT_BUSY_MESSAGE,
          ),
        );
        expect(refusal).toBeInstanceOf(MemberMergeRetryLaterException);
        expect(callsOf('claimRecord')).toHaveLength(1);
        expect(await stored('merges')).toEqual([]);
        const users = await stored('users');
        expect(byId(users, CLOSED)).toEqual(member(CLOSED));
        expect(canonical(await h.stored('withdraws'))).toEqual(
          before.withdraws,
        );
      });

      it('passes a duplicate key from a write after the claim through unchanged, with no replay', async () => {
        const before = await everything();
        const duplicate = new DuplicateKeyError();
        answerNext('pointClosedAtKept', async () => {
          throw duplicate;
        });

        const refusal = await settle(merge());

        expect(refusal).toBe(duplicate);
        expect(callsOf('findRecord')).toHaveLength(1);
        expect(await everything()).toEqual(before);
      });

      it("answers 'stale' from pointClosedAtKept with the 409 already-merged message", async () => {
        const before = await everything();
        answerNext('pointClosedAtKept', async () => 'stale');

        const refusal = await settle(merge());

        expect(refusal).toEqual(
          new ConflictException(
            adminV2MemberMergeAlreadyMessage(
              ADMIN_V2_MEMBER_MERGE_UNKNOWN_KEPT_NAME,
            ),
          ),
        );
        expect(refusal).toBeInstanceOf(ConflictException);
        expect(callsOf('listClosedOnKept')).toEqual([]);
        expect(await everything()).toEqual(before);
      });

      it("answers 'missing' from listClosedOnKept with the could-not-list error", async () => {
        const before = await everything();
        answerNext('listClosedOnKept', async () => 'missing');

        const refusal = await settle(merge());

        expect(refusal).toEqual(
          new Error(
            'member merge: the kept account could not list the closed one',
          ),
        );
        expect(callsOf('finishRecord')).toEqual([]);
        expect(await everything()).toEqual(before);
      });

      it("answers 'stale' from finishRecord with the record-changed error", async () => {
        const before = await everything();
        answerNext('finishRecord', async () => 'stale');

        const refusal = await settle(merge());

        expect(refusal).toEqual(
          new Error('member merge record changed inside its transaction'),
        );
        expect(appended).toHaveLength(1);
        expect(await everything()).toEqual(before);
      });

      it('refuses 409 for an unsent withdrawal on each member, read through the port', async () => {
        await h.store(
          'withdraws',
          { user_id: CLOSED.toHexString(), status: 'pending' },
          { user_id: KEPT, status: 'awaiting_payout_details' },
        );
        const before = await everything();

        const refusal = await settle(merge());

        expect(refusal).toEqual(
          new ConflictException(ADMIN_V2_MEMBER_MERGE_WITHDRAWAL_MESSAGE),
        );
        expect(await everything()).toEqual(before);
      });

      it('refuses 409 for two renewing GoGoPass members, read through the port', async () => {
        await h.store('memberships', renewingPass(KEPT), renewingPass(CLOSED));
        const before = await everything();

        const refusal = await settle(merge());

        expect(refusal).toEqual(
          new ConflictException(ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE),
        );
        expect(await everything()).toEqual(before);
      });

      it('refuses 409 naming the account a closed member already went into, read through the port', async () => {
        await h.store(
          'users',
          member(ABROAD, {
            username: 'Already Merged',
            merged_into_user_id: OTHER,
          }),
        );
        const before = await everything();

        const refusal = await settle(
          merge({ closedUserId: ABROAD.toHexString() }),
        );

        expect(callsOf('keptNameRowIn').map((call) => call.args)).toEqual([
          [OTHER.toHexString()],
        ]);
        expect(refusal).toEqual(
          new ConflictException(
            adminV2MemberMergeAlreadyMessage(
              `Member ${OTHER.toHexString().slice(-4)}`,
            ),
          ),
        );
        expect(await everything()).toEqual(before);
      });
    });

    describe('a failing port method', () => {
      it.each([
        'findRecord',
        'claimRecord',
        'lockMember',
        'withdrawalStatusesIn',
        'membershipsIn',
        'keptNameRowIn',
        'pointClosedAtKept',
        'listClosedOnKept',
        'finishRecord',
      ] as const)(
        'rejects the merge with the error of %s, never a default, and commits nothing',
        async (method) => {
          if (method === 'keptNameRowIn') {
            // Read only for a closed member that points somewhere.
            await h.store(
              'users',
              member(ABROAD, { merged_into_user_id: OTHER }),
            );
          }
          const before = await everything();
          const failure = new Error(`store down: ${method}`);
          answerNext(method, async () => {
            throw failure;
          });

          const refusal = await settle(
            merge(
              method === 'keptNameRowIn'
                ? { closedUserId: ABROAD.toHexString() }
                : {},
            ),
          );

          expect(refusal).toBe(failure);
          expect(await everything()).toEqual(before);
        },
      );

      it('rejects the merge with the error of a failing loop-check read, and commits nothing (#9101)', async () => {
        const before = await everything();
        const failure = new Error('store down: inviterRowIn');
        answerNext('inviterRowIn', async () => {
          throw failure;
        });

        const refusal = await settle(
          runMerge(
            {
              ...deps(),
              movers: [
                {
                  fields: MEMBER_MERGE_MOVE_FIELDS,
                  move: async (context) => {
                    await context.inviterRow?.(KEPT);
                    return {};
                  },
                },
              ],
            },
            input(),
          ),
        );

        expect(refusal).toBe(failure);
        expect(await everything()).toEqual(before);
      });

      it('rejects a replay with the error of replayScopeRows, and logs no read', async () => {
        await merge();
        const failure = new Error('store down: replayScopeRows');
        answerNext('replayScopeRows', async () => {
          throw failure;
        });

        const refusal = await settle(merge());

        expect(refusal).toBe(failure);
        expect(reads).toEqual([]);
      });

      it('answers 503 and claims nothing while ensureRecordIndexes fails, then builds it on the next merge', async () => {
        answerNext('ensureRecordIndexes', async () => {
          throw new Error('store down: ensureRecordIndexes');
        });

        const refusal = await settle(merge());

        expect(refusal).toEqual(
          new MemberMergeRetryLaterException(
            ADMIN_V2_MEMBER_MERGE_UNAVAILABLE_MESSAGE,
          ),
        );
        expect(callsOf('claimRecord')).toEqual([]);
        expect(await stored('merges')).toEqual([]);

        const answer: AdminV2MemberMergeResponse = await merge();

        expect(answer.duplicate).toBe(false);
        expect(callsOf('ensureRecordIndexes')).toHaveLength(2);
      });
    });
  });
}
