import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { mergedAccountRefusal } from 'src/user/merged-account-lock';
import { fakeRewardKeyStore } from 'src/test-support/reward-key-store';
import {
  closedAccountCreditRefusal,
  disabledAccountCreditRefusal,
  frozenWalletCreditRefusal,
} from '../wallets/frozen-wallet-refusal';
import { assertRewardWithinCap } from './reward-cap';
import { compensationNotForOrderOffRefusal } from './compensation-order';
import {
  REWARD_KEY_RELEASED,
  assertRewardKeyNotReleased,
  recordRewardKeyRefusal,
  rewardKeyRefusalCode,
} from './reward-key-release';

/**
 * #5484: which grant refusals are recorded against a key, and the two
 * helpers every reward grant calls: the recorder (after the transaction,
 * never changing the refusal) and the released-key check (inside it).
 */

const ACTOR = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };
const SESSION = {} as never;

function capRefusal(): unknown {
  try {
    assertRewardWithinCap(10_000.01, 'THB');
  } catch (error) {
    return error;
  }
  throw new Error('expected the cap to refuse');
}

describe('rewardKeyRefusalCode (#5484)', () => {
  it.each<[string, () => unknown, string]>([
    [
      'a closed account (403)',
      () => closedAccountCreditRefusal(),
      'account_closed',
    ],
    [
      'a frozen wallet (403)',
      () => frozenWalletCreditRefusal(),
      'wallet_frozen',
    ],
    [
      'a disabled account (403, #5376)',
      () => disabledAccountCreditRefusal(),
      'account_disabled',
    ],
    ['a merged account (409)', () => mergedAccountRefusal(), 'account_merged'],
    [
      "the single give's missing member (400)",
      () => new HttpException({ message: 'User not found' }, 400),
      'member_not_found',
    ],
    [
      "the reward record writer's missing member (404)",
      () =>
        new NotFoundException(
          `User ${new Types.ObjectId().toHexString()} not found`,
        ),
      'member_not_found',
    ],
    ['over the cap (400)', capRefusal, 'over_cap'],
    [
      'a new compensation (400)',
      () =>
        new BadRequestException({
          code: 'COMPENSATION_FROM_MEMBER_WALLET',
          message: 'Compensation must name its order.',
        }),
      'compensation',
    ],
  ])('%s > %s', (_label, make, code) => {
    expect(rewardKeyRefusalCode(make())).toBe(code);
  });

  it.each<[string, () => unknown]>([
    [
      'a key that holds another reward',
      () =>
        new ConflictException(
          'This Idempotency-Key is already bound to a different reward grant.',
        ),
    ],
    [
      'a key spent as a reward record',
      () =>
        new ConflictException({
          code: 'REWARD_KEY_ALREADY_GRANTED_AS_RECORD',
          message: 'already',
        }),
    ],
    [
      'a released key',
      () => new ConflictException({ code: REWARD_KEY_RELEASED, message: 'x' }),
    ],
    [
      'head office only',
      () => new ForbiddenException('Minting stays HQ-only.'),
    ],
    [
      'a malformed body',
      () => new BadRequestException('reward currency must be THB or USD'),
    ],
    [
      'a missing key header',
      () =>
        new BadRequestException(
          'The Idempotency-Key header you provided is not valid.',
        ),
    ],
    [
      'the idempotency index not ready',
      () =>
        new ServiceUnavailableException({
          code: 'REWARD_CONVERSION_IDEMPOTENCY_INDEX_NOT_READY',
          message: 'x',
        }),
    ],
    [
      // #4179: the switch, not the key; the same send gives once it is on.
      'a compensation not for an order while its switch is off (503)',
      () => compensationNotForOrderOffRefusal(),
    ],
    [
      'another not found',
      () => new NotFoundException('Scheduled reward not found'),
    ],
    [
      'a write conflict',
      () =>
        Object.assign(new Error('WriteConflict'), {
          code: 112,
          errorLabels: ['TransientTransactionError'],
        }),
    ],
    ['a timeout', () => new Error('Server selection timed out after 30000 ms')],
    ['a lost commit', () => new Error('Transaction commit result unknown')],
    ['not an error at all', () => 'boom'],
  ])('%s > not recorded', (_label, make) => {
    expect(rewardKeyRefusalCode(make())).toBeNull();
  });
});

