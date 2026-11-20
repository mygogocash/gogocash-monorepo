import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';
import {
  MongoTransactionAdapter,
  TRANSACTION_PORT_PROVIDER,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { UserReadPort } from 'src/user/user-read.port';

import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminModule } from '../admin.module';
import { SubscriptionPlan } from './schemas/subscription-plan.schema';
import { Subscription } from './schemas/subscription.schema';
import {
  MongoSubscriptionPlansAdapter,
  SUBSCRIPTION_PLANS_PORT_PROVIDER,
} from './subscription-plans.mongo.adapter';
import { SubscriptionPlansPort } from './subscription-plans.port';
import { SubscriptionsService } from './subscriptions.service';
import { fakeSubscriptionPlansStores } from './testing/fake-subscription-plans-store';

/**
 * #6402 Part 22: the plans port and the transaction port are wired as
 * production wires them. `AdminModule` lists both providers and imports the
 * data-access module, the service takes both ports and no longer injects the
 * plan model, and the adapter gets the model of its own token: each model
 * token has its own stand-in, so a crossed `@InjectModel` sends a call to the
 * wrong stand-in and fails here.
 */

/** A stand-in that names any call made on it, so a call that reaches it fails. */
function refusing(name: string): unknown {
  return new Proxy(
    {},
    {
      get: (_target, property) => {
        if (property === 'then') return undefined;
        return () => {
          throw new Error(`${name}.${String(property)} was called`);
        };
      },
    },
  );
}

async function wired() {
  const plans = fakeSubscriptionPlansStores();
  const startSession = jest.fn(
    (plans.connection as { startSession: () => Promise<unknown> }).startSession,
  );
  const appendRequired = jest.fn().mockResolvedValue(undefined);
  const moduleRef = await Test.createTestingModule({
    providers: [
      SubscriptionsService,
      SUBSCRIPTION_PLANS_PORT_PROVIDER,
      TRANSACTION_PORT_PROVIDER,
      { provide: getConnectionToken(), useValue: { startSession } },
      {
        provide: getModelToken(SubscriptionPlan.name),
        useValue: plans.planModel,
      },
      {
        provide: getModelToken(Subscription.name),
        useValue: refusing('the Subscription model'),
      },
      { provide: UserReadPort, useValue: refusing('the User port') },
      { provide: AdminActivityService, useValue: { appendRequired } },
    ],
  }).compile();
  return {
    moduleRef,
    plans,
    startSession,
    appendRequired,
    service: moduleRef.get(SubscriptionsService),
  };
}

describe("the subscription plans port's wiring (#6402 Part 22)", () => {
  it('lists the service, the plans port and the transaction port in AdminModule, which imports the data-access module', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(SubscriptionsService);
    expect(providers).toContain(SUBSCRIPTION_PLANS_PORT_PROVIDER);
    expect(providers).toContain(TRANSACTION_PORT_PROVIDER);
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AdminModule)).toEqual(
      expect.arrayContaining([DataAccessModule]),
    );
  });

  it('gives the service both ports and no plan model', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      SubscriptionsService,
    ) as unknown[];
    expect(params[1]).toBe(SubscriptionPlansPort);
    expect(params[4]).toBe(TransactionPort);
    const declared = (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, SubscriptionsService) ??
        []) as Array<{ index: number; param: unknown }>
    ).map((entry) => entry.param);
    // Only the Subscription model, which Part 22b moves.
    expect(declared).toEqual([getModelToken(Subscription.name)]);
  });

  it('provides the plans port by its MongoDB adapter, on the plan model', async () => {
    const { moduleRef } = await wired();
    expect(moduleRef.get(SubscriptionPlansPort)).toBeInstanceOf(
      MongoSubscriptionPlansAdapter,
    );
    expect(moduleRef.get(TransactionPort)).toBeInstanceOf(
      MongoTransactionAdapter,
    );
  });

  it('reads the plan list from the plan model of its own token', async () => {
    const { service, plans } = await wired();
    plans.insert([{ _id: new Types.ObjectId(), name: 'Plus', price: 5 }]);

    const listed = await service.getPlans({
      scope: { kind: 'country', countryCodes: [] },
      countrySet: [],
    });

    expect(listed).toEqual([
      expect.objectContaining({ name: 'Plus', subscriber_count: 0 }),
    ]);
    expect(plans.calls.map((call) => call.method)).toEqual(['find']);
  });

  it('runs a plan save in a transaction of the connection, on the plan model of its own token', async () => {
    const { service, plans, startSession, appendRequired } = await wired();

    const created = await service.createPlan(
      {
        name: 'Basic',
        description: 'x',
        price: 1,
        billing_cycle: 'monthly',
      } as never,
      { id: 'admin-1', label: 'ops' },
    );

    expect(startSession).toHaveBeenCalledTimes(1);
    expect(plans.calls.map((call) => call.method)).toEqual(['create']);
    expect(plans.storedIds()).toEqual([
      (created._id as Types.ObjectId).toHexString(),
    ]);
    expect(appendRequired).toHaveBeenCalledTimes(1);
    expect(appendRequired.mock.calls[0][1]).toBe(plans.calls[0].session);
  });
});
