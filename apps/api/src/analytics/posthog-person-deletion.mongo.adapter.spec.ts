import { Types } from 'mongoose';

import {
  MongoPosthogPersonDeletionAdapter,
  POSTHOG_PERSON_DELETION_PORT_PROVIDER,
} from './posthog-person-deletion.mongo.adapter';
import { PosthogPersonDeletionPort } from './posthog-person-deletion.port';

/**
 * #6400 Part 11: what the person-deletion adapter sends, call for call,
 * checked in CI with no database. The real-MongoDB contract is
 * `posthog-person-deletion.port.contract.mongo.spec.ts`.
 */
const ID = new Types.ObjectId();
const NOW = new Date('2026-11-16T12:00:00.000Z');
const EXPIRES = new Date('2026-11-16T12:01:00.000Z');

const adapterOver = (model: unknown) =>
  new MongoPosthogPersonDeletionAdapter(model as never);

describe('MongoPosthogPersonDeletionAdapter queries', () => {
  it('enqueue: one upsert on distinct_id that only sets on insert, returnDocument after, answered plain', async () => {
    const plain = { _id: ID, status: 'pending' };
    const toObject = jest.fn(() => plain);
    const model = { findOneAndUpdate: jest.fn(async () => ({ toObject })) };

    const answer = await adapterOver(model).enqueue({
      distinctId: 'm-1',
      userIdHash: 'hash',
      now: NOW,
    });

    expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { distinct_id: 'm-1' },
      {
        $setOnInsert: {
          distinct_id: 'm-1',
          user_id_hash: 'hash',
          status: 'pending',
          attempts: 0,
          available_at: NOW,
          requested_at: NOW,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    expect(toObject).toHaveBeenCalledWith({ minimize: false });
    expect(answer).toBe(plain);
  });

  it('suppress: one upsert that sets the tombstone, the reason only when given, and unsets the lease', async () => {
    const toObject = jest.fn(() => ({ _id: ID }));
    const model = { findOneAndUpdate: jest.fn(async () => ({ toObject })) };

    await adapterOver(model).suppress('m-2', NOW, 'ops');
    await adapterOver(model).suppress('m-2', NOW);

    expect(model.findOneAndUpdate).toHaveBeenNthCalledWith(
      1,
      { distinct_id: 'm-2' },
      {
        $set: { status: 'suppressed', completed_at: NOW, last_error: 'ops' },
        $setOnInsert: {
          distinct_id: 'm-2',
          attempts: 0,
          available_at: NOW,
          requested_at: NOW,
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
      { upsert: true, returnDocument: 'after' },
    );
    expect(model.findOneAndUpdate).toHaveBeenNthCalledWith(
      2,
      { distinct_id: 'm-2' },
      expect.objectContaining({
        $set: { status: 'suppressed', completed_at: NOW },
      }),
      { upsert: true, returnDocument: 'after' },
    );
  });

  it('isSuppressed: a lean findOne on the distinct id and the two terminal statuses', async () => {
    const lean = jest.fn(async () => ({ status: 'suppressed' }));
    const model = { findOne: jest.fn(() => ({ lean })) };

    await expect(adapterOver(model).isSuppressed('m-3')).resolves.toBe(true);
    expect(model.findOne).toHaveBeenCalledWith({
      distinct_id: 'm-3',
      status: { $in: ['completed', 'suppressed'] },
    });
    lean.mockResolvedValueOnce(null as never);
    await expect(adapterOver(model).isSuppressed('m-3')).resolves.toBe(false);
  });

  it('countQueued: countDocuments on pending and leased', async () => {
    const model = { countDocuments: jest.fn(async () => 4) };
    await expect(adapterOver(model).countQueued()).resolves.toBe(4);
    expect(model.countDocuments).toHaveBeenCalledWith({
      status: { $in: ['pending', 'leased'] },
    });
  });

  it('claimNext: one findOneAndUpdate on pending-and-due, leased-and-expired or leased-with-no-expiry, the lease fields and the attempt count, returnDocument after, sort requested_at 1', async () => {
    const plain = { _id: ID };
    const toObject = jest.fn(() => plain);
    const model = { findOneAndUpdate: jest.fn(async () => ({ toObject })) };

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
          { status: 'leased', lease_expires_at: { $lte: NOW } },
          { status: 'leased', lease_expires_at: null },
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
      { returnDocument: 'after', sort: { requested_at: 1 } },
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

  it('recordRequest: updateOne on the id and the token, sets the job marker, the uuids and the receipt; lost when nothing matched', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
    const receipt = {
      persons_found: 1,
      persons_queued_for_deletion: 1,
      events_queued_for_deletion: true,
    };
    await expect(
      adapterOver(model).recordRequest(ID, 'tok', {
        vendorJobId: 'requested:x',
        personUuids: ['u-1', 'u-2'],
        receipt,
      }),
    ).resolves.toBe('applied');
    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      {
        $set: {
          vendor_job_id: 'requested:x',
          vendor_person_uuids: ['u-1', 'u-2'],
          vendor_receipt: receipt,
        },
      },
    );
    // With a time: an update pipeline that keeps a time already stored.
    model.updateOne.mockClear();
    await adapterOver(model).recordRequest(ID, 'tok', {
      vendorJobId: 'requested:x',
      personUuids: ['u-1'],
      personRequestedAt: NOW,
      receipt,
    });
    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      [
        {
          $set: {
            vendor_job_id: { $literal: 'requested:x' },
            vendor_person_uuids: { $literal: ['u-1'] },
            vendor_receipt: { $literal: receipt },
            vendor_person_requested_at: {
              $ifNull: ['$vendor_person_requested_at', { $literal: NOW }],
            },
          },
        },
      ],
      { updatePipeline: true },
    );
    model.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    await expect(
      adapterOver(model).recordRequest(ID, 'tok', {
        vendorJobId: 'y',
        personUuids: [],
        receipt,
      }),
    ).resolves.toBe('lost');
  });

  it('markPending: updateOne on the id and the token, pending with the new available_at and a zero error count, token, expiry and last error unset', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };

    await expect(
      adapterOver(model).markPending(ID, 'tok', EXPIRES),
    ).resolves.toBe('applied');

    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      {
        $set: { status: 'pending', available_at: EXPIRES, error_count: 0 },
        $unset: { lease_token: 1, lease_expires_at: 1, last_error: 1 },
      },
    );
  });

  it('markRetry: updateOne on the id and the token, pending with the new available_at and the message, the error count up by 1, token and expiry unset', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };

    await adapterOver(model).markRetry(ID, 'tok', {
      availableAt: EXPIRES,
      message: 'HTTP 500',
    });

    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      {
        $set: {
          status: 'pending',
          available_at: EXPIRES,
          last_error: 'HTTP 500',
        },
        $inc: { error_count: 1 },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  });

  it('markVerified: updateOne on the id and the token, suppressed with the verification stamps and a zero error count, the lease, last error and uuids unset', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };

    await expect(
      adapterOver(model).markVerified(ID, 'tok', {
        at: NOW,
        verification: 'provider_completed',
      }),
    ).resolves.toBe('applied');

    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      {
        $set: {
          status: 'suppressed',
          completed_at: NOW,
          verified_at: NOW,
          verification: 'provider_completed',
          error_count: 0,
        },
        $unset: {
          lease_token: 1,
          lease_expires_at: 1,
          last_error: 1,
          vendor_person_uuids: 1,
        },
      },
    );
  });

  it('answers lost when no row matched', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 0 })) };
    const adapter = adapterOver(model);
    await expect(adapter.markPending(ID, 't', NOW)).resolves.toBe('lost');
    await expect(
      adapter.markRetry(ID, 't', { availableAt: NOW, message: 'm' }),
    ).resolves.toBe('lost');
    await expect(
      adapter.recordRequest(ID, 't', {
        vendorJobId: 'v',
        personUuids: [],
        receipt: {
          persons_found: 0,
          persons_queued_for_deletion: 0,
          events_queued_for_deletion: false,
        },
      }),
    ).resolves.toBe('lost');
    await expect(
      adapter.markVerified(ID, 't', {
        at: NOW,
        verification: 'no_person_found',
      }),
    ).resolves.toBe('lost');
  });

  it('lets a store failure out of every method', async () => {
    const failure = new Error('store down');
    const boom = jest.fn(async () => {
      throw failure;
    });
    const model = {
      findOneAndUpdate: boom,
      updateOne: boom,
      countDocuments: boom,
      findOne: () => ({ lean: boom }),
    };
    const adapter = adapterOver(model);
    await expect(adapter.enqueue({ distinctId: 'm', now: NOW })).rejects.toBe(
      failure,
    );
    await expect(adapter.suppress('m', NOW)).rejects.toBe(failure);
    await expect(adapter.isSuppressed('m')).rejects.toBe(failure);
    await expect(adapter.countQueued()).rejects.toBe(failure);
    await expect(
      adapter.claimNext({ leaseToken: 't', now: NOW, leaseExpiresAt: EXPIRES }),
    ).rejects.toBe(failure);
    await expect(
      adapter.recordRequest(ID, 't', {
        vendorJobId: 'v',
        personUuids: [],
        receipt: {
          persons_found: 0,
          persons_queued_for_deletion: 0,
          events_queued_for_deletion: false,
        },
      }),
    ).rejects.toBe(failure);
    await expect(adapter.markPending(ID, 't', NOW)).rejects.toBe(failure);
    await expect(
      adapter.markRetry(ID, 't', { availableAt: NOW, message: 'm' }),
    ).rejects.toBe(failure);
    await expect(
      adapter.markVerified(ID, 't', {
        at: NOW,
        verification: 'no_person_found',
      }),
    ).rejects.toBe(failure);
  });

  it('is provided under the port', () => {
    expect(POSTHOG_PERSON_DELETION_PORT_PROVIDER).toEqual({
      provide: PosthogPersonDeletionPort,
      useClass: MongoPosthogPersonDeletionAdapter,
    });
  });
});
