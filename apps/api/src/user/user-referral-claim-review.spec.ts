jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
}));

import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { UserService } from './user.service';
import { USER_ACCOUNT_PORT_PROVIDER } from './user-account.mongo.adapter';
import { MongoUserErasureAdapter } from './user-erasure.mongo.adapter';
import { UserErasurePort } from './user-erasure.port';
import { USER_SERVICE_AUX_PORT_PROVIDER } from './user-service-aux.mongo.adapter';
import { User } from './schemas/user.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { ReferralVisit } from './schemas/referral-visit.schema';
import { ReferralClaim } from './schemas/referral-claim.schema';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { QuestOutbox } from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { StoredMediaService } from 'src/media/stored-media.service';
import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { settleReferralClaim } from './referral-claim-settle';

/**
 * #3672 — every missing-friend report waits for a person (owner decision
 * 2026-10-18, option 2 on the "เพื่อนที่หายไป" canvas).
 *
 * Before this, a report that found an account credited the friend on the spot
 * on the inviter's word alone, and a report that found nobody was answered Not
 * found at once. Now both are held as Under review, an operator settles them
 * through the existing claim settle path, and the member sees every report
 * with its outcome.
 *
 * One in-memory member collection and one in-memory claim collection back both
 * the filing (UserService) and the settling (settleReferralClaim, the code the
 * admin decide route calls), so each test reads as the member and the operator
 * acting on the same data.
 */
