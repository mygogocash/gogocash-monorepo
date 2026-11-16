import { Types } from 'mongoose';

import {
  CAMPAIGN_OUTBOX_PORT_PROVIDER,
  MongoCampaignOutboxAdapter,
} from './campaign-outbox.mongo.adapter';
import { CampaignOutboxPort } from './campaign-outbox.port';

/**
 * #6400 Parts 15 and 16: what the campaign outbox adapter sends, call for call,
 * checked in CI with no database. The real-MongoDB contract is
 * `campaign-outbox.port.contract.mongo.spec.ts`.
 */
const ID = new Types.ObjectId();
const NOW = new Date('2026-11-16T12:00:00.000Z');
const EXPIRES = new Date('2026-11-16T12:02:00.000Z');

const adapterOver = (model: unknown) =>
  new MongoCampaignOutboxAdapter(model as never);

describe('MongoCampaignOutboxAdapter queries', () => {
  it('claimNext: one findOneAndUpdate, the two-way $or on the caller now, the lease fields and the attempt count, returnDocument after, sort available_at 1', async () => {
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

  it('complete: updateOne on the id and the token, completed with completed_at and dispatched, token and expiry unset', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };

    await expect(
      adapterOver(model).complete(ID, 'tok', { at: NOW, dispatched: 25 }),
    ).resolves.toBe('applied');

    expect(model.updateOne).toHaveBeenCalledTimes(1);
    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      {
        $set: { status: 'completed', completed_at: NOW, dispatched: 25 },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  });

  it('parkUntil: updateOne on the id and the token, retryable with the new available_at, attempts lowered by 1, token and expiry unset', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };

    await expect(
      adapterOver(model).parkUntil(ID, 'tok', EXPIRES),
    ).resolves.toBe('applied');

    expect(model.updateOne).toHaveBeenCalledTimes(1);
    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: ID, lease_token: 'tok' },
      {
        $set: { status: 'retryable', available_at: EXPIRES },
        $inc: { attempts: -1 },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  });

  it.each(['completed', 'quarantined'] as const)(
    'settle %s: updateOne on the id and the token, the status and completed_at with the class, token and expiry unset',
    async (status) => {
      const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };

      await expect(
        adapterOver(model).settle(ID, 'tok', status, {
          at: NOW,
          errorClass: 'drained',
        }),
      ).resolves.toBe('applied');

      expect(model.updateOne).toHaveBeenCalledTimes(1);
      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: ID, lease_token: 'tok' },
        {
          $set: { status, completed_at: NOW, error_class: 'drained' },
          $unset: { lease_token: 1, lease_expires_at: 1 },
        },
      );
    },
  );

  it.each([undefined, ''])(
    'settle with class %p: error_class is not in the $set',
    async (errorClass) => {
      const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
      await adapterOver(model).settle(ID, 'tok', 'completed', {
        at: NOW,
        errorClass,
      });
      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: ID, lease_token: 'tok' },
        {
          $set: { status: 'completed', completed_at: NOW },
          $unset: { lease_token: 1, lease_expires_at: 1 },
        },
      );
    },
  );

  it('answers lost when no row matched, and for an answer with no count', async () => {
    for (const answer of [{ matchedCount: 0 }, {}, undefined]) {
      const model = { updateOne: jest.fn(async () => answer) };
      const adapter = adapterOver(model);
      await expect(
        adapter.complete(ID, 'tok', { at: NOW, dispatched: 1 }),
      ).resolves.toBe('lost');
      await expect(adapter.parkUntil(ID, 'tok', NOW)).resolves.toBe('lost');
      await expect(
        adapter.settle(ID, 'tok', 'quarantined', { at: NOW }),
      ).resolves.toBe('lost');
    }
  });

  it('pruneCompleted: deleteMany on completed rows at or before the cutoff, and the count', async () => {
    const model = { deleteMany: jest.fn(async () => ({ deletedCount: 3 })) };
    await expect(adapterOver(model).pruneCompleted(NOW)).resolves.toBe(3);
    expect(model.deleteMany).toHaveBeenCalledTimes(1);
    expect(model.deleteMany).toHaveBeenCalledWith({
      status: 'completed',
      completed_at: { $lte: NOW },
    });
    model.deleteMany.mockResolvedValue({} as never);
    await expect(adapterOver(model).pruneCompleted(NOW)).resolves.toBe(0);
  });

  it('ensureIndexes: one createIndexes with no argument, and its failure is let out', async () => {
    const model = { createIndexes: jest.fn(async () => []) };
    await expect(adapterOver(model).ensureIndexes()).resolves.toBeUndefined();
    expect(model.createIndexes).toHaveBeenCalledTimes(1);
    expect(model.createIndexes).toHaveBeenCalledWith();

    const failure = new Error('index build failed');
    model.createIndexes.mockRejectedValueOnce(failure as never);
    await expect(adapterOver(model).ensureIndexes()).rejects.toBe(failure);
  });

  const BATCH = {
    campaignId: ID,
    sendToken: 'send-1',
    batchNumber: 2,
    cursorAfter: 'abc123',
    idempotencyKey: `${String(ID)}:send-1:abc123`,
    availableAt: NOW,
  };

  it('enqueueBatch: one create of the row with the fields given, retryable, attempts 0 and the cursor, and answers queued', async () => {
    const model = { create: jest.fn(async () => ({})) };
    await expect(adapterOver(model).enqueueBatch(BATCH)).resolves.toBe(
      'queued',
    );
    expect(model.create).toHaveBeenCalledTimes(1);
    expect((model.create.mock.calls as unknown[][])[0]).toStrictEqual([
      {
        campaign_id: ID,
        send_token: 'send-1',
        batch_number: 2,
        cursor_after: 'abc123',
        idempotency_key: `${String(ID)}:send-1:abc123`,
        status: 'retryable',
        attempts: 0,
        available_at: NOW,
      },
    ]);
  });

  it.each([undefined, ''])(
    'enqueueBatch with the cursor %p: cursor_after is not a key of the row',
    async (cursorAfter) => {
      const model = { create: jest.fn(async () => ({})) };
      await adapterOver(model).enqueueBatch({ ...BATCH, cursorAfter });
      const [sent] = (model.create.mock.calls as unknown[][])[0] as [
        Record<string, unknown>,
      ];
      expect(Object.keys(sent)).not.toContain('cursor_after');
      expect(Object.keys(sent).sort()).toEqual(
        [
          'attempts',
          'available_at',
          'batch_number',
          'campaign_id',
          'idempotency_key',
          'send_token',
          'status',
        ].sort(),
      );
    },
  );

  it('enqueueBatch: a duplicate-key error (code 11000) is answered duplicate', async () => {
    const model = {
      create: jest.fn(async () => {
        throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      }),
    };
    await expect(adapterOver(model).enqueueBatch(BATCH)).resolves.toBe(
      'duplicate',
    );
    expect(model.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a validation error with no code', new Error('invalid')],
    [
      'another write error code',
      Object.assign(new Error('write conflict'), { code: 112 }),
    ],
    [
      'a code 11001 (not the duplicate-key code)',
      Object.assign(new Error('other'), { code: 11001 }),
    ],
    [
      'a string code "11000"',
      Object.assign(new Error('string code'), { code: '11000' }),
    ],
    [
      'a network error',
      Object.assign(new Error('closed'), { code: 'ECONNRESET' }),
    ],
  ])('enqueueBatch: %s is thrown, not answered', async (_label, failure) => {
    const model = {
      create: jest.fn(async () => {
        throw failure;
      }),
    };
    await expect(adapterOver(model).enqueueBatch(BATCH)).rejects.toBe(failure);
  });

  it('enqueueBatch: a thrown value that is not an object is thrown as it is', async () => {
    const model = {
      create: jest.fn(async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw undefined;
      }),
    };
    await expect(adapterOver(model).enqueueBatch(BATCH)).rejects.toBe(
      undefined,
    );
  });

  it('completeForCampaign: updateMany on the campaign and the retryable and leased statuses, completed with the given time and the class, token and expiry unset, answering the modified count', async () => {
    const model = {
      updateMany: jest.fn(async () => ({ matchedCount: 3, modifiedCount: 3 })),
    };
    await expect(adapterOver(model).completeForCampaign(ID, NOW)).resolves.toBe(
      3,
    );
    expect(model.updateMany).toHaveBeenCalledTimes(1);
    expect((model.updateMany.mock.calls as unknown[][])[0]).toStrictEqual([
      { campaign_id: ID, status: { $in: ['retryable', 'leased'] } },
      {
        $set: {
          status: 'completed',
          completed_at: NOW,
          error_class: 'campaign_cancelled',
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    ]);
  });

  it('completeForCampaign: answers 0 for an answer with no count', async () => {
    for (const answer of [{ modifiedCount: 0 }, {}, undefined]) {
      const model = { updateMany: jest.fn(async () => answer) };
      await expect(
        adapterOver(model).completeForCampaign(ID, NOW),
      ).resolves.toBe(0);
    }
  });

  it('completeForCampaign: a store failure is let out', async () => {
    const failure = new Error('store down');
    const model = {
      updateMany: jest.fn(async () => {
        throw failure;
      }),
    };
    await expect(adapterOver(model).completeForCampaign(ID, NOW)).rejects.toBe(
      failure,
    );
  });

  it('never reads the clock itself: every date it writes is the one it was given', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
    try {
      const model = {
        updateOne: jest.fn(async () => ({ matchedCount: 1 })),
        updateMany: jest.fn(async () => ({ modifiedCount: 0 })),
        create: jest.fn(async () => ({})),
        deleteMany: jest.fn(async () => ({ deletedCount: 0 })),
        findOneAndUpdate: jest.fn(async () => null),
      };
      const adapter = adapterOver(model);
      await adapter.claimNext({
        leaseToken: 't',
        now: NOW,
        leaseExpiresAt: EXPIRES,
      });
      await adapter.complete(ID, 't', { at: NOW, dispatched: 0 });
      await adapter.parkUntil(ID, 't', EXPIRES);
      await adapter.settle(ID, 't', 'completed', { at: NOW });
      await adapter.pruneCompleted(NOW);
      await adapter.enqueueBatch(BATCH);
      await adapter.completeForCampaign(ID, NOW);
      const sent = JSON.stringify([
        model.findOneAndUpdate.mock.calls,
        model.updateOne.mock.calls,
        model.updateMany.mock.calls,
        model.create.mock.calls,
        model.deleteMany.mock.calls,
      ]);
      expect(sent).not.toContain('2030');
    } finally {
      jest.useRealTimers();
    }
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
      updateMany: jest.fn(async () => {
        throw failure;
      }),
      create: jest.fn(async () => {
        throw failure;
      }),
      createIndexes: jest.fn(async () => {
        throw failure;
      }),
    };
    const adapter = adapterOver(model);
    await expect(
      adapter.claimNext({ leaseToken: 't', now: NOW, leaseExpiresAt: EXPIRES }),
    ).rejects.toBe(failure);
    await expect(
      adapter.complete(ID, 't', { at: NOW, dispatched: 1 }),
    ).rejects.toBe(failure);
    await expect(adapter.parkUntil(ID, 't', NOW)).rejects.toBe(failure);
    await expect(
      adapter.settle(ID, 't', 'completed', { at: NOW }),
    ).rejects.toBe(failure);
    await expect(adapter.pruneCompleted(NOW)).rejects.toBe(failure);
    await expect(adapter.ensureIndexes()).rejects.toBe(failure);
    await expect(adapter.enqueueBatch(BATCH)).rejects.toBe(failure);
    await expect(adapter.completeForCampaign(ID, NOW)).rejects.toBe(failure);
  });

  it('is provided under the port', () => {
    expect(CAMPAIGN_OUTBOX_PORT_PROVIDER).toEqual({
      provide: CampaignOutboxPort,
      useClass: MongoCampaignOutboxAdapter,
    });
  });
});
