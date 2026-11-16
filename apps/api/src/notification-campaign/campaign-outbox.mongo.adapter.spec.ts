import { Types } from 'mongoose';

import {
  CAMPAIGN_OUTBOX_PORT_PROVIDER,
  MongoCampaignOutboxAdapter,
} from './campaign-outbox.mongo.adapter';
import { CampaignOutboxPort } from './campaign-outbox.port';

/**
 * #6400 Part 15: what the campaign outbox adapter sends, call for call,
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

  it('never reads the clock itself: every date it writes is the one it was given', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
    try {
      const model = {
        updateOne: jest.fn(async () => ({ matchedCount: 1 })),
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
      const sent = JSON.stringify([
        model.findOneAndUpdate.mock.calls,
        model.updateOne.mock.calls,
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
  });

  it('is provided under the port', () => {
    expect(CAMPAIGN_OUTBOX_PORT_PROVIDER).toEqual({
      provide: CampaignOutboxPort,
      useClass: MongoCampaignOutboxAdapter,
    });
  });
});
