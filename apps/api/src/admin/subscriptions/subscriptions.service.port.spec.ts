import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { SubscriptionsService } from './subscriptions.service';
import type { SubscriptionPlansPort } from './subscription-plans.port';

/**
 * #6402 Part 22: the plan saves of `SubscriptionsService` on a stub plans port
 * and the real `MongoTransactionAdapter` over a stand-in session, with no plan
 * model at all. The service reaches the plans only through
 * `SubscriptionPlansPort`, so a service that took the model again could not
 * be built here. Each test pins what the service itself decides: that every
 * save runs in one run of the transaction port, that each plan write and the
 * activity event take that run (the token, and the token's session for the
 * event), their order, the 404s, which saves record an event, and that a
 * retried run starts again from its read.
 */

const PLAN_HEX = '65f0c0ffee1234567890abcd';
const actor = { id: '65f0c0ffee1234567890abce', label: 'ops' };
const stored = {
  _id: new Types.ObjectId(PLAN_HEX),
  name: 'Plus',
  description: 'Every perk',
  price: 790,
  currency: 'THB',
  billing_cycle: 'yearly',
  features: ['A'],
  trial_days: 7,
  is_active: true,
};

type Seen = { method: string; tx: TransactionToken; session: unknown };

/**
 * A stand-in session whose `withTransaction` runs the body `attempts` times
 * (the driver retries on a transient error) and answers the last run's value.
 */
