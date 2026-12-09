import { Types } from 'mongoose';

import {
  EXPO_RECEIPT_PORT_PROVIDER,
  MongoExpoReceiptAdapter,
} from './expo-receipt.mongo.adapter';
import { ExpoReceiptPort } from './expo-receipt.port';

/**
 * #6400 Part 12: what the Expo receipt adapter sends, call for call, checked
 * in CI with no database. The real-MongoDB contract is
 * `expo-receipt.port.contract.mongo.spec.ts`.
 */
const ID = new Types.ObjectId();
const DEVICE = new Types.ObjectId();
const NOW = new Date('2026-11-16T12:00:00.000Z');
const EXPIRES = new Date('2026-11-16T12:01:00.000Z');
const UNSET = { lease_token: 1, lease_expires_at: 1 };

const adapterOver = (model: unknown) =>
  new MongoExpoReceiptAdapter(model as never);

describe('MongoExpoReceiptAdapter queries', () => {
  it('ensureIndexes: createIndexes on the model, no arguments', async () => {
    const model = { createIndexes: jest.fn(async () => []) };
    await expect(adapterOver(model).ensureIndexes()).resolves.toBeUndefined();
    expect(model.createIndexes).toHaveBeenCalledWith();
  });

  it('recordTickets: one unordered bulkWrite of upserts that only set on insert, the same available_at for every ticket', async () => {
    const other = new Types.ObjectId();
    const model = { bulkWrite: jest.fn(async () => ({})) };

    await adapterOver(model).recordTickets(
      [
        { receiptId: 'r-1', deviceId: DEVICE },
        { receiptId: 'r-2', deviceId: other },
      ],
      EXPIRES,
    );

    expect(model.bulkWrite).toHaveBeenCalledTimes(1);
    expect(model.bulkWrite).toHaveBeenCalledWith(
      [
        {
          updateOne: {
            filter: { receipt_id: 'r-1' },
            update: {
              $setOnInsert: {
                receipt_id: 'r-1',
                device_id: DEVICE,
                status: 'pending',
                attempts: 0,
                available_at: EXPIRES,
              },
            },
            upsert: true,
          },
        },
        {
          updateOne: {
            filter: { receipt_id: 'r-2' },
            update: {
              $setOnInsert: {
                receipt_id: 'r-2',
                device_id: other,
                status: 'pending',
                attempts: 0,
                available_at: EXPIRES,
              },
            },
            upsert: true,
          },
        },
      ],
      { ordered: false },
    );
  });

  it('claimNext: one findOneAndUpdate, the three-way $or on the caller now (pending, retryable, lapsed lease), the lease fields and the attempt count, returnDocument after, sort available_at 1', async () => {
    const plain = { _id: ID };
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
          { status: 'pending', available_at: { $lte: NOW } },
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

  it('claimNext: answers null for no row', async () => {
    const model = { findOneAndUpdate: jest.fn(async () => null) };
    await expect(
      adapterOver(model).claimNext({
        leaseToken: 't',
        now: NOW,
        leaseExpiresAt: EXPIRES,
      }),
    ).resolves.toBeNull();
  });

  it('releaseUnspent: updateOne on the id and the token, retryable, one attempt back, token and expiry unset', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
    await expect(adapterOver(model).releaseUnspent(ID, 'tok')).resolves.toBe(
      'applied',
    );
    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      {
        $set: { status: 'retryable' },
        $inc: { attempts: -1 },
        $unset: UNSET,
      },
    );
  });

  it.each([
    ['markCompleted', 'completed'],
    ['markQuarantined', 'quarantined'],
  ] as const)(
    '%s: updateOne on the id and the token, the status and completed_at with the class, token and expiry unset',
    async (method, status) => {
      const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
      await expect(
        adapterOver(model)[method](ID, 'tok', {
          at: NOW,
          errorClass: 'DeviceNotRegistered',
        }),
      ).resolves.toBe('applied');
      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: ID, lease_token: 'tok' },
        {
          $set: {
            status,
            completed_at: NOW,
            error_class: 'DeviceNotRegistered',
          },
          $unset: UNSET,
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
      const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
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

  it('markRetryable: retryable with the class and the new available_at, token and expiry unset; an empty class is still written', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
    await expect(
      adapterOver(model).markRetryable(ID, 'tok', {
        availableAt: EXPIRES,
        errorClass: '',
      }),
    ).resolves.toBe('applied');
    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      {
        $set: {
          status: 'retryable',
          error_class: '',
          available_at: EXPIRES,
        },
        $unset: UNSET,
      },
    );
  });

  it('answers lost when no row matched', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 0 })) };
    const adapter = adapterOver(model);
    await expect(adapter.releaseUnspent(ID, 'tok')).resolves.toBe('lost');
    await expect(adapter.markCompleted(ID, 'tok', { at: NOW })).resolves.toBe(
      'lost',
    );
  });

  it('deleteCompletedUpTo: deleteMany on completed rows at or before the cutoff, and the count', async () => {
    const model = { deleteMany: jest.fn(async () => ({ deletedCount: 3 })) };
    await expect(adapterOver(model).deleteCompletedUpTo(NOW)).resolves.toBe(3);
    expect(model.deleteMany).toHaveBeenCalledWith({
      status: 'completed',
      completed_at: { $lte: NOW },
    });
  });

  it('lets a store failure out of every method', async () => {
    const failure = new Error('store down');
    const boom = jest.fn(async () => {
      throw failure;
    });
    const adapter = adapterOver({
      createIndexes: boom,
      bulkWrite: boom,
      findOneAndUpdate: boom,
      updateOne: boom,
      deleteMany: boom,
    });
    await expect(adapter.ensureIndexes()).rejects.toBe(failure);
    await expect(
      adapter.recordTickets([{ receiptId: 'r', deviceId: DEVICE }], NOW),
    ).rejects.toBe(failure);
    await expect(
      adapter.claimNext({ leaseToken: 't', now: NOW, leaseExpiresAt: EXPIRES }),
    ).rejects.toBe(failure);
    await expect(adapter.releaseUnspent(ID, 't')).rejects.toBe(failure);
    await expect(adapter.markCompleted(ID, 't', { at: NOW })).rejects.toBe(
      failure,
    );
    await expect(adapter.markQuarantined(ID, 't', { at: NOW })).rejects.toBe(
      failure,
    );
    await expect(
      adapter.markRetryable(ID, 't', { availableAt: NOW, errorClass: 'e' }),
    ).rejects.toBe(failure);
    await expect(adapter.deleteCompletedUpTo(NOW)).rejects.toBe(failure);
  });

  it('is provided under the port', () => {
    const provider = EXPO_RECEIPT_PORT_PROVIDER as {
      provide: unknown;
      useFactory: (pool: unknown, model: unknown) => unknown;
    };
    expect(provider.provide).toBe(ExpoReceiptPort);
    expect(provider.useFactory(null, {})).toBeInstanceOf(
      MongoExpoReceiptAdapter,
    );
    expect(() => provider.useFactory(null, undefined)).toThrow();
  });
});
