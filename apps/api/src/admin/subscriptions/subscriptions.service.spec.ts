import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { SubscriptionsService } from './subscriptions.service';
import { MongoSubscriptionPlansAdapter } from './subscription-plans.mongo.adapter';

/*
 * #3960 (1 Nov ready check, item 2): a subscription plan is a money setting
 * (its price, cycle and trial), so each save and its Platform activity event
 * share one transaction, as a tier delete's do (#4367): a lost event aborts
 * the save, and a save that fails records nothing.
 */

const planId = new Types.ObjectId('65f0c0ffee1234567890abcd');
const actor = { id: '65f0c0ffee1234567890abce', label: 'ops' };

/** A lean query as Mongoose chains it, answering `result`. */
function query(result: unknown) {
  const chain = {
    session: jest.fn(),
    lean: jest.fn(),
    exec: jest.fn().mockResolvedValue(result),
  };
  chain.session.mockReturnValue(chain);
  chain.lean.mockReturnValue(chain);
  return chain;
}

/** A session whose `withTransaction` answers with the body's value. */
function transactionSession() {
  return {
    withTransaction: jest.fn(async (work: () => Promise<unknown>) => work()),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
}

describe('SubscriptionsService plan saves, with their event (#3960)', () => {
  let session: ReturnType<typeof transactionSession>;
  let appendRequired: jest.Mock;
  let append: jest.Mock;
  let recordedSessions: unknown[];

  beforeEach(() => {
    session = transactionSession();
    recordedSessions = [];
    appendRequired = jest.fn(async (_entry: unknown, tx: unknown) => {
      if (tx && typeof tx === 'object' && 'kind' in tx) {
        recordedSessions.push(mongoSessionOf(tx as never));
      }
    });
    append = jest.fn().mockResolvedValue(undefined);
  });

  function serviceOver(planModel: Record<string, unknown>) {
    const model = {
      db: { startSession: jest.fn().mockResolvedValue(session) },
      ...planModel,
    };
    return new SubscriptionsService(
      new MongoUserReadAdapter({} as never),
      new MongoSubscriptionPlansAdapter(model as never),
      {} as never,
      { append, appendRequiredInTx: appendRequired } as never,
      new MongoTransactionAdapter(model.db as never),
    );
  }

  const stored = {
    _id: planId,
    name: 'Plus',
    price: 790,
    billing_cycle: 'yearly',
  };

  describe('createPlan', () => {
    const created = { _id: planId, toObject: () => ({ ...stored }) };
    const body = { name: 'Plus', price: 790, billing_cycle: 'yearly' };

    it('creates the plan and records subscription_plan.created in one transaction', async () => {
      const create = jest.fn().mockResolvedValue([created]);
      const service = serviceOver({ create });

      await expect(service.createPlan(body as never, actor)).resolves.toEqual(
        stored,
      );

      expect(create).toHaveBeenCalledWith([body], { session });
      expect(appendRequired).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledWith(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: 'ops',
          action: 'subscription_plan.created',
          entity_type: 'subscription_plan',
          entity_id: planId.toHexString(),
          summary:
            'name (none) → Plus; price (none) → 790; billing_cycle (none) → yearly',
          metadata: {
            changes: [
              { field: 'name', from: null, to: 'Plus' },
              { field: 'price', from: null, to: 790 },
              { field: 'billing_cycle', from: null, to: 'yearly' },
            ],
          },
        },
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedSessions).toEqual([session]);
      expect(append).not.toHaveBeenCalled();
      expect(session.withTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('fails the save when its event cannot be written, and still ends the session', async () => {
      const lost = new Error('activity insert failed');
      appendRequired.mockRejectedValue(lost);
      const create = jest.fn().mockResolvedValue([created]);
      const service = serviceOver({ create });

      await expect(service.createPlan(body as never, actor)).rejects.toBe(lost);

      // The create ran in the session the failed event aborts.
      expect(create).toHaveBeenCalledWith(expect.any(Array), { session });
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });
  });

  describe('updatePlan', () => {
    function planModelWith(before: unknown, after: unknown) {
      const read = query(before);
      const write = query(after);
      return {
        read,
        model: {
          findById: jest.fn().mockReturnValue(read),
          findByIdAndUpdate: jest.fn().mockReturnValue(write),
        },
      };
    }

    it('reads, saves and records subscription_plan.updated in one transaction', async () => {
      const plans = planModelWith(stored, { ...stored, price: 890 });
      const service = serviceOver(plans.model);

      await expect(
        service.updatePlan(planId.toHexString(), { price: 890 }, actor),
      ).resolves.toEqual({ ...stored, price: 890 });

      expect(plans.model.findById).toHaveBeenCalledWith(planId);
      expect(plans.read.session).toHaveBeenCalledWith(session);
      expect(plans.model.findByIdAndUpdate).toHaveBeenCalledWith(
        planId,
        { $set: { price: 890 } },
        { returnDocument: 'after', session },
      );
      expect(appendRequired).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledWith(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: 'ops',
          action: 'subscription_plan.updated',
          entity_type: 'subscription_plan',
          entity_id: planId.toHexString(),
          summary: 'price 790 → 890',
          metadata: { changes: [{ field: 'price', from: 790, to: 890 }] },
        },
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedSessions).toEqual([session]);
      expect(append).not.toHaveBeenCalled();
      expect(session.withTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('records nothing for a save that changes nothing', async () => {
      const plans = planModelWith(stored, stored);
      const service = serviceOver(plans.model);

      await expect(
        service.updatePlan(planId.toHexString(), { price: 790 }, actor),
      ).resolves.toEqual(stored);

      expect(plans.model.findByIdAndUpdate).toHaveBeenCalledTimes(1);
      expect(appendRequired).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
    });

    it('fails the save when its event cannot be written, and still ends the session', async () => {
      const lost = new Error('activity insert failed');
      appendRequired.mockRejectedValue(lost);
      const plans = planModelWith(stored, { ...stored, price: 890 });
      const service = serviceOver(plans.model);

      await expect(
        service.updatePlan(planId.toHexString(), { price: 890 }, actor),
      ).rejects.toBe(lost);

      expect(plans.model.findByIdAndUpdate).toHaveBeenCalledWith(
        planId,
        { $set: { price: 890 } },
        { returnDocument: 'after', session },
      );
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('answers 404 with no write and no event when the plan does not exist', async () => {
      const plans = planModelWith(null, null);
      const service = serviceOver(plans.model);

      await expect(
        service.updatePlan(planId.toHexString(), { price: 890 }, actor),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(plans.model.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('answers 404 and records nothing when the plan is gone by the time it saves', async () => {
      const plans = planModelWith(stored, null);
      const service = serviceOver(plans.model);

      await expect(
        service.updatePlan(planId.toHexString(), { price: 890 }, actor),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(appendRequired).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
    });
  });

  describe('deletePlan', () => {
    function planModelWith(before: unknown, deletedCount: number) {
      const read = query(before);
      return {
        read,
        model: {
          findById: jest.fn().mockReturnValue(read),
          deleteOne: jest.fn().mockReturnValue({
            exec: jest
              .fn()
              .mockResolvedValue({ acknowledged: true, deletedCount }),
          }),
          findByIdAndDelete: jest.fn(),
        },
      };
    }

    it('reads, deletes and records subscription_plan.deleted in one transaction', async () => {
      const plans = planModelWith(stored, 1);
      const service = serviceOver(plans.model);

      await expect(
        service.deletePlan(planId.toHexString(), actor),
      ).resolves.toEqual({ deleted: true });

      expect(plans.read.session).toHaveBeenCalledWith(session);
      expect(plans.model.deleteOne).toHaveBeenCalledWith(
        { _id: planId },
        { session },
      );
      expect(plans.model.findByIdAndDelete).not.toHaveBeenCalled();
      expect(appendRequired).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledWith(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: 'ops',
          action: 'subscription_plan.deleted',
          entity_type: 'subscription_plan',
          entity_id: planId.toHexString(),
          summary:
            'name Plus → (none); price 790 → (none); billing_cycle yearly → (none)',
          metadata: {
            changes: [
              { field: 'name', from: 'Plus', to: null },
              { field: 'price', from: 790, to: null },
              { field: 'billing_cycle', from: 'yearly', to: null },
            ],
          },
        },
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedSessions).toEqual([session]);
      expect(append).not.toHaveBeenCalled();
      expect(session.withTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('fails the delete when its event cannot be written, and still ends the session', async () => {
      const lost = new Error('activity insert failed');
      appendRequired.mockRejectedValue(lost);
      const plans = planModelWith(stored, 1);
      const service = serviceOver(plans.model);

      await expect(
        service.deletePlan(planId.toHexString(), actor),
      ).rejects.toBe(lost);

      expect(plans.model.deleteOne).toHaveBeenCalledWith(
        { _id: planId },
        { session },
      );
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('answers 404 with no delete and no event when the plan does not exist', async () => {
      const plans = planModelWith(null, 0);
      const service = serviceOver(plans.model);

      await expect(
        service.deletePlan(planId.toHexString(), actor),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(plans.model.deleteOne).not.toHaveBeenCalled();
      expect(plans.model.findByIdAndDelete).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('answers 404 and records nothing when the plan is gone by the time it deletes', async () => {
      const plans = planModelWith(stored, 0);
      const service = serviceOver(plans.model);

      await expect(
        service.deletePlan(planId.toHexString(), actor),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(appendRequired).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
    });
  });
});
