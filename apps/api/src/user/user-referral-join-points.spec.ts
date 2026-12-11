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

/**
 * #2819 — which late credits earn the inviter JOIN POINTS (owner decision D1).
 *
 * A friend credited after sign-up gets `referred_by`, which is all the cash
 * needs. The quest points settle from an outbox row, and the row written at
 * sign-up named nobody. D1: points come only from evidence somebody can vouch
 * for — our own funnel, the friend's own answer, an operator — and never from
 * the inviter's word alone. The phone rescue must hold the same line.
 */
describe('UserService referral join points (#2819)', () => {
  const FRIEND = new Types.ObjectId('6a78a0fa0b79a708a0801222');
  const FRIEND_HEX = FRIEND.toHexString();
  const INVITER = new Types.ObjectId('6a78a0fa0b79a708a0801115');
  const INVITER_HEX = INVITER.toHexString();
  const INVITER_CODE = 'ABC234';
  const FRIEND_JOINED = new Date('2026-09-20T10:00:00.000Z');
  const REPAIRED_EVENT = `account:${FRIEND_HEX}:attribution_repaired:v1`;
  const PHONE_EVENT = `account:${FRIEND_HEX}:phone_verified:v1`;

  let service: UserService;
  let order: string[];
  let userModel: {
    findById: jest.Mock;
    findByIdAndUpdate: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
  };
  let visits: unknown[];
  let claimRows: unknown[];
  let claimModel: {
    create: jest.Mock;
    exists: jest.Mock;
    find: jest.Mock;
  };
  let outboxUpdateOne: jest.Mock;
  let warn: jest.SpyInstance;

  /** A query chain that answers `result` whatever it is narrowed by. */
  function chain(result: unknown) {
    const query = {
      exec: jest.fn(() => Promise.resolve(result)),
      lean: jest.fn(),
      select: jest.fn(),
    };
    query.lean.mockReturnValue(query);
    query.select.mockReturnValue(query);
    return query;
  }

  beforeEach(async () => {
    order = [];
    visits = [];
    claimRows = [];
    userModel = {
      // The inviter is read for their code, the friend for when they joined.
      findById: jest.fn((id: unknown) =>
        chain(
          String(id) === FRIEND_HEX
            ? { createdAt: FRIEND_JOINED }
            : { referral_code: INVITER_CODE },
        ),
      ),
      findByIdAndUpdate: jest.fn(),
      findOne: jest.fn(() => chain({ _id: FRIEND, referred_by: '' })),
      updateOne: jest.fn(() => {
        order.push('credit');
        return Promise.resolve({ modifiedCount: 1 });
      }),
    };
    claimModel = {
      create: jest.fn(() => {
        order.push('record');
        return Promise.resolve({});
      }),
      exists: jest.fn(() => Promise.resolve(null)),
      find: jest.fn(() => chain(claimRows)),
    };
    outboxUpdateOne = jest.fn(() => {
      order.push('queue');
      return Promise.resolve({ upsertedCount: 1 });
    });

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
          useValue: { find: jest.fn(() => chain(visits)) },
        },
        { provide: getModelToken(ReferralClaim.name), useValue: claimModel },
        { provide: StoredMediaService, useValue: {} },
        { provide: GoGoPassAccountLifecycleService, useValue: {} },
      ],
    }).compile();

    service = moduleRef.get(UserService);
    warn = jest
      .spyOn(
        (service as unknown as { logger: { warn: () => void } }).logger,
        'warn',
      )
      .mockImplementation(() => undefined);
  });

  function queuedEventIds(): string[] {
    return outboxUpdateOne.mock.calls.map(
      ([filter]) => (filter as { source_event_id: string }).source_event_id,
    );
  }

  describe('the inviter reports a friend', () => {
    const report = () =>
      service.fileReferralClaim({
        method: 'user_id',
        userId: INVITER_HEX,
        value: FRIEND_HEX,
      });

    /*
     * #3672: the report waits for an operator, so nothing is credited or
     * queued when it is sent. The evidence is still recorded on the waiting
     * row, because this is the only moment it can be established; the join
     * points follow an approval, in settleReferralClaim.
     */
    it('given our funnel saw the friend arrive on this invite > then the waiting report says so, and nothing is credited or queued yet', async () => {
      visits = [
        {
          converted_at: new Date('2026-09-20T10:00:05.000Z'),
          first_seen_at: new Date('2026-09-20T09:55:00.000Z'),
          referral_code: INVITER_CODE,
        },
      ];

      await expect(report()).resolves.toEqual({ filed: true });

      expect(claimModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ evidence: 'route', status: 'pending' }),
      );
      expect(outboxUpdateOne).not.toHaveBeenCalled();
      expect(order).toEqual(['record']);
    });

    it('given only the inviter word > then the waiting report says so, and nobody is credited', async () => {
      await expect(report()).resolves.toEqual({ filed: true });

      expect(userModel.updateOne).not.toHaveBeenCalled();
      expect(claimModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          evidence: 'inviter_reported',
          status: 'pending',
        }),
      );
      expect(outboxUpdateOne).not.toHaveBeenCalled();
    });

    /*
     * Review C10 — the join-before-click rule (#2826). Only a link opened
     * before the account existed can have brought this person in. A row
     * opened later is an existing member tapping a friend's share, and sign-ins
     * before #2826 converted rows like that, so they are still in the
     * collection. Such a row must not turn the inviter's word into `route`,
     * which is the label that earns join points. Same rule as the reconciler
     * and the sign-in conversion.
     */
    it.each([
      [
        'the only funnel row on this invite was opened after the friend joined',
        { first_seen_at: new Date('2026-09-21T08:00:00.000Z') },
        FRIEND_JOINED,
      ],
      [
        'the only funnel row on this invite has no first-seen time',
        {},
        FRIEND_JOINED,
      ],
      [
        'the friend has no readable join time',
        { first_seen_at: new Date('2026-09-20T09:55:00.000Z') },
        undefined,
      ],
    ])(
      'given %s > then it stays the inviter word and nothing is queued',
      async (_label, row, joinedAt) => {
        userModel.findById.mockImplementation((id: unknown) =>
          chain(
            String(id) === FRIEND_HEX
              ? { createdAt: joinedAt }
              : { referral_code: INVITER_CODE },
          ),
        );
        visits = [
          {
            converted_at: new Date('2026-09-21T08:00:05.000Z'),
            referral_code: INVITER_CODE,
            ...row,
          },
        ];

        await expect(report()).resolves.toEqual({ filed: true });

        expect(claimModel.create).toHaveBeenCalledWith(
          expect.objectContaining({ evidence: 'inviter_reported' }),
        );
        expect(outboxUpdateOne).not.toHaveBeenCalled();
      },
    );

    it('given a row opened at the very moment the account was made > then it still counts as route', async () => {
      visits = [
        {
          converted_at: new Date('2026-09-20T10:00:05.000Z'),
          first_seen_at: FRIEND_JOINED,
          referral_code: INVITER_CODE,
        },
      ];

      await expect(report()).resolves.toEqual({ filed: true });

      expect(claimModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ evidence: 'route' }),
      );
      // Queued only once an operator approves it (#3672).
      expect(queuedEventIds()).toEqual([]);
    });
  });

  describe('the friend names their inviter', () => {
    beforeEach(() => {
      // The code resolves to the inviter's account.
      userModel.findOne.mockImplementation(() =>
        Promise.resolve({ _id: INVITER }),
      );
    });

    it('given it is within the window > then the join points are queued', async () => {
      userModel.findById.mockImplementation(() =>
        chain({ createdAt: new Date(Date.now() - 3 * 86_400_000) }),
      );

      await expect(
        service.nameMyInviter({ code: INVITER_CODE, userId: FRIEND_HEX }),
      ).resolves.toEqual({ named: true });

      expect(queuedEventIds()).toEqual([REPAIRED_EVENT]);
      expect(order).toEqual(['credit', 'queue', 'record']);
    });

    it('given the window has closed > then nobody is credited and nothing is queued', async () => {
      userModel.findById.mockImplementation(() =>
        chain({ createdAt: new Date(Date.now() - 45 * 86_400_000) }),
      );

      await expect(
        service.nameMyInviter({ code: INVITER_CODE, userId: FRIEND_HEX }),
      ).resolves.toEqual({ named: false, reason: 'window_closed' });

      expect(userModel.updateOne).not.toHaveBeenCalled();
      expect(outboxUpdateOne).not.toHaveBeenCalled();
    });

    /*
     * Two doors, two rows: the credit's own and the rescue's. They carry
     * different event ids, and the consumer pays one friend's join points
     * once across every quest, so the second row never pays twice.
     */
    it('given the friend later verifies a phone > then a second, distinct row is queued', async () => {
      userModel.findById.mockImplementation(() =>
        chain({ createdAt: new Date(Date.now() - 3 * 86_400_000) }),
      );
      await service.nameMyInviter({ code: INVITER_CODE, userId: FRIEND_HEX });
      claimRows = [
        {
          decided_by: 'auto',
          evidence: 'friend_named',
          inviter_id: INVITER,
          status: 'approved',
        },
      ];
      userModel.findByIdAndUpdate.mockResolvedValue({
        _id: FRIEND,
        referred_by: INVITER_HEX,
      });

      await service.claimVerifiedPhone(FRIEND, '+66812345678');

      expect(queuedEventIds()).toEqual([REPAIRED_EVENT, PHONE_EVENT]);
    });
  });

  describe('the phone-verified rescue', () => {
    function verifiedFriend() {
      userModel.findByIdAndUpdate.mockResolvedValue({
        _id: FRIEND,
        referred_by: INVITER_HEX,
      });
      return service.claimVerifiedPhone(FRIEND, '+66812345678');
    }

    /*
     * The gap an evidence gate on the claim path alone leaves open: the
     * inviter reports a friend, earns no points, and the friend's next phone
     * sign-in would queue them anyway.
     */
    it('given the only attribution is an automatic inviter-reported claim > then no rescue row is queued', async () => {
      claimRows = [
        {
          decided_by: 'auto',
          evidence: 'inviter_reported',
          inviter_id: INVITER,
          status: 'approved',
        },
      ];

      await verifiedFriend();

      expect(claimModel.find).toHaveBeenCalledWith(
        expect.objectContaining({ claimant_id: FRIEND, status: 'approved' }),
      );
      expect(outboxUpdateOne).not.toHaveBeenCalled();
    });

    it('given the funnel vouched for the credit > then the rescue row is still queued', async () => {
      claimRows = [
        {
          decided_by: 'auto',
          evidence: 'route',
          inviter_id: INVITER,
          status: 'approved',
        },
      ];

      await verifiedFriend();

      expect(queuedEventIds()).toEqual([PHONE_EVENT]);
    });

    // #5862 P-L3: a failed queue write names the friend by userRef only.
    it('given the rescue row cannot be queued > then the sign-in still answers and the friend is logged by userRef, never the full id', async () => {
      outboxUpdateOne.mockImplementation(() =>
        Promise.reject(new Error('mongo down')),
      );

      await expect(verifiedFriend()).resolves.toEqual(
        expect.objectContaining({ _id: FRIEND }),
      );

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(
          `recovery outbox failed for userRef=${FRIEND_HEX.slice(-6)}`,
        ),
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain(FRIEND_HEX);
    });

    it('given the friend signed up through the link (no claim at all) > then the rescue row is still queued', async () => {
      await verifiedFriend();

      expect(queuedEventIds()).toEqual([PHONE_EVENT]);
    });

    /*
     * Held, not paid. The rescue runs again on the friend's next phone
     * sign-in, so skipping on an unreadable claim history only delays it;
     * paying on it could pay the one case D1 excludes.
     */
    it('given the claim history cannot be read > then nothing is queued and the friend is logged by userRef, never the full id', async () => {
      claimModel.find.mockImplementation(() => {
        throw new Error('mongo down');
      });

      await expect(verifiedFriend()).resolves.toEqual(
        expect.objectContaining({ _id: FRIEND }),
      );

      expect(outboxUpdateOne).not.toHaveBeenCalled();
      // #5862 P-L3: the last 6 characters of the id (`userRef`), as the
      // withdrawal ops alerts carry it; the full id never reaches the log.
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(`userRef=${FRIEND_HEX.slice(-6)}`),
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain(FRIEND_HEX);
    });
  });
});
