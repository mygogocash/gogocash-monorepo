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
import { ReferralClaim } from './schemas/referral-claim.schema';
import { ReferralCodeEntry } from './schemas/referral-code-entry.schema';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { QuestOutbox } from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { StoredMediaService } from 'src/media/stored-media.service';
import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';

/**
 * "Did a friend invite you?" — asked after sign-up and on the Referral page
 * (owner-approved 2026-09-29). Two things this pins at the service:
 *  - the evidence row says which surface the answer came from, and callers
 *    that say nothing keep today's `named_after`;
 *  - a member cannot name somebody they themselves invited, directly or
 *    further down, because that would make each the other's inviter.
 */
describe('UserService naming an inviter', () => {
  const FRIEND = new Types.ObjectId('6a78a0fa0b79a708a0801222');
  const FRIEND_HEX = FRIEND.toHexString();
  const INVITER = new Types.ObjectId('6a78a0fa0b79a708a0801115');
  const INVITER_HEX = INVITER.toHexString();
  const MIDDLE_HEX = '6a78a0fa0b79a708a0801333';
  const INVITER_CODE = 'ABC234';

  let service: UserService;
  /** `referred_by` per member id, read by the chain walk. */
  let referredBy: Record<string, string>;
  let userModel: {
    findById: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
  };
  let entryCreate: jest.Mock;
  let selections: unknown[];

  function chain(result: unknown) {
    const query = {
      exec: jest.fn(() => Promise.resolve(result)),
      lean: jest.fn(),
      select: jest.fn((fields: unknown) => {
        selections.push(fields);
        return query;
      }),
    };
    query.lean.mockReturnValue(query);
    return query;
  }

  beforeEach(async () => {
    referredBy = {};
    selections = [];
    userModel = {
      findById: jest.fn((id: unknown) => {
        const hex = String(id);
        if (hex === FRIEND_HEX) {
          return chain({ createdAt: new Date(Date.now() - 3 * 86_400_000) });
        }
        return chain({ _id: hex, referred_by: referredBy[hex] ?? '' });
      }),
      findOne: jest.fn(() => Promise.resolve({ _id: INVITER })),
      updateOne: jest.fn(() => Promise.resolve({ modifiedCount: 1 })),
    };
    entryCreate = jest.fn(() => Promise.resolve({}));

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
          useValue: {
            updateOne: jest.fn(() => Promise.resolve({ upsertedCount: 1 })),
          },
        },
        {
          provide: getModelToken(ReferralClaim.name),
          useValue: {
            create: jest.fn(() => Promise.resolve({})),
            exists: jest.fn(() => Promise.resolve(null)),
            find: jest.fn(() => chain([])),
          },
        },
        {
          provide: getModelToken(ReferralCodeEntry.name),
          useValue: { create: entryCreate },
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

  const recordedSource = () =>
    (entryCreate.mock.calls[0][0] as { source: string }).source;

  describe('where the answer came from', () => {
    it.each(['post_signup', 'referral_page'] as const)(
      'given source %s > then the evidence row records it',
      async (source) => {
        await expect(
          service.nameMyInviter({
            code: INVITER_CODE,
            source,
            userId: FRIEND_HEX,
          }),
        ).resolves.toEqual({ named: true });
        expect(recordedSource()).toBe(source);
      },
    );

    it('given no source, as existing callers send > then it stays named_after', async () => {
      await service.nameMyInviter({ code: INVITER_CODE, userId: FRIEND_HEX });
      expect(recordedSource()).toBe('named_after');
    });

    it('given a source outside the list > then it falls back to named_after', async () => {
      await service.nameMyInviter({
        code: INVITER_CODE,
        source: 'signup' as never,
        userId: FRIEND_HEX,
      });
      expect(recordedSource()).toBe('named_after');
    });
  });

  describe('naming somebody the member invited', () => {
    it('given the named inviter was invited by the member > then it refuses and credits nobody', async () => {
      referredBy[INVITER_HEX] = FRIEND_HEX;

      await expect(
        service.nameMyInviter({ code: INVITER_CODE, userId: FRIEND_HEX }),
      ).resolves.toEqual({ named: false, reason: 'referral_cycle' });
      expect(userModel.updateOne).not.toHaveBeenCalled();
      // The attempt is still evidence, like every other refusal.
      expect(entryCreate).toHaveBeenCalledTimes(1);
    });

    it('given the loop runs through somebody in between > then it still refuses', async () => {
      referredBy[INVITER_HEX] = MIDDLE_HEX;
      referredBy[MIDDLE_HEX] = FRIEND_HEX;

      await expect(
        service.nameMyInviter({ code: INVITER_CODE, userId: FRIEND_HEX }),
      ).resolves.toEqual({ named: false, reason: 'referral_cycle' });
      expect(userModel.updateOne).not.toHaveBeenCalled();
    });

    /*
     * #2608 — the inviter named the friend at the same moment (the opposite
     * write lands between the walk and this write). The write re-walks, finds
     * the loop, takes its own value back and answers the same refusal.
     */
    it('given a loop appears beside the write > then it is taken back and refused', async () => {
      userModel.updateOne.mockImplementationOnce(() => {
        referredBy[INVITER_HEX] = FRIEND_HEX;
        return Promise.resolve({ modifiedCount: 1 });
      });

      await expect(
        service.nameMyInviter({ code: INVITER_CODE, userId: FRIEND_HEX }),
      ).resolves.toEqual({ named: false, reason: 'referral_cycle' });
      expect(userModel.updateOne).toHaveBeenLastCalledWith(
        { _id: FRIEND, referred_by: INVITER_HEX },
        { $unset: { referred_by: '' } },
      );
    });

    it('given an ordinary chain above the inviter > then the friend is credited', async () => {
      referredBy[INVITER_HEX] = MIDDLE_HEX;

      await expect(
        service.nameMyInviter({ code: INVITER_CODE, userId: FRIEND_HEX }),
      ).resolves.toEqual({ named: true });
      expect(userModel.updateOne).toHaveBeenCalled();
    });

    it('given the walk reads the chain > then it asks only for the id and inviter', async () => {
      referredBy[INVITER_HEX] = MIDDLE_HEX;

      await service.nameMyInviter({ code: INVITER_CODE, userId: FRIEND_HEX });

      const walked = userModel.findById.mock.calls
        .map(([id]) => String(id))
        .filter((id) => id !== FRIEND_HEX);
      // Once before the write, and once after it (#2608): the second walk is
      // the only one that can see an opposite write landing at the same time.
      expect(walked).toEqual([
        INVITER_HEX,
        MIDDLE_HEX,
        INVITER_HEX,
        MIDDLE_HEX,
      ]);
      expect(selections).toContain('_id referred_by merged_into_user_id');
    });

    it('given the window has already closed > then no chain is walked', async () => {
      userModel.findById.mockImplementation((id: unknown) =>
        String(id) === FRIEND_HEX
          ? chain({ createdAt: new Date(Date.now() - 45 * 86_400_000) })
          : chain({ _id: id, referred_by: FRIEND_HEX }),
      );

      await expect(
        service.nameMyInviter({ code: INVITER_CODE, userId: FRIEND_HEX }),
      ).resolves.toEqual({ named: false, reason: 'window_closed' });
      expect(userModel.findById).toHaveBeenCalledTimes(1);
    });
  });

  /*
   * #9000 (CodeRabbit, #9003): the inviter's own inviter was merged away, and
   * its merge pointer names no account. The chain has not been shown
   * loop-free, like a chain too long to walk, so the answer is the same
   * refusal instead of a server error, and the log names nobody by their
   * whole id (P-L3, #5862).
   */
  describe('a merge link the walk cannot follow', () => {
    /** Read from now on as merged into something that is no account. */
    let middleBroken: boolean;
    /** Every read of anybody but the friend fails from now on. */
    let readsFail: boolean;

    const failing = {
      exec: () => Promise.reject(new Error('connection reset')),
      lean: () => failing,
      select: () => failing,
    };

    const warnings = () =>
      (
        service as unknown as { logger: { warn: jest.Mock } }
      ).logger.warn.mock.calls.map(([line]) => String(line));

    const expectShortRefsOnly = () => {
      const broken = warnings().filter((line) => line.includes('malformed'));
      expect(broken).toHaveLength(1);
      expect(broken[0]).toContain(`userRef=${MIDDLE_HEX.slice(-6)}`);
      for (const id of [FRIEND_HEX, INVITER_HEX, MIDDLE_HEX]) {
        expect(broken[0]).not.toContain(id);
      }
    };

    const takenBack = () =>
      expect(userModel.updateOne).toHaveBeenLastCalledWith(
        { _id: FRIEND, referred_by: INVITER_HEX },
        { $unset: { referred_by: '' } },
      );

    beforeEach(() => {
      middleBroken = false;
      readsFail = false;
      referredBy[INVITER_HEX] = MIDDLE_HEX;
      const ordinary = userModel.findById.getMockImplementation()!;
      userModel.findById.mockImplementation((id: unknown) => {
        const hex = String(id);
        if (hex === FRIEND_HEX) return ordinary(id);
        if (readsFail) return failing;
        if (middleBroken && hex === MIDDLE_HEX) {
          return chain({ _id: hex, merged_into_user_id: 'not-an-account' });
        }
        return ordinary(id);
      });
    });

    it('given it is broken before the write > then it refuses as a loop and writes nothing', async () => {
      middleBroken = true;

      await expect(
        service.nameMyInviter({ code: INVITER_CODE, userId: FRIEND_HEX }),
      ).resolves.toEqual({ named: false, reason: 'referral_cycle' });
      expect(userModel.updateOne).not.toHaveBeenCalled();
      // The attempt is still evidence, like every other refusal.
      expect(entryCreate).toHaveBeenCalledTimes(1);
      expectShortRefsOnly();
    });

    it('given it breaks beside the write > then the write is taken back and it refuses as a loop', async () => {
      userModel.updateOne.mockImplementationOnce(() => {
        middleBroken = true;
        return Promise.resolve({ modifiedCount: 1 });
      });

      await expect(
        service.nameMyInviter({ code: INVITER_CODE, userId: FRIEND_HEX }),
      ).resolves.toEqual({ named: false, reason: 'referral_cycle' });
      expect(userModel.updateOne).toHaveBeenCalledTimes(2);
      takenBack();
      expectShortRefsOnly();
    });

    /* Only the broken link is answered. A failed read is still an error. */
    it('given any other read failure before the write > then it still fails', async () => {
      readsFail = true;

      await expect(
        service.nameMyInviter({ code: INVITER_CODE, userId: FRIEND_HEX }),
      ).rejects.toThrow('connection reset');
      expect(userModel.updateOne).not.toHaveBeenCalled();
    });

    it('given any other read failure beside the write > then the write is taken back and it still fails', async () => {
      userModel.updateOne.mockImplementationOnce(() => {
        readsFail = true;
        return Promise.resolve({ modifiedCount: 1 });
      });

      await expect(
        service.nameMyInviter({ code: INVITER_CODE, userId: FRIEND_HEX }),
      ).rejects.toThrow('connection reset');
      takenBack();
    });
  });
});
