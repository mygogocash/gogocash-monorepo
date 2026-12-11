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
import { REFERRAL_CHAIN_WALK_LIMIT } from './referral-chain';

/**
 * #2608 — the inviter's "report a missing friend" must not record a loop.
 *
 * Since #3672 a report no longer credits anybody on its own: it waits for an
 * operator. The loop refusals below are still answered at once, when the
 * report is sent, and again at approval.
 *
 * Member A, invited by B, reports B as a friend A invited. B has no inviter of
 * their own, so every rule the report had said yes: B is findable, B has no
 * inviter, and B is not A. Recording it would make A and B each the other's
 * inviter, and both would earn on each other's purchases. The friend's own
 * "Who invited you?" and the admin repair already refused this; the report
 * path now walks the same chain with the same helper.
 */
describe('UserService reporting a missing friend: referral loops (#2608)', () => {
  const A = '6a78a0fa0b79a708a0800a01';
  const B = '6a78a0fa0b79a708a0800b02';
  const C = '6a78a0fa0b79a708a0800c03';
  const JOINED = new Date('2026-09-20T10:00:00.000Z');

  type Row = {
    referred_by?: string | null;
    createdAt?: Date;
    merged_into_user_id?: unknown;
  };

  let users: Map<string, Row>;
  /** Hold every inviter write until this many are waiting (0 = never). */
  let holdWrites: number;
  let userModel: {
    findById: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
  };
  let claimCreate: jest.Mock;
  let outboxUpdateOne: jest.Mock;
  let service: UserService;

  function chain(result: () => unknown) {
    const query = {
      exec: jest.fn(() => Promise.resolve(result())),
      lean: jest.fn(),
      select: jest.fn(),
    };
    query.lean.mockReturnValue(query);
    query.select.mockReturnValue(query);
    return query;
  }

  const row = (id: string) => {
    const hit = users.get(id);
    return hit ? { _id: new Types.ObjectId(id), ...hit } : null;
  };

  const inviterOf = (id: string) => users.get(id)?.referred_by ?? '';

  /** Does anybody's chain come back to themselves? */
  const hasLoop = () =>
    [...users.keys()].some((start) => {
      let cursor = inviterOf(start);
      for (let i = 0; i <= users.size && cursor; i += 1) {
        if (cursor === start) return true;
        cursor = inviterOf(cursor);
      }
      return false;
    });

  function longChainAbove(start: string, count: number) {
    const ids = Array.from(
      { length: count },
      (_, i) => `6a78a0fa0b79a708a09${String(i).padStart(5, '0')}`,
    );
    users.get(start)!.referred_by = ids[0];
    ids.forEach((id, i) => {
      users.set(id, { createdAt: JOINED, referred_by: ids[i + 1] ?? '' });
    });
  }

  beforeEach(async () => {
    users = new Map([
      [A, { createdAt: JOINED }],
      [B, { createdAt: JOINED }],
      [C, { createdAt: JOINED }],
    ]);
    holdWrites = 0;
    let waiting = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));

    userModel = {
      findById: jest.fn((id: unknown) => chain(() => row(String(id)))),
      // The report names the friend by User ID.
      findOne: jest.fn((filter: { _id?: unknown }) =>
        chain(() => row(String(filter._id))),
      ),
      // Mongo's single-document atomicity, with an optional hold so two
      // requests can both read before either writes.
      updateOne: jest.fn(
        async (
          filter: Record<string, unknown>,
          update: { $set?: { referred_by?: string }; $unset?: unknown },
        ) => {
          if (holdWrites && filter.$or) {
            waiting += 1;
            if (waiting >= holdWrites) release();
            await gate;
          }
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
    claimCreate = jest.fn(() => Promise.resolve({}));
    outboxUpdateOne = jest.fn(() => Promise.resolve({ upsertedCount: 1 }));

    // Our own funnel watched every friend arrive on the reporter's invite, so
    // a credit that stands would queue join points: their absence is a real
    // signal below, not a consequence of thin evidence.
    const visitModel = {
      find: jest.fn((filter: { converted_user_id: unknown }) =>
        chain(() => {
          const friend = String(filter.converted_user_id);
          return [A, B, C]
            .filter((inviter) => inviter !== friend)
            .map((inviter) => ({
              converted_at: new Date('2026-09-20T10:00:05.000Z'),
              first_seen_at: new Date('2026-09-20T09:55:00.000Z'),
              referral_code: inviter,
            }));
        }),
      ),
    };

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
        { provide: getModelToken(ReferralVisit.name), useValue: visitModel },
        {
          provide: getModelToken(ReferralClaim.name),
          useValue: {
            create: claimCreate,
            exists: jest.fn(() => Promise.resolve(null)),
            find: jest.fn(() => chain(() => [])),
          },
        },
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

  const report = (reporter: string, friend: string) =>
    service.fileReferralClaim({
      method: 'user_id',
      userId: reporter,
      value: friend,
    });

  const inviterWrites = () =>
    userModel.updateOne.mock.calls.filter(
      ([filter]) => (filter as { $or?: unknown }).$or,
    );

  it('given A was invited by B > then A naming B is refused, and nobody is credited or queued', async () => {
    users.get(A)!.referred_by = B;

    await expect(report(A, B)).resolves.toEqual({
      filed: false,
      reason: 'referral_cycle',
    });

    expect(inviterWrites()).toEqual([]);
    expect(inviterOf(B)).toBe('');
    expect(outboxUpdateOne).not.toHaveBeenCalled();
    // A refusal the member can read is an answer, not a report: no row.
    expect(claimCreate).not.toHaveBeenCalled();
  });

  it('given the loop runs through somebody in between > then it is refused too', async () => {
    // A was invited by C, and C by B: B is two steps above A.
    users.get(A)!.referred_by = C;
    users.get(C)!.referred_by = B;

    await expect(report(A, B)).resolves.toEqual({
      filed: false,
      reason: 'referral_cycle',
    });
    expect(inviterWrites()).toEqual([]);
    expect(outboxUpdateOne).not.toHaveBeenCalled();
    expect(hasLoop()).toBe(false);
  });

  /*
   * #3672: a report that passes every rule now waits for an operator instead
   * of crediting on the spot. The loop guard runs again at approval, in
   * settleReferralClaim (user-referral-claim-review.spec.ts).
   */
  it('given an ordinary chain above the reporter > then the report waits for a person', async () => {
    users.get(A)!.referred_by = C;

    await expect(report(A, B)).resolves.toEqual({ filed: true });

    expect(inviterWrites()).toEqual([]);
    expect(inviterOf(B)).toBe('');
    expect(outboxUpdateOne).not.toHaveBeenCalled();
    expect(claimCreate).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pending' }),
    );
    expect(hasLoop()).toBe(false);
  });

  /*
   * FAIL CLOSED. A chain too long to walk to the top has not been shown
   * loop-free, so the report is refused rather than credited on a guess.
   */
  it('given a chain above the reporter longer than the walk limit > then it is refused', async () => {
    longChainAbove(A, REFERRAL_CHAIN_WALK_LIMIT + 5);

    await expect(report(A, B)).resolves.toEqual({
      filed: false,
      reason: 'referral_cycle',
    });
    expect(inviterWrites()).toEqual([]);
    expect(outboxUpdateOne).not.toHaveBeenCalled();
  });

  /*
   * The race. A reports B while B reports A. Since #3672 neither report
   * writes an inviter: both wait, so no loop can stand from filing alone.
   * Whichever an operator approves second meets the loop guard in
   * settleReferralClaim, which re-walks the chain after its own write
   * (referral-claim-settle.spec.ts covers that race).
   */
  it('given two opposite reports at the same moment > then both wait and nobody is credited', async () => {
    holdWrites = 2;

    const results = await Promise.all([report(A, B), report(B, A)]);

    expect(results).toEqual([{ filed: true }, { filed: true }]);
    expect(inviterWrites()).toEqual([]);
    expect(hasLoop()).toBe(false);
    expect(outboxUpdateOne).not.toHaveBeenCalled();
    expect(claimCreate).toHaveBeenCalledTimes(2);
  });

  /*
   * #9000 (CodeRabbit, #9003): a merge link above the reporter that the walk
   * cannot follow. The chain has not been shown loop-free, like a chain too
   * long to walk, so the report gets the same refusal instead of a server
   * error, and the log names nobody by their whole id (P-L3, #5862).
   */
  describe('a merge link the walk cannot follow', () => {
    const warnings = () =>
      (
        service as unknown as { logger: { warn: jest.Mock } }
      ).logger.warn.mock.calls.map(([line]) => String(line));

    it('given one above the reporter > then the report is refused as a loop and logged by short refs', async () => {
      users.get(A)!.referred_by = C;
      users.get(C)!.merged_into_user_id = 'not-an-account';

      await expect(report(A, B)).resolves.toEqual({
        filed: false,
        reason: 'referral_cycle',
      });
      expect(inviterWrites()).toEqual([]);
      expect(claimCreate).not.toHaveBeenCalled();
      expect(outboxUpdateOne).not.toHaveBeenCalled();

      expect(warnings()).toHaveLength(1);
      expect(warnings()[0]).toContain('malformed');
      expect(warnings()[0]).toContain(`userRef=${C.slice(-6)}`);
      for (const id of [A, B, C]) expect(warnings()[0]).not.toContain(id);
    });

    it('given any other read failure in the walk > then the report still fails', async () => {
      users.get(A)!.referred_by = C;
      const failing = {
        exec: () => Promise.reject(new Error('connection reset')),
        lean: () => failing,
        select: () => failing,
      };
      const ordinary = userModel.findById.getMockImplementation()!;
      userModel.findById.mockImplementation((id: unknown) =>
        String(id) === C ? failing : ordinary(id),
      );

      await expect(report(A, B)).rejects.toThrow('connection reset');
      expect(claimCreate).not.toHaveBeenCalled();
    });
  });

  it('given B already has A as inviter > then B naming A is refused at once', async () => {
    users.get(B)!.referred_by = A;

    await expect(report(B, A)).resolves.toEqual({
      filed: false,
      reason: 'referral_cycle',
    });
    expect(inviterOf(B)).toBe(A);
    expect(inviterOf(A)).toBe('');
    expect(claimCreate).not.toHaveBeenCalled();
  });
});
