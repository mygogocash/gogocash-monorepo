import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Logger,
  NotFoundException,
  NotImplementedException,
} from '@nestjs/common';
import type { Model } from 'mongoose';
import { Types } from 'mongoose';

import {
  ADMIN_V2_MEMBER_MERGE_ACCOUNT_BUSY_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
  ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_DELETION_SCHEDULED_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_ERASED_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_KEY_REUSE_CODE,
  ADMIN_V2_MEMBER_MERGE_KEY_REUSE_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE,
  ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_MARKET_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE,
  ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_RESULT_READ_ACTION,
  ADMIN_V2_MEMBER_MERGE_RUNNING_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_UNAVAILABLE_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_UNKNOWN_KEPT_NAME,
  ADMIN_V2_MEMBER_MERGE_WITHDRAWAL_MESSAGE,
  adminV2MemberMergeAlreadyMessage,
  adminV2MemberMergeDisabledMessage,
  adminV2MemberMergeFrozenMessage,
  type AdminV2MemberMergeResponse,
} from '@gogocash/contracts';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  MEMBER_MERGE_COLLECTION_INVENTORY,
  MEMBER_MERGE_MOVE_FIELDS,
} from './member-merge-collection-inventory';
import { MemberMergeTrail } from './member-merge-record-movers';
import {
  MEMBER_MERGE_MOVERS,
  emptyMemberMergeMoved,
  memberMergeFieldsWithoutMover,
  type MemberMergeMover,
} from './member-merge-movers';
import {
  MemberMergeRetryLaterException,
  runMemberMerge,
  type MemberMergeWriteDeps,
  type MemberMergeWriteInput,
} from './member-merge-write';
import { MongoMemberMergeWriteAdapter } from './member-merge-write.mongo.adapter';
import { FIXTURE_NOW, IDS } from './testing/fake-member-merge-store';
import {
  FakeTxCollection,
  fakeTxConnection,
  fakeTxModel,
  gate,
  type Doc,
  type Op,
} from './testing/fake-member-merge-tx';

/**
 * #4336 slice B1: the safety frame of the merge write, against an in-memory
 * store with transactions, write conflicts and the unique `merge_id` index
 * (see the fake's header). The movers here are stand-ins that claim every
 * `move` field of the inventory and move nothing, so a run shows exactly
 * what the frame itself writes.
 */

const ALICE = IDS.alice.toHexString();
const BEN = IDS.ben.toHexString();
const NOK = IDS.nok.toHexString();
const KEPT = IDS.kept.toHexString();
const ACTOR = { id: 'admin-1', label: 'super.admin' };

function store() {
  FakeTxCollection.sessions = [];
  const ops: Op[] = [];
  const users = new FakeTxCollection('users', ops);
  const merges = new FakeTxCollection('member_merges', ops, ['merge_id']);
  const withdraws = new FakeTxCollection('withdraws', ops);
  const memberships = new FakeTxCollection('memberships', ops);
  const activity = new FakeTxCollection('admin_activity_events', ops);
  // Personal-data read rows (`appendRead`): written outside any transaction.
  const reads: Doc[] = [];
  const person = (id: Types.ObjectId, username: string, extra: Doc = {}) => ({
    _id: id,
    username,
    market: 'TH',
    wallet_frozen: false,
    anonymized_at: null,
    deletion_requested_at: null,
    deletion_scheduled_for: null,
    withdraw_lock_seq: 0,
    quest_task_award_lock_seq: 0,
    ...extra,
  });
  users.seed(
    person(IDS.alice, 'Alice Smith'),
    // A pre-#1890 account: no market, read as Thailand.
    person(IDS.ben, 'Ben Lee', { market: undefined }),
    person(IDS.nok, 'Nok P.'),
    person(IDS.kept, 'Kept Account'),
    person(IDS.linh, 'Linh V.', { market: 'VN' }),
  );
  // Ben has one unfinished withdrawal, under his string id (#2867).
  withdraws.seed(
    { user_id: BEN, status: 'pending', amount: 100 },
    { user_id: IDS.alice, status: 'paid', amount: 50 },
  );
  memberships.seed({
    user_id: IDS.alice,
    source: 'revenuecat',
    status: 'active',
    provider_entitlement_id: 'gogopass',
    provider_environment: 'production',
    provider_status: 'active',
    will_renew: true,
    end_date: new Date('2027-01-15T00:00:00.000Z'),
  });
  // #6405 Part 6b: the real adapter and the real `MongoTransactionAdapter`
  // over the same stand-ins.
  const deps: MemberMergeWriteDeps = {
    writePort: new MongoMemberMergeWriteAdapter(
      fakeTxModel(users) as never,
      fakeTxModel(merges) as never,
      fakeTxModel(withdraws) as never,
      fakeTxModel(memberships) as never,
    ),
    transactions: new MongoTransactionAdapter(fakeTxConnection() as never),
    memberMergeModel: fakeTxModel(merges) as unknown as Model<never>,
    adminActivity: {
      appendRequired: async (input, session) => {
        await fakeTxModel(activity).create([input as Doc], {
          session: session as never,
        });
      },
      appendRequiredInTx: async (input, tx) => {
        await fakeTxModel(activity).create([input as Doc], {
          session: (tx ? mongoSessionOf(tx) : undefined) as never,
        });
      },
      appendRead: async (entry) => {
        reads.push(entry as unknown as Doc);
      },
    },
    movers: noopMovers(),
  };
  return { ops, users, merges, withdraws, memberships, activity, reads, deps };
}

/** Claims every `move` field, moves nothing; `pause` holds it mid-transaction. */
function noopMovers(pause?: () => Promise<void>): MemberMergeMover[] {
  return [
    {
      fields: MEMBER_MERGE_MOVE_FIELDS,
      move: async () => {
        await pause?.();
        return {};
      },
    },
  ];
}

function input(
  overrides: Partial<MemberMergeWriteInput> = {},
): MemberMergeWriteInput {
  return {
    keptUserId: ALICE,
    closedUserId: BEN,
    reason: 'One person signed up twice.',
    mergeId: 'merge-1',
    pictures: [{ fileName: 'id-card.jpg', contentType: 'image/jpeg' }],
    actor: ACTOR,
    // Specs pass head office themselves; the write has no default (#5601
    // follow-up 21).
    access: HQ_ACCESS,
    now: FIXTURE_NOW,
    ...overrides,
  };
}

type Store = ReturnType<typeof store>;

function user(s: Store, id: Types.ObjectId): Doc {
  const [row] = s.users.committed({ _id: id });
  return row;
}