describe('UserService missing-friend reports wait for review (#3672)', () => {
  const A = '6a78a0fa0b79a708a0800a01';
  const B = '6a78a0fa0b79a708a0800b02';
  const C = '6a78a0fa0b79a708a0800c03';
  const D = '6a78a0fa0b79a708a0800d04';
  const JOINED = new Date('2026-09-20T10:00:00.000Z');
  const OPERATOR = 'ops@gogocash.co';

  type Member = { email?: string; referred_by?: string | null };
  type Claim = Record<string, unknown> & { _id: Types.ObjectId };

  let users: Map<string, Member>;
  let claims: Claim[];
  let clock: number;
  let userModel: {
    findById: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
  };
  let claimModel: {
    create: jest.Mock;
    exists: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
  };
  let outboxUpdateOne: jest.Mock;
  let service: UserService;

  function chain(result: () => unknown) {
    const query = {
      exec: jest.fn(() => Promise.resolve(result())),
      lean: jest.fn(),
      limit: jest.fn(),
      select: jest.fn(),
      sort: jest.fn(),
    };
    for (const step of ['lean', 'limit', 'select', 'sort'] as const) {
      query[step].mockReturnValue(query);
    }
    return query;
  }

  /** Enough of Mongo's matching for the filters these paths send. */
  function matches(doc: Record<string, unknown>, filter: object): boolean {
    return Object.entries(filter).every(([key, want]) => {
      const have = doc[key];
      if (want && typeof want === 'object' && '$in' in want) {
        return (want as { $in: unknown[] }).$in.some(
          (option) => String(option) === String(have),
        );
      }
      return have !== undefined && String(have) === String(want);
    });
  }

  const member = (id: string) => {
    const hit = users.get(id);
    return hit
      ? { _id: new Types.ObjectId(id), createdAt: JOINED, ...hit }
      : null;
  };

  const inviterOf = (id: string) => users.get(id)?.referred_by ?? '';

  /** Writes that try to record an inviter (they carry the no-inviter filter). */
  const inviterWrites = () =>
    userModel.updateOne.mock.calls.filter(
      ([filter]) => (filter as { $or?: unknown }).$or,
    );

  /** A claim row the way an earlier build of this code left it. */
  function seedClaim(row: Record<string, unknown>) {
    const doc = {
      _id: new Types.ObjectId(),
      createdAt: new Date(Date.UTC(2026, 8, 1) + clock++ * 60_000),
      ...row,
    } as Claim;
    claims.push(doc);
    return doc;
  }

  beforeEach(async () => {
    users = new Map([
      [A, {}],
      [B, { email: 'bee@example.com' }],
      [C, {}],
      [D, {}],
    ]);
    claims = [];
    clock = 0;

    userModel = {
      findById: jest.fn((id: unknown) => chain(() => member(String(id)))),
      findOne: jest.fn((filter: { _id?: unknown; email?: { $in: string[] } }) =>
        chain(() => {
          if (filter._id) return member(String(filter._id));
          const email = filter.email?.$in ?? [];
          const id = [...users.keys()].find((key) =>
            email.includes(users.get(key)?.email ?? ''),
          );
          return id ? member(id) : null;
        }),
      ),
      // Mongo's single-document atomicity: the no-inviter filter, or a
      // take-back that names its own value.
      updateOne: jest.fn(
        async (
          filter: Record<string, unknown>,
          update: { $set?: { referred_by?: string } },
        ) => {
          const target = users.get(String(filter._id));
          if (!target) return { modifiedCount: 0 };
          if (filter.$or) {
            if (target.referred_by) return { modifiedCount: 0 };
            target.referred_by = update.$set?.referred_by;
            return { modifiedCount: 1 };
          }
          if (target.referred_by !== filter.referred_by) {
            return { modifiedCount: 0 };
          }
          delete target.referred_by;
          return { modifiedCount: 1 };
        },
      ),
    };

    claimModel = {
      // The partial unique index: one PENDING claim per friend.
      create: jest.fn(async (doc: Record<string, unknown>) => {
        if (
          doc.status === 'pending' &&
          claims.some(
            (row) =>
              row.status === 'pending' &&
              String(row.claimant_id) === String(doc.claimant_id),
          )
        ) {
          throw Object.assign(new Error('E11000 duplicate key'), {
            code: 11000,
          });
        }
        return seedClaim(doc);
      }),
      exists: jest.fn(async (filter: object) => {
        const hit = claims.find((row) => matches(row, filter));
        return hit ? { _id: hit._id } : null;
      }),
      find: jest.fn((filter: object) =>
        chain(() =>
          claims
            .filter((row) => matches(row, filter))
            .sort(
              (x, y) =>
                (y.createdAt as Date).getTime() -
                (x.createdAt as Date).getTime(),
            ),
        ),
      ),
      findOne: jest.fn((filter: object) =>
        chain(() => claims.find((row) => matches(row, filter)) ?? null),
      ),
      // Answers as Mongoose does: how many documents the filter matched (the
      // settle reads it to learn it won the claim, #5225) and how many changed.
      updateOne: jest.fn(
        async (
          filter: object,
          update: {
            $set?: Record<string, unknown>;
            $unset?: Record<string, unknown>;
          },
        ) => {
          const row = claims.find((doc) => matches(doc, filter));
          if (!row) return { matchedCount: 0, modifiedCount: 0 };
          Object.assign(row, update.$set);
          for (const key of Object.keys(update.$unset ?? {})) delete row[key];
          return { matchedCount: 1, modifiedCount: 1 };
        },
      ),
    };
    outboxUpdateOne = jest.fn(() => Promise.resolve({ upsertedCount: 1 }));

    const moduleRef = await Test.createTestingModule({
      providers: [
        UserService,
        USER_ACCOUNT_PORT_PROVIDER,
        { provide: UserErasurePort, useClass: MongoUserErasureAdapter },
        USER_SERVICE_AUX_PORT_PROVIDER,
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(UserMyCashback.name), useValue: {} },
        { provide: getModelToken(QuestTaskActivity.name), useValue: {} },
        { provide: getModelToken(WithdrawMethod.name), useValue: {} },
        {
          provide: getModelToken(QuestOutbox.name),
          useValue: { updateOne: outboxUpdateOne },
        },
        {
          provide: getModelToken(ReferralVisit.name),
          useValue: { find: jest.fn(() => chain(() => [])) },
        },
        { provide: getModelToken(ReferralClaim.name), useValue: claimModel },
        { provide: StoredMediaService, useValue: {} },
        { provide: GoGoPassAccountLifecycleService, useValue: {} },
      ],
    }).compile();

    service = moduleRef.get(UserService);
    jest
      .spyOn(
        (service as unknown as { logger: { warn: () => void } }).logger,
        'warn',
      )
      .mockImplementation(() => undefined);
  });

  const report = (
    reporter: string,
    value: string,
    method: 'email' | 'phone' | 'user_id' = 'user_id',
  ) => service.fileReferralClaim({ method, userId: reporter, value });

  /** What the admin decide route runs, against the same two collections. */
  const decide = (
    claim: { _id: Types.ObjectId },
    approve: boolean,
    friendId?: string,
  ) =>
    settleReferralClaim(
      {
        claimModel,
        questOutboxModel: { updateOne: outboxUpdateOne },
        userModel,
      } as unknown as Parameters<typeof settleReferralClaim>[0],
      {
        adminId: OPERATOR,
        approve,
        claimId: claim._id.toHexString(),
        friendId: friendId ?? null,
        now: new Date('2026-10-20T03:00:00.000Z'),
        reason: approve ? null : 'Could not confirm the invitation.',
      },
    );

  const list = async () =>
    (await service.listReferralReports({ userId: A })).reports;

  describe('sending a report', () => {
    it('given a found friend who passes every rule > then it waits as pending and nobody is credited', async () => {
      await expect(report(A, B)).resolves.toEqual({ filed: true });

      expect(inviterWrites()).toEqual([]);
      expect(inviterOf(B)).toBe('');
      expect(outboxUpdateOne).not.toHaveBeenCalled();
      expect(claims).toHaveLength(1);
      expect(claims[0]).toMatchObject({
        evidence: 'inviter_reported',
        masked: '•••0b02',
        named_by: 'user_id',
        status: 'pending',
      });
      expect(String(claims[0].claimant_id)).toBe(B);
      expect(String(claims[0].inviter_id)).toBe(A);
      // Nobody decided it yet, least of all a rule.
      expect(claims[0].decided_by).toBeUndefined();
    });

    /*
     * Held for review, not answered Not found at once: the ticket left this
     * to the owner and the drawing shows every send as Under review.
     */
    it('given no account matches > then it waits too, with no account attached', async () => {
      await expect(report(A, 'nobody@example.com', 'email')).resolves.toEqual({
        filed: true,
      });

      expect(claims).toHaveLength(1);
      expect(claims[0]).toMatchObject({
        masked: 'nobody•••',
        named_by: 'email',
        status: 'unmatched',
      });
      expect(claims[0].claimant_id).toBeUndefined();
      expect(inviterWrites()).toEqual([]);
    });

    it('given nothing was typed > then it is answered not_found and nothing is kept', async () => {
      await expect(report(A, '   ', 'email')).resolves.toEqual({
        filed: false,
        reason: 'not_found',
      });
      expect(claims).toEqual([]);
    });

    it('given a report about that friend is already waiting > then already_pending, and nothing new is kept', async () => {
      await report(C, B);

      await expect(report(A, B)).resolves.toEqual({
        filed: false,
        reason: 'already_pending',
      });
      expect(claims).toHaveLength(1);
      expect(String(claims[0].inviter_id)).toBe(C);
    });

    it('given two reports about one friend land together > then the index turns the second into already_pending', async () => {
      // Both read "nothing waiting" before either writes.
      claimModel.exists.mockResolvedValue(null);

      await expect(report(C, B)).resolves.toEqual({ filed: true });
      await expect(report(A, B)).resolves.toEqual({
        filed: false,
        reason: 'already_pending',
      });
      expect(claims.filter((row) => row.status === 'pending')).toHaveLength(1);
    });

    it('given the friend already has an inviter > then it is refused at once and nothing is kept', async () => {
      users.get(B)!.referred_by = C;

      await expect(report(A, B)).resolves.toEqual({
        filed: false,
        reason: 'already_referred',
      });
      expect(claims).toEqual([]);
      expect(inviterOf(B)).toBe(C);
    });

    it('given the friend invited the reporter > then the loop is refused at once and nothing is kept', async () => {
      users.get(A)!.referred_by = B;

      await expect(report(A, B)).resolves.toEqual({
        filed: false,
        reason: 'referral_cycle',
      });
      expect(claims).toEqual([]);
      expect(inviterWrites()).toEqual([]);
    });
  });

  describe('an operator settling a held report', () => {
    it('given an approval > then the friend gains the reporter as inviter, through the settle path', async () => {
      await report(A, B);

      await expect(decide(claims[0], true)).resolves.toEqual({
        settled: true,
        status: 'approved',
      });

      expect(inviterOf(B)).toBe(A);
      expect(claims[0]).toMatchObject({
        decided_by: OPERATOR,
        status: 'approved',
      });
      // An operator's approval is evidence (D1): the join points are queued.
      expect(outboxUpdateOne).toHaveBeenCalledTimes(1);
    });

    it('given the friend gained an inviter while it waited > then nothing is replaced and it keeps waiting', async () => {
      await report(A, B);
      users.get(B)!.referred_by = D;

      await expect(decide(claims[0], true)).resolves.toEqual({
        settled: false,
        status: 'already_referred',
      });
      expect(inviterOf(B)).toBe(D);
      expect(claims[0].status).toBe('pending');
      expect(outboxUpdateOne).not.toHaveBeenCalled();
    });

    it('given a loop appeared while it waited > then the approval is refused and it keeps waiting', async () => {
      await report(A, B);
      // B became A's inviter by another route after the report was sent.
      users.get(A)!.referred_by = B;

      await expect(decide(claims[0], true)).resolves.toEqual({
        settled: false,
        status: 'referral_cycle',
      });
      expect(inviterOf(B)).toBe('');
      expect(claims[0].status).toBe('pending');
    });

    it('given a rejection > then no member is touched and the reporter reads Not found', async () => {
      await report(A, B);

      await expect(decide(claims[0], false)).resolves.toEqual({
        settled: true,
        status: 'rejected',
      });
      expect(userModel.updateOne).not.toHaveBeenCalled();
      await expect(list()).resolves.toEqual([
        expect.objectContaining({ masked: '•••0b02', status: 'not_found' }),
      ]);
    });

    describe('a report no account matched', () => {
      async function unmatched() {
        await report(A, 'bee.typo@example.com', 'email');
        return claims[0];
      }

      it('given an approval with no account named > then it is refused as no_account and keeps waiting', async () => {
        const claim = await unmatched();

        await expect(decide(claim, true)).resolves.toEqual({
          settled: false,
          status: 'no_account',
        });
        expect(claim.status).toBe('unmatched');
        expect(userModel.updateOne).not.toHaveBeenCalled();
      });

      it('given the operator found the account by hand > then it is approved onto that account', async () => {
        const claim = await unmatched();

        await expect(decide(claim, true, B)).resolves.toEqual({
          settled: true,
          status: 'approved',
        });
        expect(inviterOf(B)).toBe(A);
        expect(String(claim.claimant_id)).toBe(B);
        expect(claim.status).toBe('approved');
      });

      it('given the account they found already has an inviter > then nothing is replaced', async () => {
        const claim = await unmatched();
        users.get(B)!.referred_by = D;

        await expect(decide(claim, true, B)).resolves.toEqual({
          settled: false,
          status: 'already_referred',
        });
        expect(inviterOf(B)).toBe(D);
        expect(claim.status).toBe('unmatched');
        expect(claim.claimant_id).toBeUndefined();
      });

      it('given the account they found invited the reporter > then the loop is refused', async () => {
        const claim = await unmatched();
        users.get(A)!.referred_by = B;

        await expect(decide(claim, true, B)).resolves.toEqual({
          settled: false,
          status: 'referral_cycle',
        });
        expect(inviterOf(B)).toBe('');
        expect(claim.status).toBe('unmatched');
      });

      it('given the account they named is the reporter themselves > then it is refused', async () => {
        const claim = await unmatched();

        await expect(decide(claim, true, A)).resolves.toEqual({
          settled: false,
          status: 'self_referral',
        });
        expect(userModel.updateOne).not.toHaveBeenCalled();
      });

      it('given an id that names nobody > then it is refused as no_account', async () => {
        const claim = await unmatched();

        await expect(
          decide(claim, true, '6a78a0fa0b79a708a0800e05'),
        ).resolves.toEqual({ settled: false, status: 'no_account' });
        expect(userModel.updateOne).not.toHaveBeenCalled();
      });

      it('given a rejection > then the reporter reads Not found', async () => {
        const claim = await unmatched();

        await expect(decide(claim, false)).resolves.toEqual({
          settled: true,
          status: 'rejected',
        });
        await expect(list()).resolves.toEqual([
          expect.objectContaining({ masked: 'bee.ty•••', status: 'not_found' }),
        ]);
      });
    });
  });

  describe('the member list', () => {
    it('given reports in every state > then it lists every one this member sent, newest first, with its outcome', async () => {
      // Written before this change: an instant miss and an on-the-spot credit.
      seedClaim({
        inviter_id: new Types.ObjectId(A),
        masked: 'old•••',
        named_by: 'email',
        status: 'not_found',
      });
      seedClaim({
        claimant_id: new Types.ObjectId(D),
        decided_by: 'auto',
        evidence: 'inviter_reported',
        inviter_id: new Types.ObjectId(A),
        masked: '•••0d04',
        named_by: 'user_id',
        status: 'approved',
      });
      // Not reports A sent: D named A as their own inviter, the nightly
      // matcher credited A, and C reported somebody else.
      seedClaim({
        claimant_id: new Types.ObjectId(D),
        decided_by: 'auto',
        evidence: 'friend_named',
        inviter_id: new Types.ObjectId(A),
        masked: '',
        named_by: '',
        status: 'approved',
      });
      seedClaim({
        claimant_id: new Types.ObjectId(D),
        decided_by: 'auto',
        evidence: 'route',
        inviter_id: new Types.ObjectId(A),
        status: 'approved',
      });
      seedClaim({
        inviter_id: new Types.ObjectId(C),
        masked: 'other•••',
        named_by: 'email',
        status: 'unmatched',
      });
      // Sent after this change.
      await report(A, B);
      await report(A, 'nobody@example.com', 'email');
      await report(A, '0812345678', 'phone');
      await decide(claims[claims.length - 1], false);

      const rows = await list();

      expect(rows.map(({ masked, status }) => ({ masked, status }))).toEqual([
        { masked: '081•••5678', status: 'not_found' },
        { masked: 'nobody•••', status: 'pending' },
        { masked: '•••0b02', status: 'pending' },
        { masked: '•••0d04', status: 'approved' },
        { masked: 'old•••', status: 'not_found' },
      ]);
      for (const row of rows) {
        expect(row.at).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
      }
    });

    /*
     * Reports credited before this change stay credited: nothing re-reads or
     * rewrites them, and they show as Account found.
     */
    it('given a report credited on the spot before this change > then it stays credited and reads as approved', async () => {
      users.get(D)!.referred_by = A;
      seedClaim({
        claimant_id: new Types.ObjectId(D),
        decided_by: 'auto',
        inviter_id: new Types.ObjectId(A),
        masked: '•••0d04',
        named_by: 'user_id',
        status: 'approved',
      });

      await expect(list()).resolves.toEqual([
        expect.objectContaining({ masked: '•••0d04', status: 'approved' }),
      ]);
      expect(userModel.updateOne).not.toHaveBeenCalled();
      expect(claimModel.updateOne).not.toHaveBeenCalled();
      expect(inviterOf(D)).toBe(A);
    });

    it('given no signed-in member > then the list is empty', async () => {
      await expect(
        service.listReferralReports({ userId: 'not-an-id' }),
      ).resolves.toEqual({ reports: [] });
    });
  });
});
