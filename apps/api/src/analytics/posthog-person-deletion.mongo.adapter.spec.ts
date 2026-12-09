import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  MongoPosthogPersonDeletionAdapter,
  POSTHOG_PERSON_DELETION_PORT_PROVIDER,
  summaryPipeline,
} from './posthog-person-deletion.mongo.adapter';
import { PosthogPersonDeletionPort } from './posthog-person-deletion.port';
import { PostgresPosthogPersonDeletionAdapter } from './posthog-person-deletion.postgres.adapter';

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

  it('isErased: a lean findOne on the distinct id alone, any status, covered by the unique index', async () => {
    const lean = jest.fn(async () => ({ distinct_id: 'm-4' }));
    const model = { findOne: jest.fn(() => ({ lean })) };

    await expect(adapterOver(model).isErased('m-4')).resolves.toBe(true);
    expect(model.findOne).toHaveBeenCalledWith(
      { distinct_id: 'm-4' },
      { distinct_id: 1, _id: 0 },
    );
    lean.mockResolvedValueOnce(null as never);
    await expect(adapterOver(model).isErased('m-4')).resolves.toBe(false);
  });

  describe('listErasedDistinctIds', () => {
    const queryOver = (rows: unknown[]) => {
      const lean = jest.fn(async () => rows);
      const limit = jest.fn(() => ({ lean }));
      const sort = jest.fn(() => ({ limit }));
      const model = { find: jest.fn(() => ({ sort, limit })) };
      return { model, sort, limit, lean };
    };

    it('finds every row, projects distinct_id only, sorts by distinct_id (the unique index) and asks for one more than the limit', async () => {
      const { model, sort, limit } = queryOver([]);
      await adapterOver(model).listErasedDistinctIds(50);
      expect(model.find).toHaveBeenCalledWith({}, { distinct_id: 1, _id: 0 });
      expect(sort).toHaveBeenCalledWith({ distinct_id: 1 });
      expect(limit).toHaveBeenCalledWith(51);
    });

    it('answers the ids cut to the limit, and truncated only when the extra row came back', async () => {
      const rows = [
        { distinct_id: 'a' },
        { distinct_id: 'b' },
        { distinct_id: 'c' },
      ];
      await expect(
        adapterOver(queryOver(rows).model).listErasedDistinctIds(2),
      ).resolves.toEqual({ ids: ['a', 'b'], truncated: true });
      await expect(
        adapterOver(queryOver(rows).model).listErasedDistinctIds(3),
      ).resolves.toEqual({ ids: ['a', 'b', 'c'], truncated: false });
    });
  });

  it('countQueued: countDocuments on pending and leased', async () => {
    const model = { countDocuments: jest.fn(async () => 4) };
    await expect(adapterOver(model).countQueued()).resolves.toBe(4);
    expect(model.countDocuments).toHaveBeenCalledWith({
      status: { $in: ['pending', 'leased'] },
    });
  });

  describe('summarize', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const group = {
      _id: null,
      waiting: 5,
      oldest: new Date('2026-11-01T00:00:00.000Z'),
      olderThan14: 2,
      withErrors: 1,
      asked: 3,
      noDate: 1,
      proven: 7,
      noPerson: 2,
      absent: 1,
      unchecked: 4,
      failed: 6,
      other: 1,
    };

    it('sends one aggregation, with a time limit, and answers the counts as the port shape', async () => {
      const model = { aggregate: jest.fn(async () => [group]) };

      const answer = await adapterOver(model).summarize(NOW);

      expect(model.aggregate).toHaveBeenCalledTimes(1);
      expect(model.aggregate).toHaveBeenCalledWith(summaryPipeline(NOW), {
        maxTimeMS: 20_000,
      });
      expect(answer).toEqual({
        waiting: {
          count: 5,
          oldestRequestedAt: new Date('2026-11-01T00:00:00.000Z'),
          olderThan14Days: 2,
          withErrors: 1,
          asked: 3,
          notAsked: 2,
          withoutRequestedAt: 1,
        },
        closed: {
          proven: 7,
          noPersonFound: 2,
          personAbsentEventsUnverified: 1,
          unchecked: 4,
        },
        failed: 6,
        other: 1,
      });
    });

    it('answers zeros and a null date when the aggregation answers nothing', async () => {
      const model = { aggregate: jest.fn(async () => []) };
      await expect(adapterOver(model).summarize(NOW)).resolves.toEqual({
        waiting: {
          count: 0,
          oldestRequestedAt: null,
          olderThan14Days: 0,
          withErrors: 0,
          asked: 0,
          notAsked: 0,
          withoutRequestedAt: 0,
        },
        closed: {
          proven: 0,
          noPersonFound: 0,
          personAbsentEventsUnverified: 0,
          unchecked: 0,
        },
        failed: 0,
        other: 0,
      });
    });

    it('answers a null oldest date when the group has none', async () => {
      const model = {
        aggregate: jest.fn(async () => [{ ...group, oldest: null }]),
      };
      expect(
        (await adapterOver(model).summarize(NOW)).waiting.oldestRequestedAt,
      ).toBeNull();
    });

    it('projects first, reads only the six fields it counts on, and never names an identifying field', () => {
      const pipeline = summaryPipeline(NOW);
      expect(pipeline).toHaveLength(2);
      expect(Object.keys(pipeline[0])).toEqual(['$project']);
      expect(Object.keys(pipeline[1])).toEqual(['$group']);
      const read = new Set(
        [...JSON.stringify(pipeline[0]).matchAll(/"\$([a-z_]+)"/g)]
          .map((m) => m[1])
          .filter(
            (name) =>
              (/^[a-z]+(_[a-z]+)*$/.test(name) && name.includes('_')) ||
              ['status', 'verification'].includes(name),
          ),
      );
      expect([...read].sort()).toEqual([
        'error_count',
        'requested_at',
        'status',
        'vendor_job_id',
        'vendor_requests_sent',
        'verification',
      ]);
      const text = JSON.stringify(pipeline);
      for (const identifying of [
        'distinct_id',
        'user_id_hash',
        'last_error',
        'lease_token',
        'vendor_person_uuids',
        'vendor_receipt',
      ]) {
        expect(text).not.toContain(identifying);
      }
    });

    it('cuts at 14 days before the given now, with a strict comparison, and reads no clock', () => {
      const cutoff = new Date(NOW.getTime() - 14 * DAY);
      const text = JSON.stringify(summaryPipeline(NOW));
      expect(text).toContain(JSON.stringify(cutoff));
      expect(JSON.stringify(summaryPipeline(NOW))).toContain('"$lt"');
      expect(JSON.stringify(summaryPipeline(NOW))).not.toContain('"$lte"');
      expect(JSON.stringify(summaryPipeline(NOW))).not.toContain('$$NOW');
      expect(JSON.stringify(summaryPipeline(NOW))).not.toContain(
        '$$CLUSTER_TIME',
      );
    });

    it('lets a store failure out', async () => {
      const failure = new Error('store down');
      const model = {
        aggregate: jest.fn(async () => {
          throw failure;
        }),
      };
      await expect(adapterOver(model).summarize(NOW)).rejects.toBe(failure);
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

  const receipt = {
    persons_found: 1,
    persons_queued_for_deletion: 1,
    events_queued_for_deletion: true,
  };

  it('recordAttempt: an update pipeline on the id and the token that sets the uuids, keeps a stored time and adds 1 to the sent counter', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
    await expect(
      adapterOver(model).recordAttempt(ID, 'tok', {
        personUuids: ['u-1', 'u-2'],
        personRequestedAt: NOW,
      }),
    ).resolves.toBe('applied');
    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      [
        {
          $set: {
            vendor_person_uuids: { $literal: ['u-1', 'u-2'] },
            vendor_person_requested_at: {
              $ifNull: ['$vendor_person_requested_at', { $literal: NOW }],
            },
            vendor_requests_sent: {
              $add: [{ $ifNull: ['$vendor_requests_sent', 0] }, 1],
            },
          },
        },
      ],
      { updatePipeline: true },
    );
  });

  it('recordAttempt: an empty list does not set the uuid list, and no time sets no time; the counter still goes up', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
    await adapterOver(model).recordAttempt(ID, 'tok', { personUuids: [] });
    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      [
        {
          $set: {
            vendor_requests_sent: {
              $add: [{ $ifNull: ['$vendor_requests_sent', 0] }, 1],
            },
          },
        },
      ],
      { updatePipeline: true },
    );
    model.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    await expect(
      adapterOver(model).recordAttempt(ID, 'tok', { personUuids: [] }),
    ).resolves.toBe('lost');
  });

  it('recordPersons: the same pipeline without the counter', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
    await expect(
      adapterOver(model).recordPersons(ID, 'tok', {
        personUuids: ['u-9'],
        personRequestedAt: NOW,
      }),
    ).resolves.toBe('applied');
    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      [
        {
          $set: {
            vendor_person_uuids: { $literal: ['u-9'] },
            vendor_person_requested_at: {
              $ifNull: ['$vendor_person_requested_at', { $literal: NOW }],
            },
          },
        },
      ],
      { updatePipeline: true },
    );
  });

  it('recordPersons: with nothing to write it writes nothing and only checks the token', async () => {
    const model = {
      updateOne: jest.fn(),
      countDocuments: jest.fn(async () => 1),
    };
    await expect(
      adapterOver(model).recordPersons(ID, 'tok', { personUuids: [] }),
    ).resolves.toBe('applied');
    expect(model.updateOne).not.toHaveBeenCalled();
    expect(model.countDocuments).toHaveBeenCalledWith({
      _id: ID,
      lease_token: 'tok',
    });
    model.countDocuments.mockResolvedValueOnce(0);
    await expect(
      adapterOver(model).recordPersons(ID, 'tok', { personUuids: [] }),
    ).resolves.toBe('lost');
  });

  it('recordRequest: updateOne on the id and the token, sets the job marker and the receipt, adds 1 to the answers counter, and touches no uuid or time; lost when nothing matched', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
    await expect(
      adapterOver(model).recordRequest(ID, 'tok', {
        vendorJobId: 'requested:x',
        receipt,
      }),
    ).resolves.toBe('applied');
    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      {
        $set: { vendor_job_id: 'requested:x', vendor_receipt: receipt },
        $inc: { vendor_answers_read: 1 },
      },
    );
    model.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    await expect(
      adapterOver(model).recordRequest(ID, 'tok', {
        vendorJobId: 'y',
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

  it('markDone: provider_completed sets verified_at; the lease, last error and uuids are unset', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };

    await expect(
      adapterOver(model).markDone(ID, 'tok', {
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

  it.each(['no_person_found', 'person_absent_events_unverified'] as const)(
    'markDone: %s sets completed_at and the verification but no verified_at',
    async (verification) => {
      const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
      await adapterOver(model).markDone(ID, 'tok', { at: NOW, verification });
      const [, update] = model.updateOne.mock.calls[0] as unknown as [
        unknown,
        { $set: Record<string, unknown> },
      ];
      expect(update.$set).toEqual({
        status: 'suppressed',
        completed_at: NOW,
        verification,
        error_count: 0,
      });
      expect(update.$set).not.toHaveProperty('verified_at');
    },
  );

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
        receipt: {
          persons_found: 0,
          persons_queued_for_deletion: 0,
          events_queued_for_deletion: false,
        },
      }),
    ).resolves.toBe('lost');
    await expect(
      adapter.recordAttempt(ID, 't', { personUuids: [] }),
    ).resolves.toBe('lost');
    await expect(
      adapter.markDone(ID, 't', {
        at: NOW,
        verification: 'no_person_found',
      }),
    ).resolves.toBe('lost');
  });

  it('rearmUnchecked: one updateMany per kind, failed first, each with the same set and unset, and answers the modified counts', async () => {
    const updateMany = jest
      .fn()
      .mockResolvedValueOnce({ matchedCount: 2, modifiedCount: 2 })
      .mockResolvedValueOnce({ matchedCount: 3, modifiedCount: 3 });
    const answer = await adapterOver({ updateMany }).rearmUnchecked(NOW);

    expect(answer).toEqual({ failed: 2, closedUnchecked: 3 });
    const update = {
      $set: { status: 'pending', available_at: NOW, error_count: 0 },
      $unset: {
        lease_token: 1,
        lease_expires_at: 1,
        completed_at: 1,
        last_error: 1,
      },
    };
    expect(updateMany).toHaveBeenNthCalledWith(
      1,
      { status: 'failed', verification: { $exists: false } },
      update,
    );
    expect(updateMany).toHaveBeenNthCalledWith(
      2,
      {
        status: { $in: ['suppressed', 'completed'] },
        verification: { $exists: false },
      },
      update,
    );
  });

  it('countRearmable: the same two filters, counted and not written', async () => {
    const countDocuments = jest
      .fn()
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(5);
    const answer = await adapterOver({ countDocuments }).countRearmable();
    expect(answer).toEqual({ failed: 1, closedUnchecked: 5 });
    expect(countDocuments).toHaveBeenCalledWith({
      status: 'failed',
      verification: { $exists: false },
    });
    expect(countDocuments).toHaveBeenCalledWith({
      status: { $in: ['suppressed', 'completed'] },
      verification: { $exists: false },
    });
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
      updateMany: boom,
      aggregate: boom,
      findOne: () => ({ lean: boom }),
      find: () => ({ sort: () => ({ limit: () => ({ lean: boom }) }) }),
    };
    const adapter = adapterOver(model);
    await expect(adapter.enqueue({ distinctId: 'm', now: NOW })).rejects.toBe(
      failure,
    );
    await expect(adapter.suppress('m', NOW)).rejects.toBe(failure);
    await expect(adapter.isSuppressed('m')).rejects.toBe(failure);
    await expect(adapter.isErased('m')).rejects.toBe(failure);
    await expect(adapter.listErasedDistinctIds(5)).rejects.toBe(failure);
    await expect(adapter.countQueued()).rejects.toBe(failure);
    await expect(adapter.summarize(NOW)).rejects.toBe(failure);
    await expect(adapter.rearmUnchecked(NOW)).rejects.toBe(failure);
    await expect(adapter.countRearmable()).rejects.toBe(failure);
    await expect(
      adapter.claimNext({ leaseToken: 't', now: NOW, leaseExpiresAt: EXPIRES }),
    ).rejects.toBe(failure);
    await expect(
      adapter.recordRequest(ID, 't', {
        vendorJobId: 'v',
        receipt: {
          persons_found: 0,
          persons_queued_for_deletion: 0,
          events_queued_for_deletion: false,
        },
      }),
    ).rejects.toBe(failure);
    await expect(
      adapter.recordAttempt(ID, 't', { personUuids: ['u'] }),
    ).rejects.toBe(failure);
    await expect(
      adapter.recordPersons(ID, 't', { personUuids: ['u'] }),
    ).rejects.toBe(failure);
    await expect(adapter.markPending(ID, 't', NOW)).rejects.toBe(failure);
    await expect(
      adapter.markRetry(ID, 't', { availableAt: NOW, message: 'm' }),
    ).rejects.toBe(failure);
    await expect(
      adapter.markDone(ID, 't', {
        at: NOW,
        verification: 'no_person_found',
      }),
    ).rejects.toBe(failure);
  });

  it('selects MongoPosthogPersonDeletionAdapter under mongo and PostgresPosthogPersonDeletionAdapter under postgres, failing closed without pool', async () => {
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;
    const build = (pool: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: pool },
          { provide: getModelToken('PosthogPersonDeletion'), useValue: {} },
          POSTHOG_PERSON_DELETION_PORT_PROVIDER,
        ],
      }).compile();
    try {
      delete process.env.DATA_STORE;
      const mongoRef = await build(null);
      expect(mongoRef.get(PosthogPersonDeletionPort)).toBeInstanceOf(
        MongoPosthogPersonDeletionAdapter,
      );
      await mongoRef.close();

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
      const pgRef = await build(fakePool);
      expect(pgRef.get(PosthogPersonDeletionPort)).toBeInstanceOf(
        PostgresPosthogPersonDeletionAdapter,
      );
      await pgRef.close();

      await expect(build(null)).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    }
  });
});
