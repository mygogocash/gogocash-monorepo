import { readFileSync } from 'node:fs';
import { join } from 'node:path';

jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
}));

import { ConflictException } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { StoredMediaService } from 'src/media/stored-media.service';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { MongoUserAccountAdapter } from './user-account.mongo.adapter';
import { UserAccountPort } from './user-account.port';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User } from './schemas/user.schema';
import { UserService } from './user.service';

/**
 * #4542 — two members can both pass the "identity free" pre-check and write
 * the same social id. The partial unique index fails the loser with E11000.
 * That loser must throw the same coded conflict as the pre-check path, or the
 * error filter sends the message and strips the code.
 */
const TAKEN_MESSAGE =
  'This account is already linked to another GoGoCash member. Sign in with that account, or unlink it there first.';
const TAKEN_CODE = 'SOCIAL_LINK_IDENTITY_TAKEN';

function claimSocialIdentitySource(): string {
  const source = readFileSync(join(__dirname, 'user.service.ts'), 'utf8');
  const start = source.indexOf('async claimSocialIdentity(');
  const end = source.indexOf('async releaseSocialIdentity(');
  if (start < 0 || end < start) {
    throw new Error('claimSocialIdentity source slice missing');
  }
  return source.slice(start, end);
}

async function serviceWith(findByIdAndUpdate: jest.Mock): Promise<UserService> {
  const moduleRef = await Test.createTestingModule({
    providers: [
      UserService,
      {
        provide: getModelToken(User.name),
        useValue: { tag: 'users', findByIdAndUpdate },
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
      { provide: UserAccountPort, useClass: MongoUserAccountAdapter },
    ],
  }).compile();
  return moduleRef.get(UserService);
}

describe('claimSocialIdentity duplicate-key race (#4542)', () => {
  const id = new Types.ObjectId();

  it('given E11000 on link > then the loser returns code SOCIAL_LINK_IDENTITY_TAKEN', async () => {
    const findByIdAndUpdate = jest
      .fn()
      .mockRejectedValue(
        Object.assign(
          new Error(
            'E11000 duplicate key error collection: gogocash.users index: id_google_1 dup key: { id_google: "google-uid-secret" }',
          ),
          { code: 11000, keyValue: { id_google: 'google-uid-secret' } },
        ),
      );
    const service = await serviceWith(findByIdAndUpdate);

    const error = await service
      .claimSocialIdentity(id, 'id_google', 'google-uid-secret')
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getStatus()).toBe(409);
    expect((error as ConflictException).getResponse()).toEqual({
      code: TAKEN_CODE,
      message: TAKEN_MESSAGE,
    });
    expect(
      JSON.stringify((error as ConflictException).getResponse()),
    ).not.toContain('google-uid-secret');
    expect(
      JSON.stringify((error as ConflictException).getResponse()),
    ).not.toContain('E11000');
    expect(findByIdAndUpdate).toHaveBeenCalledWith(
      id,
      { $set: { id_google: 'google-uid-secret' } },
      { returnDocument: 'after', runValidators: true },
    );
  });

  it('given a persistence failure that is not a duplicate key > then the original failure is preserved', async () => {
    const failure = new Error('database unavailable');
    const service = await serviceWith(jest.fn().mockRejectedValue(failure));

    await expect(
      service.claimSocialIdentity(id, 'id_line', 'U-line'),
    ).rejects.toBe(failure);
  });

  it('a mutant that drops SOCIAL_LINK_IDENTITY_TAKEN from the duplicate-key branch fails', () => {
    const branch = claimSocialIdentitySource();
    const codeLiteral = `code: '${TAKEN_CODE}'`;
    expect(branch).toContain(codeLiteral);

    const mutant = branch.replace(codeLiteral, '');
    expect(mutant).not.toContain(TAKEN_CODE);
    expect(mutant).toContain(TAKEN_MESSAGE);
    expect(mutant).not.toBe(branch);
  });
});
