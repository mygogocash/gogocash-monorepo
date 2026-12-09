import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoRewardListAdapter } from './reward-list.mongo.adapter';

type Row = Record<string, unknown>;

const VALID_USER = '640514000000000000000001';
const VALID_RECORD = '640514000000000000000002';

function makeAdapter() {
  const scheduledFindOne = jest.fn(() => ({
    session: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn(async () => null),
  }));
  const walletFindOne = jest.fn(() => ({
    session: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn(async () => null),
  }));
  const conversionFindOne = jest.fn(() => ({
    session: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn(async () => null),
  }));
  const userFind = jest.fn(() => ({
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn(async () => []),
  }));
  const userFindOneAndUpdate = jest.fn(() => ({
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn(async () => null),
  }));
  const userFindOne = jest.fn(() => ({
    session: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn(async () => null),
  }));
  const connection = {
    db: undefined,
    startSession: jest.fn(async () => ({
      withTransaction: async (fn: () => Promise<void>) => fn(),
      endSession: async () => undefined,
    })),
  };
  const adapter = new MongoRewardListAdapter(
    {
      find: userFind,
      findOne: userFindOne,
      findOneAndUpdate: userFindOneAndUpdate,
    } as never,
    { findOne: walletFindOne } as never,
    { findOne: conversionFindOne } as never,
    connection as never,
    { appendRequired: jest.fn() } as never,
    {
      findOne: scheduledFindOne,
      create: jest.fn(),
      createIndexes: jest.fn(),
    } as never,
    { findOne: jest.fn(), create: jest.fn() } as never,
    { findOne: jest.fn() } as never,
  );
  return {
    adapter,
    spies: {
      scheduledFindOne,
      walletFindOne,
      conversionFindOne,
      userFind,
      userFindOneAndUpdate,
      startSession: connection.startSession,
    },
  };
}

const dummyActor = {
  id: 'admin-1',
  label: 'admin@example.invalid',
  email: 'admin@example.invalid',
};

const dummyEffect = {
  type: 'credit' as const,
  amount: 10,
  currency: 'THB' as const,
  reason: 'Reward test',
  reward_kind: 'giveaway' as const,
  pay_at: null,
};

describe('MongoRewardListAdapter NoSQL injection guards (#176-#183)', () => {
  it('binds validated primitive and ObjectId filters without wrapping idempotency_key', async () => {
    const { adapter, spies } = makeAdapter();
    await expect(
      adapter.readPlanState({ userId: VALID_USER, idempotencyKey: 'give-k1' }),
    ).resolves.toEqual({ kind: 'open' });

    const scheduledFilter = (
      spies.scheduledFindOne.mock.calls as Row[][]
    )[0][0];
    expect(scheduledFilter.user_id).toBeInstanceOf(Types.ObjectId);
    expect(scheduledFilter.idempotency_key).toBe('give-k1');

    const walletFilter = (spies.walletFindOne.mock.calls as Row[][])[0][0];
    expect(walletFilter.user_id).toBeInstanceOf(Types.ObjectId);
    expect(walletFilter.idempotency_key).toBe('give-k1');

    const conversionFilter = (
      spies.conversionFindOne.mock.calls as Row[][]
    )[0][0];
    expect(conversionFilter.reward_idempotency_key).toBe('give-k1');
  });

  it('rejects $-operator objects and invalid ObjectIds before touching any model', async () => {
    const { adapter, spies } = makeAdapter();
    const operatorKey = { $ne: '' } as unknown as string;
    const protoPayload = JSON.parse(
      '{"__proto__":{"polluted":true}}',
    ) as string;

    await expect(
      adapter.readPlanState({
        userId: VALID_USER,
        idempotencyKey: operatorKey,
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.readPlanState({
        userId: VALID_USER,
        idempotencyKey: protoPayload,
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.readPlanState({
        userId: operatorKey,
        idempotencyKey: 'give-k1',
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(adapter.findMemberEmails([operatorKey])).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      adapter.findMemberEmails(operatorKey as unknown as string[]),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.readAdjustmentAfterUnknown({
        userId: VALID_USER,
        idempotencyKey: operatorKey,
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.readScheduledAfterUnknown({
        userId: VALID_USER,
        idempotencyKey: operatorKey,
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.payRow({
        userId: VALID_USER,
        idempotencyKey: operatorKey,
        effect: dummyEffect,
        effectHash: 'hash',
        recordId: VALID_RECORD,
        actor: dummyActor,
        activity: {} as never,
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.scheduleRow({
        userId: VALID_USER,
        idempotencyKey: operatorKey,
        effect: dummyEffect,
        effectHash: 'hash',
        amountMinor: 1000,
        payAt: new Date('2099-01-01T00:00:00.000Z'),
        scheduledId: VALID_RECORD,
        actor: dummyActor,
        activity: {} as never,
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.recordRefusal({
        code: 'member_not_found',
        key: operatorKey,
        user: VALID_USER,
        actor: dummyActor,
      }),
    ).rejects.toThrow(BadRequestException);

    expect(spies.scheduledFindOne).not.toHaveBeenCalled();
    expect(spies.walletFindOne).not.toHaveBeenCalled();
    expect(spies.conversionFindOne).not.toHaveBeenCalled();
    expect(spies.userFind).not.toHaveBeenCalled();
    expect(spies.userFindOneAndUpdate).not.toHaveBeenCalled();
    expect(spies.startSession).not.toHaveBeenCalled();
  });
});
