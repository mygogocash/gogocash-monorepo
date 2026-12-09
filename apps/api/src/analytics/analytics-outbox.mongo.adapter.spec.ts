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
          {
            status: 'leased',
            lease_expires_at: null,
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

  it('discard: deleteOne on the id and the token, answered applied or lost', async () => {
    const model = { deleteOne: jest.fn(async () => ({ deletedCount: 1 })) };

    await expect(adapterOver(model).discard(ID, 'tok')).resolves.toBe(
      'applied',
    );
    expect(model.deleteOne).toHaveBeenCalledWith({
      _id: ID,
      lease_token: 'tok',
    });
    model.deleteOne.mockResolvedValueOnce({ deletedCount: 0 } as never);
    await expect(adapterOver(model).discard(ID, 'tok')).resolves.toBe('lost');
  });

  it('parkUntil: updateOne on the id and the token, retryable, attempts down by 1 to undo the claim, token and expiry unset', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };

    await expect(
      adapterOver(model).parkUntil(ID, 'tok', {
        availableAt: EXPIRES,
        message: 'erased-member check failed; will retry',
        errorClass: 'erased_check_failed',
      }),
    ).resolves.toBe('applied');

    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      {
        $set: {
          status: 'retryable',
          available_at: EXPIRES,
          last_error: 'erased-member check failed; will retry',
          error_class: 'erased_check_failed',
        },
        $inc: { attempts: -1 },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    model.updateOne.mockResolvedValueOnce({ matchedCount: 0 } as never);
    await expect(
      adapterOver(model).parkUntil(ID, 'tok', {
        availableAt: EXPIRES,
        message: 'm',
        errorClass: 'e',
      }),
    ).resolves.toBe('lost');
  });

  it('answers lost when no row matched', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 0 })) };
    await expect(
      adapterOver(model).markCompleted(ID, 'tok', NOW),
    ).resolves.toBe('lost');
  });

  it('enqueue: one findOneAndUpdate on the pair, $setOnInsert with the nine fields, upsert and returnDocument after, answers the plain row with empty objects kept', async () => {
    const plain = { _id: ID, payload: {} };
    const toObject = jest.fn(() => plain);
    const model = { findOneAndUpdate: jest.fn(async () => ({ toObject })) };
    const payload = { band: '1k-5k' };

    const answer = await adapterOver(model).enqueue({
      sourceType: 'analytics_money_event',
      sourceEventId: 'conversion:abc',
      eventName: 'conversion_recorded',
      distinctId: 'user-1',
      payload,
      occurredAt: NOW,
      availableAt: EXPIRES,
    });

    expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      {
        source_type: 'analytics_money_event',
        source_event_id: 'conversion:abc',
      },
      {
        $setOnInsert: {
          source_type: 'analytics_money_event',
          source_event_id: 'conversion:abc',
          event_name: 'conversion_recorded',
          distinct_id: 'user-1',
          payload,
          occurred_at: NOW,
          status: 'pending',
          attempts: 0,
          available_at: EXPIRES,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    expect(toObject).toHaveBeenCalledWith({ minimize: false });
    expect(answer).toBe(plain);
  });

  it('enqueue: an answer of no document is an error, never a null row', async () => {
    const model = { findOneAndUpdate: jest.fn(async () => null) };
    await expect(
      adapterOver(model).enqueue({
        sourceType: 's',
        sourceEventId: 'e',
        eventName: 'n',
        distinctId: 'd',
        payload: {},
        occurredAt: NOW,
        availableAt: NOW,
      }),
    ).rejects.toThrow(/answered no row/);
  });

  it('deleteDeliveredUpTo: deleteMany on completed rows delivered at or before the cutoff, answers deletedCount', async () => {
    const model = { deleteMany: jest.fn(async () => ({ deletedCount: 3 })) };

    await expect(adapterOver(model).deleteDeliveredUpTo(NOW)).resolves.toBe(3);

    expect(model.deleteMany).toHaveBeenCalledTimes(1);
    expect(model.deleteMany).toHaveBeenCalledWith({
      status: 'completed',
      delivered_at: { $lte: NOW },
    });
  });

  it('deleteDeliveredUpTo: answers 0 when the driver gives no deletedCount', async () => {
    const model = { deleteMany: jest.fn(async () => ({})) };
    await expect(adapterOver(model).deleteDeliveredUpTo(NOW)).resolves.toBe(0);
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
      deleteOne: jest.fn(async () => {
        throw failure;
      }),
    };
    const adapter = adapterOver(model);
    await expect(
      adapter.enqueue({
        sourceType: 's',
        sourceEventId: 'e',
        eventName: 'n',
        distinctId: 'd',
        payload: {},
        occurredAt: NOW,
        availableAt: NOW,
      }),
    ).rejects.toBe(failure);
    await expect(adapter.deleteDeliveredUpTo(NOW)).rejects.toBe(failure);
    await expect(
      adapter.claimNext({ leaseToken: 't', now: NOW, leaseExpiresAt: EXPIRES }),
    ).rejects.toBe(failure);
    await expect(adapter.markCompleted(ID, 't', NOW)).rejects.toBe(failure);
    await expect(adapter.discard(ID, 't')).rejects.toBe(failure);
    await expect(
      adapter.parkUntil(ID, 't', {
        availableAt: NOW,
        message: 'm',
        errorClass: 'e',
      }),
    ).rejects.toBe(failure);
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
