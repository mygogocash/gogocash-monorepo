import { Types } from 'mongoose';

import {
  MongoPushOutboxAdapter,
  PUSH_OUTBOX_PORT_PROVIDER,
} from './push-outbox.mongo.adapter';
import { PushOutboxPort } from './push-outbox.port';

/**
 * #6400 Part 10: what the push outbox adapter sends, call for call, checked
 * in CI with no database. The real-MongoDB contract is
 * `push-outbox.port.contract.mongo.spec.ts`.
 */
const ID = new Types.ObjectId();
const NOW = new Date('2026-11-16T12:00:00.000Z');
const EXPIRES = new Date('2026-11-16T12:00:30.000Z');

const adapterOver = (model: unknown) =>
  new MongoPushOutboxAdapter(model as never);

describe('MongoPushOutboxAdapter queries', () => {
  it('claimNext: one findOneAndUpdate, the two-way $or on the caller now (no pending), the lease fields and the attempt count, returnDocument after, sort available_at 1', async () => {
    const plain = { _id: ID, payload: {} };
    const toObject = jest.fn(() => plain);
    const model = {
      findOneAndUpdate: jest.fn(async () => ({ toObject })),
    };

    const answer = await adapterOver(model).claimNext({
      leaseToken: 'tok',
      now: NOW,
      leaseExpiresAt: EXPIRES,
    });

    expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      {
        $or: [
          { status: 'retryable', available_at: { $lte: NOW } },
          { status: 'leased', lease_expires_at: { $lte: NOW } },
        ],
      },
      {
        $set: {
          status: 'leased',
          lease_token: 'tok',
          lease_expires_at: EXPIRES,
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after', sort: { available_at: 1 } },
    );
    expect(toObject).toHaveBeenCalledWith({ minimize: false });
    expect(answer).toBe(plain);
  });

  it('claimNext: answers null for no row, without reading a document', async () => {
    const model = { findOneAndUpdate: jest.fn(async () => null) };
    await expect(
      adapterOver(model).claimNext({
        leaseToken: 't',
        now: NOW,
        leaseExpiresAt: EXPIRES,
      }),
    ).resolves.toBeNull();
  });

  it.each([
    ['markCompleted', 'completed'],
    ['markQuarantined', 'quarantined'],
  ] as const)(
    '%s: updateOne on the id and the token, the status and completed_at with the class, token and expiry unset',
    async (method, status) => {
      const model = {
        updateOne: jest.fn(async () => ({ matchedCount: 1 })),
      };

      await expect(
        adapterOver(model)[method](ID, 'tok', {
          at: NOW,
          errorClass: 'device_pruned',
        }),
      ).resolves.toBe('applied');

      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: ID, lease_token: 'tok' },
        {
          $set: { status, completed_at: NOW, error_class: 'device_pruned' },
          $unset: { lease_token: 1, lease_expires_at: 1 },
        },
      );
    },
  );

  it.each([
    ['markCompleted', undefined],
    ['markCompleted', ''],
    ['markQuarantined', undefined],
    ['markQuarantined', ''],
  ] as const)(
    '%s with class %p: error_class is not in the $set',
    async (method, errorClass) => {
      const model = {
        updateOne: jest.fn(async () => ({ matchedCount: 1 })),
      };
      await adapterOver(model)[method](ID, 'tok', { at: NOW, errorClass });
      const update = (
        model.updateOne.mock.calls[0] as unknown as [
          unknown,
          { $set: Record<string, unknown> },
        ]
      )[1];
      expect(update.$set).not.toHaveProperty('error_class');
      expect(update.$set).toHaveProperty('completed_at', NOW);
    },
  );

  it('markRetryable: updateOne on the id and the token, retryable with the new available_at and the class, token and expiry unset', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };

    await expect(
      adapterOver(model).markRetryable(ID, 'tok', {
        availableAt: EXPIRES,
        errorClass: 'rate_limited',
      }),
    ).resolves.toBe('applied');

    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      {
        $set: {
          status: 'retryable',
          available_at: EXPIRES,
          error_class: 'rate_limited',
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  });

  it('markRetryable with no class: error_class is not in the $set', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
    await adapterOver(model).markRetryable(ID, 'tok', {
      availableAt: EXPIRES,
    });
    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      {
        $set: { status: 'retryable', available_at: EXPIRES },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  });

  it('answers lost when no row matched', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 0 })) };
    await expect(
      adapterOver(model).markCompleted(ID, 'tok', { at: NOW }),
    ).resolves.toBe('lost');
  });

  it('deleteCompletedUpTo: deleteMany on completed rows at or before the cutoff, and the count', async () => {
    const model = {
      deleteMany: jest.fn(async () => ({ deletedCount: 3 })),
    };
    await expect(adapterOver(model).deleteCompletedUpTo(NOW)).resolves.toBe(3);
    expect(model.deleteMany).toHaveBeenCalledWith({
      status: 'completed',
      completed_at: { $lte: NOW },
    });
  });

  it('lets a store failure out of every method', async () => {
    const failure = new Error('store down');
    const model = {
      findOneAndUpdate: jest.fn(async () => {
        throw failure;
      }),
      updateOne: jest.fn(async () => {
        throw failure;
      }),
      deleteMany: jest.fn(async () => {
        throw failure;
      }),
    };
    const adapter = adapterOver(model);
    await expect(
      adapter.claimNext({ leaseToken: 't', now: NOW, leaseExpiresAt: EXPIRES }),
    ).rejects.toBe(failure);
    await expect(adapter.markCompleted(ID, 't', { at: NOW })).rejects.toBe(
      failure,
    );
    await expect(adapter.markQuarantined(ID, 't', { at: NOW })).rejects.toBe(
      failure,
    );
    await expect(
      adapter.markRetryable(ID, 't', { availableAt: NOW }),
    ).rejects.toBe(failure);
    await expect(adapter.deleteCompletedUpTo(NOW)).rejects.toBe(failure);
  });

  it('is provided under the port', () => {
    expect(PUSH_OUTBOX_PORT_PROVIDER).toEqual({
      provide: PushOutboxPort,
      useClass: MongoPushOutboxAdapter,
    });
  });
});
