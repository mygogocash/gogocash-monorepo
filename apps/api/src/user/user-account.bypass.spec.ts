import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { QuestOutboxPort } from 'src/quest-task-engine/quest-outbox.port';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { StoredMediaService } from 'src/media/stored-media.service';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { ReferralVisit } from './schemas/referral-visit.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User } from './schemas/user.schema';
import { UserAccountPort } from './user-account.port';
import { UserService } from './user.service';

const MEMBER = new Types.ObjectId('639907a00000000000000001');

async function serviceWith(opts: {
  port: Record<string, jest.Mock>;
  users: Record<string, jest.Mock>;
  visits?: Record<string, jest.Mock>;
}): Promise<UserService> {
  const moduleRef = await Test.createTestingModule({
    providers: [
      UserService,
      {
        provide: getModelToken(User.name),
        useValue: { tag: 'users', ...opts.users },
      },
      {
        provide: getModelToken(UserMyCashback.name),
        useValue: { tag: 'user-my-cashback' },
      },
      {
        provide: getModelToken(QuestTaskActivity.name),
        useValue: { tag: 'quest-task-activity' },
      },
      {
        provide: getModelToken(WithdrawMethod.name),
        useValue: { tag: 'withdraw-method' },
      },
      { provide: StoredMediaService, useValue: { tag: 'stored-media' } },
      {
        provide: GoGoPassAccountLifecycleService,
        useValue: { tag: 'gogopass-lifecycle' },
      },
      { provide: UserAccountPort, useValue: opts.port },
      {
        provide: getModelToken(ReferralVisit.name),
        useValue: opts.visits ?? { tag: 'referral-visit', find: jest.fn() },
      },
      {
        provide: QuestOutboxPort,
        useValue: { tag: 'quest-outbox', upsertIfAbsent: jest.fn() },
      },
    ],
  }).compile();
  return moduleRef.get(UserService);
}

describe('UserService identity paths stay on the account port (#6399 Part 7a)', () => {
  it('a claim goes through the port and does not call the User model', async () => {
    const users = { findByIdAndUpdate: jest.fn() };
    const port = {
      modifyById: jest
        .fn()
        .mockResolvedValue({ _id: MEMBER, email: 'a@example.test' }),
    };
    const service = await serviceWith({ port, users });
    await service.claimVerifiedEmail(MEMBER, 'a@example.test');
    expect(port.modifyById).toHaveBeenCalledTimes(1);
    expect(users.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('a failed phone write rejects and does not record the referral step', async () => {
    const visits = { find: jest.fn() };
    const port = {
      modifyById: jest.fn().mockRejectedValue(new Error('users store is down')),
    };
    const service = await serviceWith({
      port,
      users: { findByIdAndUpdate: jest.fn() },
      visits,
    });
    await expect(
      service.claimVerifiedPhone(MEMBER, '+66810000001'),
    ).rejects.toThrow('users store is down');
    expect(visits.find).not.toHaveBeenCalled();
  });

  it('the other-account lookup keeps this member out and every login field', async () => {
    const port = { exists: jest.fn().mockResolvedValue(false) };
    const service = await serviceWith({
      port,
      users: { exists: jest.fn() },
    });
    await service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-1');
    expect(port.exists).toHaveBeenCalledWith(
      {
        _id: { $ne: MEMBER },
        $or: [
          { id_firebase: { $eq: 'uid-1', $type: 'string' } },
          { id_google: { $eq: 'uid-1', $type: 'string' } },
          { id_facebook: { $eq: 'uid-1', $type: 'string' } },
          { id_password: { $eq: 'uid-1', $type: 'string' } },
        ],
      },
      undefined,
    );
  });

  it('replacing an email keeps the current address in the filter', async () => {
    const port = { modifyOne: jest.fn().mockResolvedValue(null) };
    const service = await serviceWith({
      port,
      users: { findOneAndUpdate: jest.fn() },
    });
    await service.replaceVerifiedEmail(
      MEMBER,
      'old@example.test',
      'new@example.test',
    );
    expect(port.modifyOne).toHaveBeenCalledWith(
      { _id: MEMBER, email: 'old@example.test', email_verified: true },
      expect.objectContaining({
        $set: expect.objectContaining({ email: 'new@example.test' }),
      }),
      { returnDocument: 'after', runValidators: true },
    );
  });

  it('a failed avatar read rejects before the media write', async () => {
    const replace = jest.fn();
    const port = {
      findById: jest.fn().mockRejectedValue(new Error('users store is down')),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        UserService,
        {
          provide: getModelToken(User.name),
          useValue: { tag: 'users', findById: jest.fn() },
        },
        {
          provide: getModelToken(UserMyCashback.name),
          useValue: { tag: 'user-my-cashback' },
        },
        {
          provide: getModelToken(QuestTaskActivity.name),
          useValue: { tag: 'quest-task-activity' },
        },
        {
          provide: getModelToken(WithdrawMethod.name),
          useValue: { tag: 'withdraw-method' },
        },
        {
          provide: StoredMediaService,
          useValue: { tag: 'stored-media', replace },
        },
        {
          provide: GoGoPassAccountLifecycleService,
          useValue: { tag: 'gogopass-lifecycle' },
        },
        { provide: UserAccountPort, useValue: port },
      ],
    }).compile();
    const service = moduleRef.get(UserService);
    await expect(
      service.uploadProfileAvatar(MEMBER, { originalname: 'a.jpg' } as never),
    ).rejects.toThrow('users store is down');
    expect(replace).not.toHaveBeenCalled();
  });
});