describe('recordRewardKeyRefusal (#5484)', () => {
  const user = new Types.ObjectId().toHexString();

  it('writes the first refusal as an upsert that only sets fields on insert', async () => {
    const keys = fakeRewardKeyStore();

    await recordRewardKeyRefusal(keys.refusalModel as never, {
      error: closedAccountCreditRefusal(),
      key: ' admin-reward:abc ',
      user: user.toUpperCase(),
      actor: ACTOR,
      source: 'single',
    });

    expect(keys.refusalWrites).toEqual([
      {
        filter: { idempotency_key: 'admin-reward:abc' },
        update: {
          $setOnInsert: {
            user_id: new Types.ObjectId(user),
            actor_id: ACTOR.id,
            actor_label: ACTOR.label,
            code: 'account_closed',
            source: 'single',
            createdAt: expect.any(Date),
          },
        },
        options: { upsert: true },
      },
    ]);
    expect(keys.refusals).toHaveLength(1);
  });

  it.each<[string, unknown, unknown]>([
    ['a key with a space inside', 'admin reward', user],
    ['a key over 128 characters', 'k'.repeat(129), user],
    ['no key', undefined, user],
    ['a 12-character member id', 'admin-reward:x', 'aaaaaaaaaaaa'],
    ['no member id', 'admin-reward:x', undefined],
  ])('%s > nothing written', async (_label, key, member) => {
    const keys = fakeRewardKeyStore();

    await recordRewardKeyRefusal(keys.refusalModel as never, {
      error: closedAccountCreditRefusal(),
      key,
      user: member,
      actor: ACTOR,
      source: 'single',
    });

    expect(keys.refusalWrites).toEqual([]);
  });

  it('a refusal that is not recorded writes nothing', async () => {
    const keys = fakeRewardKeyStore();

    await recordRewardKeyRefusal(keys.refusalModel as never, {
      error: new Error('WriteConflict'),
      key: 'admin-reward:x',
      user,
      actor: ACTOR,
      source: 'list',
    });

    expect(keys.refusalWrites).toEqual([]);
  });

  it('never throws: a failed write, a racing duplicate and a missing model all resolve', async () => {
    const keys = fakeRewardKeyStore();
    const input = {
      error: frozenWalletCreditRefusal(),
      key: 'admin-reward:x',
      user,
      actor: ACTOR,
      source: 'single' as const,
    };

    keys.failures.refusalWrite = new Error('connection reset');
    await expect(
      recordRewardKeyRefusal(keys.refusalModel as never, input),
    ).resolves.toBeUndefined();
    keys.failures.refusalWrite = Object.assign(new Error('E11000'), {
      code: 11000,
    });
    await expect(
      recordRewardKeyRefusal(keys.refusalModel as never, input),
    ).resolves.toBeUndefined();
    await expect(
      recordRewardKeyRefusal(undefined, input),
    ).resolves.toBeUndefined();
  });
});

describe('assertRewardKeyNotReleased (#5484)', () => {
  it('passes a key that is not released, reading it in the session', async () => {
    const keys = fakeRewardKeyStore();

    await expect(
      assertRewardKeyNotReleased(
        keys.releaseModel as never,
        'admin-reward:open',
        SESSION,
      ),
    ).resolves.toBeUndefined();
    expect(keys.releaseReads).toEqual([
      { key: 'admin-reward:open', inSession: true },
    ]);
  });

  it('refuses a released key with 409 REWARD_KEY_RELEASED', async () => {
    const keys = fakeRewardKeyStore();
    keys.seedRelease('admin-reward:gone', new Types.ObjectId().toHexString());

    const outcome = await assertRewardKeyNotReleased(
      keys.releaseModel as never,
      'admin-reward:gone',
      SESSION,
    ).catch((error: unknown) => error);

    expect(outcome).toBeInstanceOf(ConflictException);
    expect((outcome as ConflictException).getResponse()).toEqual({
      code: 'REWARD_KEY_RELEASED',
      message:
        'This reward was dropped by a money approver, so its key can never pay. Nothing was credited.',
    });
  });

  it('fails closed with 503 when the release store is not wired', async () => {
    const outcome = await assertRewardKeyNotReleased(
      undefined,
      'admin-reward:any',
      SESSION,
    ).catch((error: unknown) => error);

    expect(outcome).toBeInstanceOf(ServiceUnavailableException);
  });
});