/** Everything a run can change, to compare before and after. */
function state(s: Store) {
  return {
    users: s.users.committed(),
    merges: s.merges.committed(),
    withdraws: s.withdraws.committed(),
    memberships: s.memberships.committed(),
    activity: s.activity.committed(),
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
 * The replay's coded 403 (#4336, review L1 on #5671): the merge under this id
 * went through, only its result is withheld, so the page keeps the id.
 */
const REPLAY_WITHHELD = {
  code: ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE,
  message: ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_MESSAGE,
};

/** Every other 403 here: the plain out-of-scope refusal, with no code. */
function expectPlainOutOfScope(failure: unknown): void {
  expect(failure).toBeInstanceOf(ForbiddenException);
  expect((failure as ForbiddenException).getResponse()).toEqual(
    new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE).getResponse(),
  );
}

function expectReplayWithheld(failure: unknown): void {
  expect(failure).toBeInstanceOf(ForbiddenException);
  expect((failure as ForbiddenException).getResponse()).toEqual(
    REPLAY_WITHHELD,
  );
}

const SAVED_SWITCH = process.env.MEMBER_MERGE_ENABLED;
const SAVED_RC = process.env.REVENUECAT_ACCEPTED_ENVIRONMENT;
beforeEach(() => {
  process.env.MEMBER_MERGE_ENABLED = '1';
  delete process.env.REVENUECAT_ACCEPTED_ENVIRONMENT;
});
afterAll(() => {
  if (SAVED_SWITCH === undefined) delete process.env.MEMBER_MERGE_ENABLED;
  else process.env.MEMBER_MERGE_ENABLED = SAVED_SWITCH;
  if (SAVED_RC === undefined)
    delete process.env.REVENUECAT_ACCEPTED_ENVIRONMENT;
  else process.env.REVENUECAT_ACCEPTED_ENVIRONMENT = SAVED_RC;
});

describe('member merge write frame (#4336 slice B1)', () => {
  let s: Store;
  beforeEach(() => {
    s = store();
  });

  describe('cannot merge without moving', () => {
    it("with slice B2's movers (the move:C rows have none) it still refuses 501 before it reads or writes anything", async () => {
      // Push devices have a mover (#4336 slice C movers); memberships,
      // pilot slots, consent and identities wait on founder decisions.
      const cRows = MEMBER_MERGE_COLLECTION_INVENTORY.filter(
        (row) =>
          row.disposition === 'move' &&
          row.slice === 'C' &&
          row.field !==
            'notification/schemas/push-device.schema.ts::PushDevice.user_id',
      ).map((row) => row.field);
      expect(cRows).toHaveLength(4);
      expect(memberMergeFieldsWithoutMover(MEMBER_MERGE_MOVERS)).toEqual(cRows);
      const before = state(s);
      const run = runMemberMerge({ ...s.deps, movers: undefined }, input());
      await expect(run).rejects.toThrow(
        new NotImplementedException(ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE),
      );
      expect(s.ops).toEqual([]);
      expect(state(s)).toEqual(before);
    });

    it('refuses while even one move field has no mover', async () => {
      const partial: MemberMergeMover[] = [
        { fields: MEMBER_MERGE_MOVE_FIELDS.slice(1), move: async () => ({}) },
      ];
      await expect(
        runMemberMerge({ ...s.deps, movers: partial }, input()),
      ).rejects.toThrow(NotImplementedException);
      expect(s.ops).toEqual([]);
      expect(user(s, IDS.ben).merged_into_user_id).toBeUndefined();
    });

    it('refuses 403 while the switch is off, before any read', async () => {
      process.env.MEMBER_MERGE_ENABLED = '0';
      await expect(runMemberMerge(s.deps, input())).rejects.toThrow(
        new ForbiddenException(ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE),
      );
      expect(s.ops).toEqual([]);
    });

    // #5199 review L6: `deps.movers` is for specs. Outside Jest a caller that
    // passes stand-in movers claiming every field still gets the 501.
    it.each(['production', 'development', undefined])(
      'outside tests (NODE_ENV %s), injected movers are refused 501 before any read',
      async (nodeEnv) => {
        const saved = process.env.NODE_ENV;
        if (nodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = nodeEnv;
        try {
          const before = state(s);
          await expect(runMemberMerge(s.deps, input())).rejects.toThrow(
            new NotImplementedException(
              ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE,
            ),
          );
          expect(s.ops).toEqual([]);
          expect(state(s)).toEqual(before);
        } finally {
          if (saved === undefined) delete process.env.NODE_ENV;
          else process.env.NODE_ENV = saved;
        }
      },
    );
  });

  describe('a merge through the frame with movers that move nothing', () => {
    it('answers 201 and changes only the record, the pointer, the lock counters and one activity entry', async () => {
      const before = state(s);
      const answer = await runMemberMerge(s.deps, input());

      expect(answer).toEqual({
        mergeId: 'merge-1',
        duplicate: false,
        mergedAt: FIXTURE_NOW.toISOString(),
        mergedBy: 'super.admin',
        keptUserId: ALICE,
        keptName: 'Alice Smith',
        closedUserId: BEN,
        closedLabel: 'Merged into Alice Smith',
        reason: 'One person signed up twice.',
        pictures: [{ fileName: 'id-card.jpg', contentType: 'image/jpeg' }],
        moved: emptyMemberMergeMoved(),
        activityAction: ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
      });
      const after = state(s);
      expect(after.withdraws).toEqual(before.withdraws);
      expect(after.memberships).toEqual(before.memberships);
      // Users: Ben's pointer, Alice's list of the accounts merged into her
      // (#4336 slice C review round 3 MR3-6, the same transaction), both
      // lock counters, and Ben's sessions ended (slice B2, the #5196
      // contract item 1). Nothing sets `disabled`: that would refuse Ben's
      // sign-ins before they forward to Alice.
      const bump = (row: Doc) => ({
        ...row,
        withdraw_lock_seq: 1,
        quest_task_award_lock_seq: 1,
      });
      expect(after.users).toEqual(
        before.users.map((row) => {
          if ((row._id as Types.ObjectId).equals(IDS.alice)) {
            return { ...bump(row), merged_account_ids: [IDS.ben] };
          }
          if ((row._id as Types.ObjectId).equals(IDS.ben)) {
            return {
              ...bump(row),
              merged_into_user_id: IDS.alice,
              session_version: 1,
              sessions_revoked_at: FIXTURE_NOW,
            };
          }
          return row;
        }),
      );
      expect(user(s, IDS.ben)).not.toHaveProperty('disabled');
      expect(after.merges).toEqual([
        expect.objectContaining({
          merge_id: 'merge-1',
          status: 'done',
          kept_user_id: IDS.alice,
          closed_user_id: IDS.ben,
          merged_by_id: 'admin-1',
          merged_at: FIXTURE_NOW,
          result: expect.objectContaining({ mergeId: 'merge-1' }),
          // #4336 slice B2 review M1 and L3: the late sweep's marker and
          // the audit counts, written in the same transaction. Movers that
          // move nothing: every collection counts 0 and lists no id.
          late_sweep_due: true,
          audit: new MemberMergeTrail().audit(),
          moved_ids: new MemberMergeTrail().movedIds(),
          moved_ids_truncated: [],
        }),
      ]);
      expect(after.activity).toEqual([
        expect.objectContaining({
          actor_type: 'admin',
          actor_id: 'admin-1',
          action: ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
          entity_type: 'user',
          entity_id: ALICE,
          metadata: expect.objectContaining({
            merge_id: 'merge-1',
            kept_user_id: ALICE,
            closed_user_id: BEN,
            audit: new MemberMergeTrail().audit(),
          }),
        }),
      ]);
    });

    it('writes every change inside the one transaction (AC 15), and the lookup before it', async () => {
      await runMemberMerge(s.deps, input());
      const writes = s.ops.filter((op) =>
        ['create', 'updateOne', 'findOneAndUpdate'].includes(op.method),
      );
      expect(writes.length).toBeGreaterThan(0);
      expect(writes.every((op) => op.session)).toBe(true);
      const firstInTransaction = s.ops.findIndex((op) => op.session);
      expect(s.ops[firstInTransaction]).toEqual({
        model: 'member_merges',
        method: 'create',
        session: true,
      });
      expect(
        s.ops.findIndex(
          (op) => op.model === 'member_merges' && op.method === 'findOne',
        ),
      ).toBeLessThan(firstInTransaction);
    });
  });

  describe('mergeId rules (contract, #5160 round-3 review F3)', () => {
    it('rule 4: a finished id for the same pair replays 201 duplicate with the first result and writes nothing', async () => {
      const first = await runMemberMerge(s.deps, input());
      const before = state(s);
      const again = await runMemberMerge(
        s.deps,
        input({ now: new Date('2026-11-02T00:00:00Z'), reason: 'Retry.' }),
      );
      expect(again).toEqual({ ...first, duplicate: true });
      expect(state(s)).toEqual(before);
    });

    it('rule 1: the lookup runs before any refusal, so a replay is 201 even once the pair is blocked', async () => {
      const first = await runMemberMerge(s.deps, input());
      s.users.commitUpdate({ _id: IDS.ben }, { wallet_frozen: true });
      s.users.commitUpdate({ _id: IDS.alice }, { anonymized_at: FIXTURE_NOW });
      expect(await runMemberMerge(s.deps, input())).toEqual({
        ...first,
        duplicate: true,
      });
    });

    it.each([
      ['another pair', { keptUserId: ALICE, closedUserId: NOK }],
      [
        'the same pair with the sides swapped',
        { keptUserId: BEN, closedUserId: ALICE },
      ],
    ])('rule 5: the same id for %s is 409', async (_label, pair) => {
      await runMemberMerge(s.deps, input());
      const before = state(s);
      const refusal = await runMemberMerge(s.deps, input(pair)).then(
        () => null,
        (error: unknown) => error,
      );
      expect(refusal).toBeInstanceOf(ConflictException);
      // #5710 round 2: coded, so the admin error kit reads the admin's own
      // earlier try, never "Someone changed it since you opened it".
      expect((refusal as ConflictException).getResponse()).toMatchObject({
        code: ADMIN_V2_MEMBER_MERGE_KEY_REUSE_CODE,
        message: ADMIN_V2_MEMBER_MERGE_KEY_REUSE_MESSAGE,
      });
      expect(ADMIN_V2_MEMBER_MERGE_KEY_REUSE_CODE).toBe('REQUEST_KEY_REUSED');
      expect(state(s)).toEqual(before);
    });

    it('rule 3: a refusal leaves no record, and the same id goes through once the block is gone', async () => {
      s.users.commitUpdate({ _id: IDS.ben }, { wallet_frozen: true });
      await expect(runMemberMerge(s.deps, input())).rejects.toThrow(
        new ConflictException(adminV2MemberMergeFrozenMessage('Ben Lee')),
      );
      expect(s.merges.committed()).toEqual([]);
      s.users.commitUpdate({ _id: IDS.ben }, { wallet_frozen: false });
      const answer = await runMemberMerge(s.deps, input());
      expect(answer.duplicate).toBe(false);
    });

    it('rule 2: a repeat of an id that is still running is 503 with Retry-After, never a 4xx', async () => {
      const hold = gate();
      const first = runMemberMerge(
        { ...s.deps, movers: noopMovers(hold.wait) },
        input(),
      );
      await waitFor(hold.reached);
      const repeat = await settle(runMemberMerge(s.deps, input()));
      expect(repeat).toBeInstanceOf(MemberMergeRetryLaterException);
      expect((repeat as MemberMergeRetryLaterException).getStatus()).toBe(503);
      expect((repeat as MemberMergeRetryLaterException).message).toBe(
        ADMIN_V2_MEMBER_MERGE_RUNNING_MESSAGE,
      );
      expect((repeat as MemberMergeRetryLaterException).retryAfterSeconds).toBe(
        5,
      );
      hold.open();
      const done = await first;
      expect(await runMemberMerge(s.deps, input())).toEqual({
        ...done,
        duplicate: true,
      });
      expect(s.activity.committed()).toHaveLength(1);
    });

    it('rule 2: a committed record still marked running is 503, not a replay or a 4xx', async () => {
      s.merges.seed({
        merge_id: 'merge-1',
        status: 'running',
        kept_user_id: IDS.alice,
        closed_user_id: IDS.ben,
      });
      await expect(runMemberMerge(s.deps, input())).rejects.toThrow(
        new MemberMergeRetryLaterException(
          ADMIN_V2_MEMBER_MERGE_RUNNING_MESSAGE,
        ),
      );
    });

    it('a merge that commits between the lookup and the claim is replayed, not refused', async () => {
      // The lookup misses; the claim then meets a committed record (E11000).
      s.merges.beforeOp.set('create', () => {
        s.merges.seed({
          merge_id: 'merge-1',
          status: 'done',
          kept_user_id: IDS.alice,
          closed_user_id: IDS.ben,
          result: { mergeId: 'merge-1', keptUserId: ALICE },
        });
      });
      expect(await runMemberMerge(s.deps, input())).toEqual({
        mergeId: 'merge-1',
        keptUserId: ALICE,
        duplicate: true,
      });
      expect(user(s, IDS.ben).merged_into_user_id).toBeUndefined();
    });
  });

  /**
   * Rule 1 and the replay's coded 403 (#4336, review L3 on #5694): only the
   * replay of a finished id answers `MEMBER_MERGE_REPLAY_OUT_OF_SCOPE`. A
   * refusal that answers before the lookup says nothing about an earlier
   * send, so it carries no code even on a retry of a finished id, and the
   * page keeps that id's "sent with no answer" mark. `toThrow(new X(msg))`
   * compares only the message, so each answer is compared whole.
   */
  describe('every refusal before the mergeId lookup carries no code (review L3 on #5694)', () => {
    function withoutScope(): MemberMergeWriteInput {
      const { access: _left, ...rest } = input();
      return rest as MemberMergeWriteInput;
    }

    const cases: [
      string,
      () => void,
      () => Promise<AdminV2MemberMergeResponse>,
      HttpException,
    ][] = [
      [
        'the switch off',
        () => {
          process.env.MEMBER_MERGE_ENABLED = '0';
        },
        () => runMemberMerge(s.deps, input()),
        new ForbiddenException(ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE),
      ],
      [
        'a mover missing',
        () => undefined,
        () => runMemberMerge({ ...s.deps, movers: undefined }, input()),
        new NotImplementedException(ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE),
      ],
      [
        'no admin scope',
        () => undefined,
        () => runMemberMerge(s.deps, withoutScope()),
        new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE),
      ],
      [
        'a kept id that is not one',
        () => undefined,
        () => runMemberMerge(s.deps, input({ keptUserId: 'nope' })),
        new BadRequestException(ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE),
      ],
      [
        'the same account twice',
        () => undefined,
        () =>
          runMemberMerge(s.deps, input({ closedUserId: ALICE.toUpperCase() })),
        new BadRequestException(ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE),
      ],
    ];

    it.each(cases)(
      'a retry of a finished id refused for %s: the plain answer, no code, nothing read or written',
      async (_label, arrange, retry, plain) => {
        await runMemberMerge(s.deps, input());
        const before = state(s);
        const opsBefore = s.ops.length;
        const readsBefore = s.reads.length;
        arrange();
        const failure = await settle(retry());
        expect(failure).toBeInstanceOf(plain.constructor);
        const answer = (failure as HttpException).getResponse();
        expect(answer).toEqual(plain.getResponse());
        expect(answer).not.toHaveProperty('code');
        expect(s.ops.length).toBe(opsBefore);
        expect(s.reads.length).toBe(readsBefore);
        expect(state(s)).toEqual(before);
      },
    );
  });

  /**
   * #5601 follow-ups 21 and 35 (privacy review, "before the switch" 1): the
   * write takes the admin's scope with no default. A caller that leaves it
   * out, or passes one whose two halves disagree, is refused with the
   * out-of-scope 403 before anything is read or written, a retry of a
   * finished id included. It is never read as head office, so the
   * head-office-only MyCashback rule cannot pass by default either.
   */
  describe("the admin's scope is required (#5601 follow-ups 21 and 35)", () => {
    function withoutScope(): MemberMergeWriteInput {
      const { access: _left, ...rest } = input();
      return rest as MemberMergeWriteInput;
    }

    it('a call with no scope at all is refused 403 before anything is read or written', async () => {
      const before = state(s);
      await expect(runMemberMerge(s.deps, withoutScope())).rejects.toThrow(
        new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE),
      );
      expect(s.ops).toEqual([]);
      expect(state(s)).toEqual(before);
      expect(s.reads).toEqual([]);
    });

    it.each([
      ['undefined', undefined],
      ['null', null],
      [
        'a country scope that reads every country',
        { scope: { kind: 'country', countryCodes: ['TH'] }, countrySet: 'all' },
      ],
      [
        'head office with a list of countries',
        { scope: { kind: 'hq' }, countrySet: ['TH'] },
      ],
      [
        'a country scope whose list is not its assignment',
        {
          scope: { kind: 'country', countryCodes: ['VN'] },
          countrySet: ['TH'],
        },
      ],
      ['an unknown kind', { scope: { kind: 'planet' }, countrySet: 'all' }],
    ])(
      'a scope that is %s is refused 403 before anything is read or written',
      async (_label, access) => {
        const before = state(s);
        // Alice and Nok are both stored in Thailand: read as any of these
        // scopes, the pair is in scope, so only the scope's own check refuses.
        await expect(
          runMemberMerge(
            s.deps,
            input({ closedUserId: NOK, access: access as never }),
          ),
        ).rejects.toThrow(new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE));
        expect(s.ops).toEqual([]);
        expect(state(s)).toEqual(before);
      },
    );

    it('a retry of a finished id with no scope is refused, not replayed, and logs no read', async () => {
      await runMemberMerge(s.deps, input());
      const before = state(s);
      const opsBefore = s.ops.length;
      // Refused before the lookup, so it carries no replay code (rule 1).
      expectPlainOutOfScope(
        await settle(runMemberMerge(s.deps, withoutScope())),
      );
      expect(s.ops.length).toBe(opsBefore);
      expect(state(s)).toEqual(before);
      expect(s.reads).toEqual([]);
    });

    it('follow-up 35: a closed account with MyCashback links is never merged by a call with no scope', async () => {
      s.users.commitUpdate(
        { _id: IDS.nok },
        { mycashback_linked_ids: [new Types.ObjectId()] },
      );
      const before = state(s);
      const failure = await settle(
        runMemberMerge(s.deps, { ...withoutScope(), closedUserId: NOK }),
      );
      expect(failure).toEqual(new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE));
      expect(state(s)).toEqual(before);
      expect(user(s, IDS.nok).merged_into_user_id).toBeUndefined();
    });
  });

  /**
   * #5601 follow-up 22 (privacy review 2): a replay answers the stored result,
   * which names both members and holds the reason and the picture names.
   * Rule 1 keeps the lookup first, but the stored pair must be inside the
   * admin's markets, and the replay is logged as a personal-data read before
   * it answers.
   */
  describe('a replay of a finished mergeId is scope-checked and logged (#5601 follow-up 22)', () => {
    const thailand: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const vietnam: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['VN'] },
      countrySet: ['VN'],
    };
    // Alice and Nok are both stored in Thailand.
    const pair = { closedUserId: NOK };

    /** A mover whose after-commit pass records each run. */
    function counted(runs: string[]): MemberMergeMover[] {
      return [
        {
          fields: MEMBER_MERGE_MOVE_FIELDS,
          move: async () => ({}),
          afterCommit: async (context) => {
            runs.push(context.mergeId);
            return { found: 0, moved: {} };
          },
        },
      ];
    }

    it('logs one member.merge_result_viewed read naming both members, never their data, then answers the first result', async () => {
      const first = await runMemberMerge(s.deps, input(pair));
      // The merge itself is a write with its own activity entry, not a read.
      expect(s.reads).toEqual([]);
      const again = await runMemberMerge(
        s.deps,
        input({ ...pair, access: thailand }),
      );
      expect(again).toEqual({ ...first, duplicate: true });
      expect(s.reads).toEqual([
        {
          actor_id: 'admin-1',
          actor_label: 'super.admin',
          action: ADMIN_V2_MEMBER_MERGE_RESULT_READ_ACTION,
          entity_type: 'user',
          entity_id: ALICE,
          summary: 'Replayed a finished account merge',
          metadata: expect.objectContaining({
            result_count: 2,
            subject_ids: [ALICE, NOK],
          }),
        },
      ]);
      const logged = JSON.stringify(s.reads);
      for (const data of [
        'Alice Smith',
        'Nok P.',
        'One person signed up twice.',
        'id-card.jpg',
      ]) {
        expect(logged).not.toContain(data);
      }
    });

    it("coded 403 to an admin outside both accounts' markets: no answer, no read, no after-commit pass", async () => {
      const runs: string[] = [];
      const movers = counted(runs);
      await runMemberMerge({ ...s.deps, movers }, input(pair));
      const before = state(s);
      expectReplayWithheld(
        await settle(
          runMemberMerge(
            { ...s.deps, movers },
            input({ ...pair, access: vietnam }),
          ),
        ),
      );
      expect(s.reads).toEqual([]);
      expect(state(s)).toEqual(before);
      expect(runs).toEqual(['merge-1']);
    });

    it.each([
      ['kept', IDS.alice],
      ['closed', IDS.nok],
    ])(
      'coded 403 when only the %s account is now outside the admin markets',
      async (_label, id) => {
        await runMemberMerge(s.deps, input(pair));
        s.users.commitUpdate({ _id: id }, { market: 'VN' });
        const before = state(s);
        expectReplayWithheld(
          await settle(
            runMemberMerge(s.deps, input({ ...pair, access: thailand })),
          ),
        );
        expect(s.reads).toEqual([]);
        expect(state(s)).toEqual(before);
      },
    );

    it('an account stored with no market is outside a country admin, as on a new merge', async () => {
      // Ben is a pre-#1890 account with no market.
      await runMemberMerge(s.deps, input());
      expectReplayWithheld(
        await settle(runMemberMerge(s.deps, input({ access: thailand }))),
      );
      expect(s.reads).toEqual([]);
    });

    it('a stored account whose row is gone fails closed for a country admin; head office still gets the replay', async () => {
      const gone = new Types.ObjectId();
      s.merges.seed({
        merge_id: 'merge-gone',
        status: 'done',
        kept_user_id: gone,
        closed_user_id: IDS.nok,
        result: { mergeId: 'merge-gone', keptUserId: gone.toHexString() },
      });
      const gonePair = {
        mergeId: 'merge-gone',
        keptUserId: gone.toHexString(),
        closedUserId: NOK,
      };
      expectReplayWithheld(
        await settle(
          runMemberMerge(s.deps, input({ ...gonePair, access: thailand })),
        ),
      );
      expect(s.reads).toEqual([]);
      expect(await runMemberMerge(s.deps, input(gonePair))).toEqual({
        mergeId: 'merge-gone',
        keptUserId: gone.toHexString(),
        duplicate: true,
      });
      expect(s.reads).toHaveLength(1);
    });

    it('head office gets the replay whatever the markets are now, logged', async () => {
      const first = await runMemberMerge(s.deps, input(pair));
      s.users.commitUpdate({ _id: IDS.alice }, { market: 'VN' });
      s.users.commitUpdate({ _id: IDS.nok }, { market: 'VN' });
      expect(await runMemberMerge(s.deps, input(pair))).toEqual({
        ...first,
        duplicate: true,
      });
      expect(s.reads).toHaveLength(1);
    });

    it('rule 2 stands: a committed record still running answers 503 to any admin, never a 4xx, and logs no read', async () => {
      s.merges.seed({
        merge_id: 'merge-1',
        status: 'running',
        kept_user_id: IDS.alice,
        closed_user_id: IDS.nok,
      });
      await expect(
        runMemberMerge(s.deps, input({ ...pair, access: vietnam })),
      ).rejects.toThrow(
        new MemberMergeRetryLaterException(
          ADMIN_V2_MEMBER_MERGE_RUNNING_MESSAGE,
        ),
      );
      expect(s.reads).toEqual([]);
    });

    it('rule 5 stands: another pair under a finished id is 409, with no read logged', async () => {
      await runMemberMerge(s.deps, input(pair));
      await expect(
        runMemberMerge(s.deps, input({ closedUserId: BEN, access: thailand })),
      ).rejects.toThrow(
        new ConflictException(ADMIN_V2_MEMBER_MERGE_KEY_REUSE_MESSAGE),
      );
      expect(s.reads).toEqual([]);
    });

    it('a replay whose read cannot be logged fails with no answer and no after-commit pass', async () => {
      const runs: string[] = [];
      const movers = counted(runs);
      await runMemberMerge({ ...s.deps, movers }, input(pair));
      const adminActivity = {
        ...s.deps.adminActivity,
        appendRead: async () => {
          throw new Error('activity store down');
        },
      };
      await expect(
        runMemberMerge({ ...s.deps, movers, adminActivity }, input(pair)),
      ).rejects.toThrow('activity store down');
      expect(runs).toEqual(['merge-1']);
    });

    it('a merge that commits between the lookup and the claim is answered only inside the admin markets, and logged', async () => {
      // The lookup misses; the claim then meets a committed record (E11000).
      const commitBetween = (target: Store) =>
        target.merges.beforeOp.set('create', () => {
          target.merges.seed({
            merge_id: 'merge-1',
            status: 'done',
            kept_user_id: IDS.alice,
            closed_user_id: IDS.nok,
            result: { mergeId: 'merge-1', keptUserId: ALICE },
          });
        });
      commitBetween(s);
      // The merge under this id went through (another request's commit), so
      // this is the replay's coded 403, not "nothing moved".
      expectReplayWithheld(
        await settle(
          runMemberMerge(s.deps, input({ ...pair, access: vietnam })),
        ),
      );
      expect(s.reads).toEqual([]);
      expect(user(s, IDS.nok).merged_into_user_id).toBeUndefined();

      const fresh = store();
      commitBetween(fresh);
      expect(
        await runMemberMerge(fresh.deps, input({ ...pair, access: thailand })),
      ).toEqual({ mergeId: 'merge-1', keptUserId: ALICE, duplicate: true });
      expect(fresh.reads).toEqual([
        expect.objectContaining({
          action: ADMIN_V2_MEMBER_MERGE_RESULT_READ_ACTION,
          entity_id: ALICE,
        }),
      ]);
    });

    /**
     * #4336, review L2 on #5671: a region admin's replay is checked like a
     * country admin's (mutant A4 skipped it for `kind: 'region'` and passed
     * every test). Alice and Nok are stored in Thailand.
     */
    describe('a region-scoped Super Admin', () => {
      const region = (countrySet: string[]): AdminGeoAccess => ({
        scope: { kind: 'region', regionIds: ['sea'] },
        countrySet,
      });

      it('whose markets hold both accounts gets the replay, with one read row', async () => {
        const runs: string[] = [];
        const movers = counted(runs);
        const first = await runMemberMerge({ ...s.deps, movers }, input(pair));
        const again = await runMemberMerge(
          { ...s.deps, movers },
          input({ ...pair, access: region(['TH', 'VN']) }),
        );
        expect(again).toEqual({ ...first, duplicate: true });
        expect(s.reads).toEqual([
          expect.objectContaining({
            action: ADMIN_V2_MEMBER_MERGE_RESULT_READ_ACTION,
            entity_id: ALICE,
            metadata: expect.objectContaining({ subject_ids: [ALICE, NOK] }),
          }),
        ]);
        expect(runs).toEqual(['merge-1', 'merge-1']);
      });

      it.each([
        ['a region whose markets leave Thailand out', ['VN', 'MY']],
        ['a region that resolves to no market (#5645)', []],
      ])(
        '%s gets the coded 403: no answer, no read, no after-commit pass',
        async (_label, countrySet) => {
          const runs: string[] = [];
          const movers = counted(runs);
          await runMemberMerge({ ...s.deps, movers }, input(pair));
          const before = state(s);
          expectReplayWithheld(
            await settle(
              runMemberMerge(
                { ...s.deps, movers },
                input({ ...pair, access: region(countrySet) }),
              ),
            ),
          );
          expect(s.reads).toEqual([]);
          expect(state(s)).toEqual(before);
          expect(runs).toEqual(['merge-1']);
        },
      );

      it('whose markets hold only the kept account gets the coded 403', async () => {
        await runMemberMerge(s.deps, input(pair));
        s.users.commitUpdate({ _id: IDS.nok }, { market: 'PH' });
        expectReplayWithheld(
          await settle(
            runMemberMerge(
              s.deps,
              input({ ...pair, access: region(['TH', 'VN']) }),
            ),
          ),
        );
        expect(s.reads).toEqual([]);
      });
    });
  });

  describe('one merge per account at a time, in either direction', () => {
    it.each([
      [
        'the same pair with another id',
        { mergeId: 'merge-2' },
        'already_merged',
      ],
      [
        'the opposite direction',
        { mergeId: 'merge-2', keptUserId: BEN, closedUserId: ALICE },
        'already_merged',
      ],
      [
        'a third account into the closed one',
        { mergeId: 'merge-2', keptUserId: KEPT, closedUserId: BEN },
        'already_merged',
      ],
      [
        'the kept account into a third one',
        { mergeId: 'merge-2', keptUserId: KEPT, closedUserId: ALICE },
        'goes through',
      ],
    ])(
      'while one merge runs, %s answers 503; once it commits the retry sees the result',
      async (_label, second, afterwards) => {
        const hold = gate();
        const first = runMemberMerge(
          { ...s.deps, movers: noopMovers(hold.wait) },
          input(),
        );
        await waitFor(hold.reached);
        const during = await settle(runMemberMerge(s.deps, input(second)));
        expect(during).toBeInstanceOf(MemberMergeRetryLaterException);
        expect((during as Error).message).toBe(
          ADMIN_V2_MEMBER_MERGE_ACCOUNT_BUSY_MESSAGE,
        );
        expect(s.merges.committed()).toEqual([]);
        hold.open();
        await first;

        const retry = await settle(runMemberMerge(s.deps, input(second)));
        if (afterwards === 'already_merged') {
          expect(retry).toBeInstanceOf(ConflictException);
          expect((retry as Error).message).toMatch(
            /^Can't merge: this account was merged into /,
          );
          expect(s.merges.committed()).toHaveLength(1);
          expect(s.activity.committed()).toHaveLength(1);
        } else {
          expect((retry as AdminV2MemberMergeResponse).duplicate).toBe(false);
        }
        expect(user(s, IDS.ben).merged_into_user_id).toEqual(IDS.alice);
      },
    );

    it('two writes for one pair sent at the same moment: one merges, the other moves nothing', async () => {
      const results = await Promise.all([
        settle(runMemberMerge(s.deps, input({ mergeId: 'a' }))),
        settle(runMemberMerge(s.deps, input({ mergeId: 'b' }))),
      ]);
      const merged = results.filter(
        (r) => !(r instanceof Error),
      ) as AdminV2MemberMergeResponse[];
      const refused = results.filter((r) => r instanceof Error) as Error[];
      expect(merged).toHaveLength(1);
      expect(refused).toHaveLength(1);
      expect(
        refused[0] instanceof MemberMergeRetryLaterException ||
          refused[0] instanceof ConflictException,
      ).toBe(true);
      expect(s.merges.committed()).toHaveLength(1);
      expect(s.activity.committed()).toHaveLength(1);
      expect(user(s, IDS.alice).withdraw_lock_seq).toBe(1);
    });

    it('two writes with the same id sent at the same moment: one merges, the other is 503 or the replay', async () => {
      const results = await Promise.all([
        settle(runMemberMerge(s.deps, input())),
        settle(runMemberMerge(s.deps, input())),
      ]);
      for (const result of results) {
        if (result instanceof Error) {
          expect(result).toBeInstanceOf(MemberMergeRetryLaterException);
        }
      }
      expect(s.merges.committed()).toHaveLength(1);
      expect(s.activity.committed()).toHaveLength(1);
    });

    it('a change committed to an account after the merge began but before its lock is caught: 503, then the retry sees it', async () => {
      // A freeze lands between the claim (the transaction's first write) and
      // the lock: the lock write conflicts instead of reading a stale row.
      s.users.beforeOp.set('findOneAndUpdate', () => {
        s.users.commitUpdate({ _id: IDS.ben }, { wallet_frozen: true });
      });
      await expect(runMemberMerge(s.deps, input())).rejects.toThrow(
        new MemberMergeRetryLaterException(
          ADMIN_V2_MEMBER_MERGE_ACCOUNT_BUSY_MESSAGE,
        ),
      );
      expect(s.merges.committed()).toEqual([]);
      await expect(runMemberMerge(s.deps, input())).rejects.toThrow(
        new ConflictException(adminV2MemberMergeFrozenMessage('Ben Lee')),
      );
    });

    it('while a merge holds the lock, a withdrawal or freeze on either account conflicts instead of slipping in', async () => {
      const hold = gate();
      const first = runMemberMerge(
        { ...s.deps, movers: noopMovers(hold.wait) },
        input(),
      );
      await waitFor(hold.reached);
      const other = await fakeTxConnection().startSession();
      const freeze = settle(
        other.withTransaction(async () => {
          // What withdrawal creation and a wallet freeze write first.
          s.users.update(
            { _id: IDS.ben },
            { $inc: { withdraw_lock_seq: 1 } },
            other,
          );
          throw Object.assign(new Error('stop'), { code: 1 });
        }),
      );
      // The fake gives up after its retries; the driver would keep retrying
      // until the merge commits, then see the merged account.
      const outcome = (await freeze) as { code?: number };
      expect(outcome.code).toBe(112);
      hold.open();
      await first;
    });
  });

  describe('every block is re-checked on the locked rows inside the transaction (spec AC 4)', () => {
    it.each<[string, (s: Store) => void, string]>([
      [
        'erased',
        (st) =>
          st.users.commitUpdate(
            { _id: IDS.ben },
            { anonymized_at: FIXTURE_NOW },
          ),
        ADMIN_V2_MEMBER_MERGE_ERASED_MESSAGE,
      ],
      [
        'deletion scheduled',
        (st) =>
          st.users.commitUpdate(
            { _id: IDS.alice },
            { deletion_requested_at: FIXTURE_NOW },
          ),
        ADMIN_V2_MEMBER_MERGE_DELETION_SCHEDULED_MESSAGE,
      ],
      [
        'already merged',
        (st) =>
          st.users.commitUpdate(
            { _id: IDS.ben },
            { merged_into_user_id: IDS.kept },
          ),
        adminV2MemberMergeAlreadyMessage('Kept Account'),
      ],
      [
        'already merged, through a pointer that is not an id (fail closed)',
        (st) =>
          st.users.commitUpdate(
            { _id: IDS.ben },
            { merged_into_user_id: 'garbage' },
          ),
        adminV2MemberMergeAlreadyMessage(
          ADMIN_V2_MEMBER_MERGE_UNKNOWN_KEPT_NAME,
        ),
      ],
      [
        'the kept account already merged',
        (st) =>
          st.users.commitUpdate(
            { _id: IDS.alice },
            { merged_into_user_id: IDS.kept },
          ),
        adminV2MemberMergeAlreadyMessage('Kept Account'),
      ],
      // #5199 review L4: the re-check is the only guard on the kept side
      // (the pointer write filters the closed row only).
      [
        'the kept account already merged, through a pointer that is not an id (fail closed)',
        (st) =>
          st.users.commitUpdate(
            { _id: IDS.alice },
            { merged_into_user_id: 'garbage' },
          ),
        adminV2MemberMergeAlreadyMessage(
          ADMIN_V2_MEMBER_MERGE_UNKNOWN_KEPT_NAME,
        ),
      ],
      // #5862 X3 (founder decision #5376): a disabled account on either
      // side, read from the locked row, before the frozen wallet.
      [
        'the kept account disabled',
        (st) => st.users.commitUpdate({ _id: IDS.alice }, { disabled: true }),
        adminV2MemberMergeDisabledMessage('Alice Smith'),
      ],
      [
        'the closed account disabled, and its wallet frozen too (disabled first)',
        (st) =>
          st.users.commitUpdate(
            { _id: IDS.ben },
            { disabled: true, wallet_frozen: true },
          ),
        adminV2MemberMergeDisabledMessage('Ben Lee'),
      ],
      [
        'wallet frozen',
        (st) =>
          st.users.commitUpdate({ _id: IDS.alice }, { wallet_frozen: true }),
        adminV2MemberMergeFrozenMessage('Alice Smith'),
      ],
      [
        'both GoGoPass renewing, the second pass under the string id (L3)',
        (st) =>
          st.memberships.seed({
            user_id: BEN,
            source: 'revenuecat',
            provider_entitlement_id: 'gogopass',
            provider_environment: 'production',
            provider_status: 'active',
            will_renew: true,
            end_date: new Date('2027-02-01T00:00:00.000Z'),
          }),
        ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
      ],
      [
        'outside Thailand',
        (st) => st.users.commitUpdate({ _id: IDS.ben }, { market: 'VN' }),
        ADMIN_V2_MEMBER_MERGE_MARKET_MESSAGE,
      ],
      [
        'a withdrawal in progress on both',
        (st) =>
          st.withdraws.seed({
            user_id: IDS.alice,
            status: 'awaiting_payout_details',
          }),
        ADMIN_V2_MEMBER_MERGE_WITHDRAWAL_MESSAGE,
      ],
    ])(
      '%s: 409 with its message, and nothing moves',
      async (_label, block, message) => {
        block(s);
        const before = state(s);
        await expect(runMemberMerge(s.deps, input())).rejects.toThrow(
          new ConflictException(message),
        );
        expect(state(s)).toEqual(before);
      },
    );

    it('reads the blocks inside the transaction, after the lock', async () => {
      await runMemberMerge(s.deps, input());
      const lock = s.ops.findIndex((op) => op.method === 'findOneAndUpdate');
      const reads = s.ops
        .map((op, index) => ({ ...op, index }))
        .filter((op) => ['withdraws', 'memberships'].includes(op.model));
      expect(reads.length).toBeGreaterThanOrEqual(4);
      for (const read of reads) {
        expect(read.session).toBe(true);
        expect(read.index).toBeGreaterThan(lock);
      }
    });
  });

  describe('an abort leaves nothing behind', () => {
    it('a mover that fails rolls back the record, the pointer, the counters and the activity entry', async () => {
      const before = state(s);
      const failing: MemberMergeMover[] = [
        {
          fields: MEMBER_MERGE_MOVE_FIELDS,
          move: async () => {
            throw new Error('mover failed');
          },
        },
      ];
      await expect(
        runMemberMerge({ ...s.deps, movers: failing }, input()),
      ).rejects.toThrow('mover failed');
      expect(state(s)).toEqual(before);
    });

    it('an activity entry that cannot be written aborts the merge (AC 15)', async () => {
      const before = state(s);
      s.activity.failNext = new Error('activity store down');
      await expect(runMemberMerge(s.deps, input())).rejects.toThrow(
        'activity store down',
      );
      expect(state(s)).toEqual(before);
    });

    it('never overwrites a merged-into pointer that appeared after the re-check: 409, and nothing is kept', async () => {
      const before = state(s);
      // A mover that (wrongly) points the closed account elsewhere.
      const pointing: MemberMergeMover[] = [
        {
          fields: MEMBER_MERGE_MOVE_FIELDS,
          move: async (context) => {
            s.users.update(
              { _id: context.closedId },
              { $set: { merged_into_user_id: IDS.kept } },
              context.session as never,
            );
            return {};
          },
        },
      ];
      await expect(
        runMemberMerge({ ...s.deps, movers: pointing }, input()),
      ).rejects.toThrow(
        new ConflictException(
          adminV2MemberMergeAlreadyMessage(
            ADMIN_V2_MEMBER_MERGE_UNKNOWN_KEPT_NAME,
          ),
        ),
      );
      expect(state(s)).toEqual(before);
    });

    it('runs the movers in order with the locked pair, inside the transaction', async () => {
      const seen: string[] = [];
      const movers: MemberMergeMover[] = [
        {
          fields: MEMBER_MERGE_MOVE_FIELDS.slice(0, 1),
          move: async (context) => {
            seen.push(
              `a:${context.keptId.toHexString()}>${context.closedId.toHexString()}:${context.mergeId}`,
            );
            return { conversions: 3 };
          },
        },
        {
          fields: MEMBER_MERGE_MOVE_FIELDS.slice(1),
          move: async (context) => {
            seen.push(`b:${context.session.inTransaction()}`);
            return { friendsInvited: 2 };
          },
        },
      ];
      const answer = await runMemberMerge({ ...s.deps, movers }, input());
      expect(seen).toEqual([`a:${ALICE}>${BEN}:merge-1`, 'b:true']);
      expect(answer.moved).toEqual({
        ...emptyMemberMergeMoved(),
        conversions: 3,
        friendsInvited: 2,
      });
    });

    it("bumps an existing session_version on the closed account, never the kept one's", async () => {
      s.users.commitUpdate({ _id: IDS.ben }, { session_version: 4 });
      await runMemberMerge(s.deps, input());
      expect(user(s, IDS.ben).session_version).toBe(5);
      expect(user(s, IDS.alice)).not.toHaveProperty('session_version');
      expect(user(s, IDS.alice)).not.toHaveProperty('sessions_revoked_at');
    });

    describe('after the commit (slice B2, #5196 review money L1)', () => {
      function sweeper(log: string[], fail = false): MemberMergeMover[] {
        return [
          {
            fields: MEMBER_MERGE_MOVE_FIELDS,
            move: async () => ({}),
            afterCommit: async (context) => {
              log.push(
                `${context.keptId.toHexString()}>${context.closedId.toHexString()}:${context.mergeId}:${String((context as { session?: unknown }).session)}`,
              );
              if (fail) {
                throw new Error(`store down for ${IDS.ben.toHexString()}`);
              }
              return { found: 1, moved: {} };
            },
          },
        ];
      }

      it('runs each afterCommit once the merge committed, outside the transaction', async () => {
        const log: string[] = [];
        const movers = sweeper(log);
        const answer = await runMemberMerge({ ...s.deps, movers }, input());
        expect(answer.duplicate).toBe(false);
        expect(log).toEqual([`${ALICE}>${BEN}:merge-1:undefined`]);
        expect(user(s, IDS.ben).merged_into_user_id).toEqual(IDS.alice);
      });

      it('runs it again on a replay of the same mergeId', async () => {
        const log: string[] = [];
        const movers = sweeper(log);
        await runMemberMerge({ ...s.deps, movers }, input());
        const again = await runMemberMerge({ ...s.deps, movers }, input());
        expect(again.duplicate).toBe(true);
        expect(log).toHaveLength(2);
      });

      it('never runs it for a refused or aborted merge', async () => {
        const log: string[] = [];
        const movers: MemberMergeMover[] = [
          {
            fields: MEMBER_MERGE_MOVE_FIELDS,
            move: async () => {
              throw new Error('mover failed');
            },
            afterCommit: async () => {
              log.push('ran');
              return { found: 0, moved: {} };
            },
          },
        ];
        await expect(
          runMemberMerge({ ...s.deps, movers }, input()),
        ).rejects.toThrow('mover failed');
        expect(log).toEqual([]);
      });

      it('a mover reports what it moved and left; the counts land in the record and the activity entry, the ids in the record (privacy review M-P1)', async () => {
        const movedId = new Types.ObjectId();
        const movers: MemberMergeMover[] = [
          {
            fields: MEMBER_MERGE_MOVE_FIELDS,
            move: async (context) => {
              if (context.trail) context.trail.conversionHashesLeft += 2;
              context.trail?.moved('withdrawmethods', [movedId]);
              context.trail?.left('withdrawmethods', 1);
              return {};
            },
          },
        ];
        await runMemberMerge({ ...s.deps, movers }, input());
        const audit = s.merges.committed()[0].audit as Record<string, unknown>;
        expect(audit).toMatchObject({
          conversionHashesLeft: 2,
          moved: expect.objectContaining({ withdrawmethods: 1, friends: 0 }),
          left: expect.objectContaining({ withdrawmethods: 1, points: 0 }),
        });
        expect(
          (s.merges.committed()[0].moved_ids as Record<string, string[]>)
            .withdrawmethods,
        ).toEqual([movedId.toHexString()]);
        expect(
          (s.activity.committed()[0].metadata as Record<string, unknown>).audit,
        ).toEqual(audit);
        // The ids stay in the record; the activity entry keeps counts.
        expect(
          s.activity.committed()[0].metadata as Record<string, unknown>,
        ).not.toHaveProperty('moved_ids');
      });

      it('a trail is fresh on each attempt of the transaction', async () => {
        let attempts = 0;
        const movers: MemberMergeMover[] = [
          {
            fields: MEMBER_MERGE_MOVE_FIELDS,
            move: async (context) => {
              attempts += 1;
              context.trail?.moved('friends', [new Types.ObjectId()]);
              return {};
            },
          },
        ];
        await runMemberMerge({ ...s.deps, movers }, input());
        expect(attempts).toBeGreaterThanOrEqual(1);
        expect(
          (s.merges.committed()[0].audit as { moved: Record<string, number> })
            .moved.friends,
        ).toBe(1);
      });

      it('a failing record write after the commit logs the merge id and the error name only (privacy review round 2, L-R5)', async () => {
        const errors = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const moved = new Types.ObjectId().toHexString();
        const movers: MemberMergeMover[] = [
          {
            fields: MEMBER_MERGE_MOVE_FIELDS,
            move: async () => ({}),
            afterCommit: async () => ({
              found: 1,
              moved: { conversions: [moved] },
            }),
          },
        ];
        // The record store fails only for the late append, after the commit.
        const memberMergeModel = {
          ...(s.deps.memberMergeModel as unknown as Record<string, unknown>),
          collection: {
            findOne: async () => {
              throw new Error(`store down for ${IDS.ben.toHexString()}`);
            },
          },
        } as unknown as MemberMergeWriteDeps['memberMergeModel'];
        try {
          const answer = await runMemberMerge(
            { ...s.deps, memberMergeModel, movers },
            input(),
          );
          expect(answer.duplicate).toBe(false);
          expect(errors.mock.calls.map((call) => call[0])).toEqual([
            'member merge merge-1: the after-commit record failed (Error)',
          ]);
          for (const call of errors.mock.calls) {
            expect(JSON.stringify(call)).not.toMatch(/store down|[0-9a-f]{24}/);
          }
        } finally {
          errors.mockRestore();
        }
      });

      it('a failing afterCommit logs the merge id and the error name only (privacy review L-P5)', async () => {
        const errors = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        try {
          await runMemberMerge(
            { ...s.deps, movers: sweeper([], true) },
            input(),
          );
          expect(errors.mock.calls.map((call) => call[0])).toEqual([
            'member merge merge-1: the after-commit move failed (Error); the late sweep runs it again',
          ]);
          for (const call of errors.mock.calls) {
            expect(JSON.stringify(call)).not.toMatch(/store down|[0-9a-f]{24}/);
          }
        } finally {
          errors.mockRestore();
        }
      });

      it('a failing afterCommit is logged, and the 201 stands', async () => {
        const log: string[] = [];
        const answer = await runMemberMerge(
          { ...s.deps, movers: sweeper(log, true) },
          input(),
        );
        expect(answer.duplicate).toBe(false);
        expect(log).toHaveLength(1);
        expect(s.merges.committed()).toEqual([
          expect.objectContaining({ merge_id: 'merge-1', status: 'done' }),
        ]);
      });
    });

    // #5199 review L5: a later mover may not overwrite an earlier mover's
    // figure in the audit entry and the stored answer.
    it('two movers reporting the same `moved` key abort the merge, and nothing is kept', async () => {
      const before = state(s);
      const movers: MemberMergeMover[] = [
        {
          fields: MEMBER_MERGE_MOVE_FIELDS.slice(0, 1),
          move: async () => ({ walletBalance: 120.5, conversions: 3 }),
        },
        {
          fields: MEMBER_MERGE_MOVE_FIELDS.slice(1),
          move: async () => ({ walletBalance: 7 }),
        },
      ];
      await expect(
        runMemberMerge({ ...s.deps, movers }, input()),
      ).rejects.toThrow('member merge: two movers report moved.walletBalance');
      expect(state(s)).toEqual(before);
    });

    // #5199 review round 2, F4 (L5b): a key reported as `undefined` still
    // counts, or it would silently blank the first mover's figure.
    it('a second mover reporting the same `moved` key as undefined also aborts the merge', async () => {
      const before = state(s);
      const movers: MemberMergeMover[] = [
        {
          fields: MEMBER_MERGE_MOVE_FIELDS.slice(0, 1),
          move: async () => ({ walletBalance: 120.5 }),
        },
        {
          fields: MEMBER_MERGE_MOVE_FIELDS.slice(1),
          move: async () => ({ walletBalance: undefined }),
        },
      ];
      await expect(
        runMemberMerge({ ...s.deps, movers }, input()),
      ).rejects.toThrow('member merge: two movers report moved.walletBalance');
      expect(state(s)).toEqual(before);
    });
  });

  describe('refusals before the transaction and on the locked rows', () => {
    it.each([
      ['not hex', { keptUserId: 'nope' }, ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE],
      [
        'the same account twice',
        { closedUserId: ALICE.toUpperCase() },
        ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE,
      ],
    ])(
      '400 for an id that is %s, before any read',
      async (_label, bad, message) => {
        await expect(runMemberMerge(s.deps, input(bad))).rejects.toThrow(
          new BadRequestException(message),
        );
        expect(s.ops).toEqual([]);
      },
    );

    it('404 for an unknown member, with no record left', async () => {
      await expect(
        runMemberMerge(
          s.deps,
          input({ closedUserId: IDS.missing.toHexString() }),
        ),
      ).rejects.toThrow(
        new NotFoundException(ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE),
      );
      expect(s.merges.committed()).toEqual([]);
    });

    /**
     * Founder decision, 6 Nov 2026 (privacy review L-P1): moving MyCashback
     * links needs a head-office admin. A scoped Super Admin gets a coded 403
     * before anything moves; without links, scoped admins keep the market
     * rule.
     */
    describe('a merge that moves MyCashback links needs head office', () => {
      const thailand: AdminGeoAccess = {
        scope: { kind: 'country', countryCodes: ['TH'] },
        countrySet: ['TH'],
      };
      const sea: AdminGeoAccess = {
        scope: { kind: 'region', regionIds: ['sea'] },
        countrySet: ['TH', 'VN'],
      };
      // Alice and Nok are both stored in Thailand, inside every access here.
      const linkNok = () =>
        s.users.commitUpdate(
          { _id: IDS.nok },
          { mycashback_linked_ids: [new Types.ObjectId()] },
        );
      const pair = { closedUserId: NOK };

      it.each([
        ['a country-scoped', thailand],
        ['a region-scoped', sea],
      ])(
        '%s Super Admin gets a coded 403, and nothing is kept',
        async (_label, access) => {
          linkNok();
          const before = state(s);
          const failure = await settle(
            runMemberMerge(s.deps, input({ ...pair, access })),
          );
          expect(failure).toBeInstanceOf(ForbiddenException);
          expect((failure as ForbiddenException).getResponse()).toEqual({
            code: ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE,
            message: ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_MESSAGE,
          });
          expect(state(s)).toEqual(before);
          // Refused on the locked row, before the blocks read anything.
          expect(s.ops.filter((op) => op.model === 'withdraws')).toEqual([]);
        },
      );

      it('head office merges an account with MyCashback links', async () => {
        linkNok();
        const answer = await runMemberMerge(s.deps, input(pair));
        expect(answer.duplicate).toBe(false);
      });

      it('a scoped Super Admin still merges when there are no links to move', async () => {
        const answer = await runMemberMerge(
          s.deps,
          input({ ...pair, access: thailand }),
        );
        expect(answer.duplicate).toBe(false);
      });

      it("the kept account's own links do not need head office", async () => {
        s.users.commitUpdate(
          { _id: IDS.alice },
          { mycashback_linked_ids: [new Types.ObjectId()] },
        );
        const answer = await runMemberMerge(
          s.deps,
          input({ ...pair, access: thailand }),
        );
        expect(answer.duplicate).toBe(false);
      });

      it('an empty list is no links', async () => {
        s.users.commitUpdate({ _id: IDS.nok }, { mycashback_linked_ids: [] });
        const answer = await runMemberMerge(
          s.deps,
          input({ ...pair, access: thailand }),
        );
        expect(answer.duplicate).toBe(false);
      });
    });

    it('403 for a member outside the admin markets, with nothing left', async () => {
      const vietnam: AdminGeoAccess = {
        scope: { kind: 'country', countryCodes: ['VN'] },
        countrySet: ['VN'],
      };
      const before = state(s);
      // A new merge, not a replay: the plain 403, never the replay's code.
      expectPlainOutOfScope(
        await settle(runMemberMerge(s.deps, input({ access: vietnam }))),
      );
      expect(state(s)).toEqual(before);
    });

    // #5199 review L4: the kept account is inside the admin's markets, only
    // the closed one is outside, so the closed account's own check answers.
    it('403 when only the closed account is outside the admin markets, with nothing left', async () => {
      const vietnam: AdminGeoAccess = {
        scope: { kind: 'country', countryCodes: ['VN'] },
        countrySet: ['VN'],
      };
      const before = state(s);
      expectPlainOutOfScope(
        await settle(
          runMemberMerge(
            s.deps,
            input({
              keptUserId: IDS.linh.toHexString(),
              closedUserId: ALICE,
              access: vietnam,
            }),
          ),
        ),
      );
      expect(state(s)).toEqual(before);
    });

    it('503 while the merge record index cannot be built; nothing is claimed', async () => {
      s.merges.failNext = new Error('createIndexes failed');
      await expect(runMemberMerge(s.deps, input())).rejects.toThrow(
        new MemberMergeRetryLaterException(
          ADMIN_V2_MEMBER_MERGE_UNAVAILABLE_MESSAGE,
        ),
      );
      expect(s.merges.committed()).toEqual([]);
    });
  });
});

async function waitFor(condition: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200 && !condition(); tries += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  if (!condition()) throw new Error('condition never held');
}
