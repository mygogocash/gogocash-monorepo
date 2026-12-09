import { Types } from 'mongoose';

import {
  MongoPushOutboxAdapter,
  PUSH_OUTBOX_PORT_PROVIDER,
} from './push-outbox.mongo.adapter';
import { PushOutboxPort } from './push-outbox.port';

/**
 * #6400 Parts 10 and 13: what the push outbox adapter sends, call for call, checked
 * in CI with no database. The real-MongoDB contract is
 * `push-outbox.port.contract.mongo.spec.ts`.
 */
const ID = new Types.ObjectId();
const NOW = new Date('2026-11-16T12:00:00.000Z');
const EXPIRES = new Date('2026-11-16T12:00:30.000Z');

const adapterOver = (model: unknown) =>
  new MongoPushOutboxAdapter(model as never);

describe('MongoPushOutboxAdapter queries', () => {
  it('ensureIndexes: createIndexes on the model, no arguments', async () => {
    const model = { createIndexes: jest.fn(async () => []) };
    await expect(adapterOver(model).ensureIndexes()).resolves.toBeUndefined();
    expect(model.createIndexes).toHaveBeenCalledTimes(1);
    expect(model.createIndexes).toHaveBeenCalledWith();
  });

  it('enqueueRetry: one create of the row with status retryable, attempts 1, the due time, and error_class only when non-empty', async () => {
    const model = { create: jest.fn(async () => ({})) };
    const adapter = adapterOver(model);
    const userId = new Types.ObjectId();
    const deviceId = new Types.ObjectId();
    const input = {
      userId,
      deviceId,
      transport: 'expo',
      idempotencyKey: 'k:push:o1:dev',
      payload: { title: 'T', body: 'B' },
      locale: 'th',
      availableAt: EXPIRES,
      errorClass: 'rate_limited',
    };

    await expect(adapter.enqueueRetry(input)).resolves.toBe('queued');
    expect(model.create).toHaveBeenCalledTimes(1);
    expect(model.create).toHaveBeenLastCalledWith({
      user_id: userId,
      device_id: deviceId,
      transport: 'expo',
      idempotency_key: 'k:push:o1:dev',
      payload: { title: 'T', body: 'B' },
      locale: 'th',
      status: 'retryable',
      attempts: 1,
      available_at: EXPIRES,
      error_class: 'rate_limited',
    });
    // The payload is copied, not shared with the caller.
    const call = model.create.mock.calls[0] as unknown as [
      { payload: unknown },
    ];
    expect(call[0].payload).not.toBe(input.payload);

    await adapter.enqueueRetry({ ...input, errorClass: undefined });
    await adapter.enqueueRetry({ ...input, errorClass: '' });
    for (const n of [1, 2]) {
      const sent = model.create.mock.calls[n] as unknown as [
        Record<string, unknown>,
      ];
      expect(sent[0]).not.toHaveProperty('error_class');
    }
  });

  it('enqueueRetry: a duplicate key (11000) is named, and any other error (11001, no code) is rethrown', async () => {
    const input = {
      userId: ID,
      deviceId: ID,
      transport: 'expo',
      idempotencyKey: 'k',
      payload: {},
      locale: 'en',
      availableAt: NOW,
    };
    const duplicate = {
      create: jest.fn(async () => {
        throw Object.assign(new Error('E11000'), { code: 11000 });
      }),
    };
    await expect(adapterOver(duplicate).enqueueRetry(input)).resolves.toBe(
      'duplicate',
    );
    for (const error of [
      Object.assign(new Error('x'), { code: 11001 }),
      new Error('network'),
    ]) {
      const model = {
        create: jest.fn(async () => {
          throw error;
        }),
      };
      await expect(adapterOver(model).enqueueRetry(input)).rejects.toBe(error);
    }
  });

  it('completeForDevices: one updateMany on the devices with a retryable or leased status, completing them and clearing the lease, and the modified count', async () => {
    const model = {
      updateMany: jest.fn(async () => ({ modifiedCount: 3 })),
    };
    const ids = [new Types.ObjectId(), new Types.ObjectId()];
    await expect(adapterOver(model).completeForDevices(ids, NOW)).resolves.toBe(
      3,
    );
    expect(model.updateMany).toHaveBeenCalledTimes(1);
    expect(model.updateMany).toHaveBeenCalledWith(
      {
        device_id: { $in: ids },
        status: { $in: ['retryable', 'leased'] },
      },
      {
        $set: {
          status: 'completed',
          completed_at: NOW,
          error_class: 'device_pruned',
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    model.updateMany.mockResolvedValue({} as never);
    await expect(adapterOver(model).completeForDevices(ids, NOW)).resolves.toBe(
      0,
    );
  });

  it('completeForDevices: a device id that is missing or not an id never reaches the store, and a real one beside it goes alone', async () => {
    // The store answers "rows changed" so that a call let through shows.
    const model = {
      updateMany: jest.fn(async () => ({ modifiedCount: 9 })),
    };
    for (const bad of [
      undefined,
      null,
      [],
      [undefined],
      [null],
      ['not-an-id', {}],
      'abc',
    ]) {
      await expect(
        adapterOver(model).completeForDevices(bad as never, NOW),
      ).resolves.toBe(0);
    }
    expect(model.updateMany).not.toHaveBeenCalled();

    const real = new Types.ObjectId();
    await expect(
      adapterOver(model).completeForDevices(
        [undefined, real, null] as never,
        NOW,
      ),
    ).resolves.toBe(9);
    expect(model.updateMany).toHaveBeenCalledTimes(1);
    expect(model.updateMany).toHaveBeenCalledWith(
      {
        device_id: { $in: [real] },
        status: { $in: ['retryable', 'leased'] },
      },
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'completed' }),
      }),
    );
  });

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
      createIndexes: jest.fn(async () => {
        throw failure;
      }),
      create: jest.fn(async () => {
        throw failure;
      }),
      updateMany: jest.fn(async () => {
        throw failure;
      }),
    };
    const adapter = adapterOver(model);
    await expect(adapter.ensureIndexes()).rejects.toBe(failure);
    await expect(
      adapter.enqueueRetry({
        userId: ID,
        deviceId: ID,
        transport: 'expo',
        idempotencyKey: 'k',
        payload: {},
        locale: 'en',
        availableAt: NOW,
      }),
    ).rejects.toBe(failure);
    await expect(adapter.completeForDevices([ID], NOW)).rejects.toBe(failure);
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
    const provider = PUSH_OUTBOX_PORT_PROVIDER as {
      provide: unknown;
      useFactory: (pool: unknown, model: unknown) => unknown;
    };
    expect(provider.provide).toBe(PushOutboxPort);
    expect(provider.useFactory(null, {})).toBeInstanceOf(
      MongoPushOutboxAdapter,
    );
    expect(() => provider.useFactory(null, undefined)).toThrow();
  });
});
