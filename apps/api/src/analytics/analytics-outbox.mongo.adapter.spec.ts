import { Types } from 'mongoose';

import {
  ANALYTICS_OUTBOX_PORT_PROVIDER,
  MongoAnalyticsOutboxAdapter,
} from './analytics-outbox.mongo.adapter';
import { AnalyticsOutboxPort } from './analytics-outbox.port';

/**
 * #6400 Part 8: what the outbox adapter sends, call for call, checked in CI
 * with no database. The real-MongoDB contract is
 * `analytics-outbox.port.contract.mongo.spec.ts`.
 */
const ID = new Types.ObjectId();
const NOW = new Date('2026-11-16T12:00:00.000Z');
const EXPIRES = new Date('2026-11-16T12:00:30.000Z');

const adapterOver = (model: unknown) =>
  new MongoAnalyticsOutboxAdapter(model as never);

describe('MongoAnalyticsOutboxAdapter queries', () => {
  it('claimNext: one findOneAndUpdate, the three-way $or on the caller now, the lease fields and the attempt count, returnDocument after, sort createdAt 1', async () => {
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
          { status: 'pending', available_at: { $lte: NOW } },
          { status: 'retryable', available_at: { $lte: NOW } },
          {
            status: 'leased',
            lease_expires_at: { $lte: NOW },
          },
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
      { returnDocument: 'after', sort: { createdAt: 1 } },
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

  it('markCompleted: updateOne on the id and the token, completed with both times, four fields unset', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };

    await expect(
      adapterOver(model).markCompleted(ID, 'tok', NOW),
    ).resolves.toBe('applied');

    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      {
        $set: { status: 'completed', completed_at: NOW, delivered_at: NOW },
        $unset: {
          lease_token: 1,
          lease_expires_at: 1,
          last_error: 1,
          error_class: 1,
        },
      },
    );
  });

  it('markQuarantined: updateOne on the id and the token, quarantined with the failure, token and expiry unset', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };

    await adapterOver(model).markQuarantined(ID, 'tok', {
      message: 'HTTP 400',
      errorClass: 'client_error',
    });

    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      {
        $set: {
          status: 'quarantined',
          last_error: 'HTTP 400',
          error_class: 'client_error',
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  });

  it('markRetryable: updateOne on the id and the token, retryable with the new available_at and the failure, token and expiry unset', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };

    await adapterOver(model).markRetryable(ID, 'tok', {
      availableAt: EXPIRES,
      message: 'HTTP 429',
      errorClass: 'rate_limited',
    });

    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      {
        $set: {
          status: 'retryable',
          available_at: EXPIRES,
          last_error: 'HTTP 429',
          error_class: 'rate_limited',
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  });

  it('answers lost when no row matched', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 0 })) };
    await expect(
      adapterOver(model).markCompleted(ID, 'tok', NOW),
    ).resolves.toBe('lost');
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
    };
    const adapter = adapterOver(model);
    await expect(
      adapter.claimNext({ leaseToken: 't', now: NOW, leaseExpiresAt: EXPIRES }),
    ).rejects.toBe(failure);
    await expect(adapter.markCompleted(ID, 't', NOW)).rejects.toBe(failure);
    await expect(
      adapter.markQuarantined(ID, 't', { message: 'm', errorClass: 'e' }),
    ).rejects.toBe(failure);
    await expect(
      adapter.markRetryable(ID, 't', {
        availableAt: NOW,
        message: 'm',
        errorClass: 'e',
      }),
    ).rejects.toBe(failure);
  });

  it('is provided under the port', () => {
    expect(ANALYTICS_OUTBOX_PORT_PROVIDER).toEqual({
      provide: AnalyticsOutboxPort,
      useClass: MongoAnalyticsOutboxAdapter,
    });
  });
});