function sessionRunning(attempts = 1) {
  return {
    withTransaction: jest.fn(async (body: () => Promise<unknown>) => {
      for (let attempt = 1; attempt < attempts; attempt += 1) {
        await body().catch(() => undefined);
      }
      return body();
    }),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
}

function build(
  answers: Partial<Record<keyof SubscriptionPlansPort, jest.Mock>> = {},
  session = sessionRunning(),
) {
  const seen: Seen[] = [];
  /** Each port method records the token it got and that token's session. */
  const recorded = (method: string, answer: jest.Mock) =>
    jest.fn((...args: unknown[]) => {
      const tx = args[args.length - 1] as TransactionToken;
      seen.push({ method, tx, session: mongoSessionOf(tx) });
      return answer(...args);
    });
  const port = {
    listCheapestFirst: answers.listCheapestFirst ?? jest.fn(),
    create: recorded(
      'create',
      answers.create ?? jest.fn().mockResolvedValue({ ...stored }),
    ),
    findById: recorded(
      'findById',
      answers.findById ?? jest.fn().mockResolvedValue({ ...stored }),
    ),
    update: recorded(
      'update',
      answers.update ??
        jest.fn().mockResolvedValue({ ...stored, name: 'Renamed' }),
    ),
    deleteById: recorded(
      'deleteById',
      answers.deleteById ?? jest.fn().mockResolvedValue(1),
    ),
  };
  const appendRequired = jest.fn().mockResolvedValue(undefined);
  const startSession = jest.fn().mockResolvedValue(session);
  const service = new SubscriptionsService(
    {} as never,
    port as unknown as SubscriptionPlansPort,
    {} as never,
    { appendRequiredInTx: appendRequired } as never,
    new MongoTransactionAdapter({ startSession } as never),
  );
  return { service, port, seen, appendRequired, startSession, session };
}

describe('SubscriptionsService plan saves on the plans port (#6402 Part 22)', () => {
  it('lists the plans through the port, cheapest first as it answers them', async () => {
    const listCheapestFirst = jest
      .fn()
      .mockResolvedValue([{ ...stored, _id: 'p1' }]);
    const { service } = build({ listCheapestFirst });

    await expect(
      service.getPlans({
        scope: { kind: 'country', countryCodes: [] },
        countrySet: [],
      }),
    ).resolves.toEqual([{ ...stored, _id: 'p1', subscriber_count: 0 }]);
    expect(listCheapestFirst).toHaveBeenCalledTimes(1);
    expect(listCheapestFirst).toHaveBeenCalledWith();
  });

  describe('createPlan', () => {
    const body = {
      name: 'Plus',
      description: 'x',
      price: 790,
      billing_cycle: 'yearly',
    };

    it('creates the plan, then records its event, both in one run, and answers the created row', async () => {
      const { service, port, seen, appendRequired, startSession, session } =
        build();

      await expect(service.createPlan(body as never, actor)).resolves.toEqual(
        stored,
      );

      expect(startSession).toHaveBeenCalledTimes(1);
      expect(session.withTransaction).toHaveBeenCalledTimes(1);
      expect(port.create).toHaveBeenCalledWith(body, seen[0].tx);
      expect(seen.map((entry) => entry.method)).toEqual(['create']);
      expect(seen[0].session).toBe(session);
      expect(appendRequired).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'subscription_plan.created',
          entity_type: 'subscription_plan',
          entity_id: PLAN_HEX,
          actor_id: actor.id,
          actor_label: actor.label,
        }),
        seen[0].tx,
      );
      expect(port.create.mock.invocationCallOrder[0]).toBeLessThan(
        appendRequired.mock.invocationCallOrder[0],
      );
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('a create the store refuses records no event and fails the save', async () => {
      const refused = new Error('the store refused the plan');
      const { service, appendRequired } = build({
        create: jest.fn().mockRejectedValue(refused),
      });

      await expect(service.createPlan(body as never, actor)).rejects.toBe(
        refused,
      );
      expect(appendRequired).not.toHaveBeenCalled();
    });

    it('an event that cannot be written fails the save with its error', async () => {
      const lost = new Error('the event was refused');
      const { service, appendRequired } = build();
      appendRequired.mockRejectedValue(lost);

      await expect(service.createPlan(body as never, actor)).rejects.toBe(lost);
    });
  });

  describe('updatePlan', () => {
    it('refuses a bad id before any run or read', async () => {
      const { service, startSession, seen } = build();
      await expect(
        service.updatePlan('nope', { price: 1 } as never, actor),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(startSession).not.toHaveBeenCalled();
      expect(seen).toEqual([]);
    });

    it('reads the plan, then sets only the fields sent, in the dto order, then records the event: all in one run', async () => {
      const { service, port, seen, appendRequired, session } = build();

      await expect(
        service.updatePlan(
          PLAN_HEX.toUpperCase(),
          { is_active: false, name: 'Renamed', price: undefined } as never,
          actor,
        ),
      ).resolves.toEqual({ ...stored, name: 'Renamed' });

      expect(seen.map((entry) => entry.method)).toEqual(['findById', 'update']);
      expect(seen[1].tx).toBe(seen[0].tx);
      expect(seen.every((entry) => entry.session === session)).toBe(true);
      expect(port.findById).toHaveBeenCalledWith(PLAN_HEX, seen[0].tx);
      expect(port.update).toHaveBeenCalledWith(
        PLAN_HEX,
        { name: 'Renamed', is_active: false },
        seen[0].tx,
      );
      const patch = port.update.mock.calls[0][1] as object;
      expect(Object.keys(patch)).toEqual(['name', 'is_active']);
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'subscription_plan.updated',
          entity_id: PLAN_HEX.toUpperCase(),
          metadata: {
            changes: [{ field: 'name', from: 'Plus', to: 'Renamed' }],
          },
        }),
        seen[0].tx,
      );
    });

    it('a plan that is not there is a 404 with no update and no event', async () => {
      const { service, port, appendRequired } = build({
        findById: jest.fn().mockResolvedValue(null),
      });
      await expect(
        service.updatePlan(PLAN_HEX, { price: 1 } as never, actor),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(port.update).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
    });

    it('an update that finds no plan is a 404 with no event', async () => {
      const { service, appendRequired } = build({
        update: jest.fn().mockResolvedValue(null),
      });
      await expect(
        service.updatePlan(PLAN_HEX, { price: 1 } as never, actor),
      ).rejects.toThrow(`Plan ${PLAN_HEX} not found`);
      expect(appendRequired).not.toHaveBeenCalled();
    });

    it('an update that changes nothing records no event and answers the plan', async () => {
      const { service, appendRequired } = build({
        update: jest.fn().mockResolvedValue({ ...stored }),
      });
      await expect(
        service.updatePlan(PLAN_HEX, { name: 'Plus' } as never, actor),
      ).resolves.toEqual(stored);
      expect(appendRequired).not.toHaveBeenCalled();
    });

    it('a retried run reads the plan again, so its event names the values the save replaced', async () => {
      const session = sessionRunning(2);
      const transient = new Error('write conflict');
      const update = jest
        .fn()
        .mockRejectedValueOnce(transient)
        .mockResolvedValue({ ...stored, price: 99 });
      const findById = jest
        .fn()
        .mockResolvedValueOnce({ ...stored, price: 790 })
        .mockResolvedValueOnce({ ...stored, price: 777 });
      const { service, seen, appendRequired } = build(
        { findById, update },
        session,
      );

      await expect(
        service.updatePlan(PLAN_HEX, { price: 99 } as never, actor),
      ).resolves.toEqual({ ...stored, price: 99 });

      expect(seen.map((entry) => entry.method)).toEqual([
        'findById',
        'update',
        'findById',
        'update',
      ]);
      expect(seen[2].tx).not.toBe(seen[0].tx);
      expect(seen[3].tx).toBe(seen[2].tx);
      expect(appendRequired).toHaveBeenCalledTimes(1);
      expect(appendRequired.mock.calls[0][0].metadata).toEqual({
        changes: [{ field: 'price', from: 777, to: 99 }],
      });
    });
  });

  describe('deletePlan', () => {
    it('refuses a bad id before any run or read', async () => {
      const { service, startSession, seen } = build();
      await expect(service.deletePlan('nope', actor)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(startSession).not.toHaveBeenCalled();
      expect(seen).toEqual([]);
    });

    it('reads the plan, deletes it, then records the event: all in one run', async () => {
      const { service, port, seen, appendRequired, session } = build();

      await expect(service.deletePlan(PLAN_HEX, actor)).resolves.toEqual({
        deleted: true,
      });

      expect(seen.map((entry) => entry.method)).toEqual([
        'findById',
        'deleteById',
      ]);
      expect(seen[0].session).toBe(session);
      expect(seen[1].tx).toBe(seen[0].tx);
      expect(port.deleteById).toHaveBeenCalledWith(PLAN_HEX, seen[0].tx);
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'subscription_plan.deleted',
          entity_id: PLAN_HEX,
        }),
        seen[0].tx,
      );
      expect(port.deleteById.mock.invocationCallOrder[0]).toBeLessThan(
        appendRequired.mock.invocationCallOrder[0],
      );
    });

    it('a plan that is not there is a 404 with no delete and no event', async () => {
      const { service, port, appendRequired } = build({
        findById: jest.fn().mockResolvedValue(null),
      });
      await expect(service.deletePlan(PLAN_HEX, actor)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(port.deleteById).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
    });

    it.each([0, 2])(
      'a delete that removed %i plans is a 404 with no event',
      async (count) => {
        const { service, appendRequired } = build({
          deleteById: jest.fn().mockResolvedValue(count),
        });
        await expect(service.deletePlan(PLAN_HEX, actor)).rejects.toThrow(
          `Plan ${PLAN_HEX} not found`,
        );
        expect(appendRequired).not.toHaveBeenCalled();
      },
    );
  });
});
