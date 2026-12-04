import mongoose from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import {
  SubscriptionPlan,
  SubscriptionPlanSchema,
} from './schemas/subscription-plan.schema';
import {
  Subscription,
  SubscriptionSchema,
} from './schemas/subscription.schema';
import { SubscriptionsService } from './subscriptions.service';
import { MongoSubscriptionPlansAdapter } from './subscription-plans.mongo.adapter';
import { MongoSubscriptionsAdapter } from './subscriptions.mongo.adapter';

/**
 * #3960 against a REAL replica set: a plan create, edit or delete and its
 * Platform activity event commit together or not at all. The unit spec fakes
 * the transaction, so only this suite shows that a lost event rolls the save
 * back. Skipped unless QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback replica
 * set, as the other *.mongo.spec.ts suites; runs in its own database, dropped
 * in afterAll.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const ACTOR = {
  id: '65f0c0ffee1234567890abce',
  label: 'ops',
  role: 'superadmin',
};

suite('Plan saves on a real replica set (#3960)', () => {
  jest.setTimeout(120_000);

  const database = `subscription_plan_save_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let planModel: mongoose.Model<SubscriptionPlan>;
  let activityModel: mongoose.Model<AdminActivityEvent>;
  let service: SubscriptionsService;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    const hello = await connection.db.admin().command({ hello: 1 });
    if (!hello.setName) {
      await connection.close();
      throw new Error(
        'The plan save real-Mongo suite needs a loopback replica set ' +
          '(transactions); set QA_LOCAL_MONGO_URI to e.g. ' +
          'mongodb://127.0.0.1:27018/?replicaSet=rs0',
      );
    }
    planModel = connection.model<SubscriptionPlan>(
      SubscriptionPlan.name,
      SubscriptionPlanSchema,
    );
    activityModel = connection.model<AdminActivityEvent>(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
    );
    // Both collections exist before the first transaction writes to them.
    await planModel.createCollection();
    await activityModel.createCollection();
    service = new SubscriptionsService(
      new MongoUserReadAdapter(
        connection.model<User>(User.name, UserSchema) as never,
      ),
      new MongoSubscriptionPlansAdapter(planModel),
      new MongoSubscriptionsAdapter(
        connection.model<Subscription>(Subscription.name, SubscriptionSchema),
      ),
      new AdminActivityService(new MongoAdminActivityAdapter(activityModel)),
      new MongoTransactionAdapter(connection),
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** The next activity insert fails, as a lost audit write would. */
  function loseTheNextEvent() {
    jest
      .spyOn(activityModel, 'create')
      .mockRejectedValueOnce(new Error('activity insert failed') as never);
  }

  function eventsFor(action: string, entityId: string) {
    return activityModel.find({ action, entity_id: entityId }).lean().exec();
  }

  function seedPlan(name: string, price: number) {
    return planModel.create({
      name,
      description: 'Every month',
      price,
      billing_cycle: 'monthly',
    });
  }

  it('creates a plan with one subscription_plan.created row', async () => {
    const row = await service.createPlan(
      {
        name: 'Pro',
        description: 'Every month',
        price: 79,
        billing_cycle: 'monthly',
      } as never,
      ACTOR,
    );
    const id = String(row._id);

    await expect(planModel.findById(id).lean().exec()).resolves.toMatchObject({
      name: 'Pro',
      price: 79,
    });
    await expect(
      eventsFor('subscription_plan.created', id),
    ).resolves.toHaveLength(1);
  });

  it('keeps no plan when its created event is lost', async () => {
    loseTheNextEvent();

    await expect(
      service.createPlan(
        {
          name: 'Lost pro',
          description: 'Every month',
          price: 79,
          billing_cycle: 'monthly',
        } as never,
        ACTOR,
      ),
    ).rejects.toThrow('activity insert failed');

    await expect(
      planModel.countDocuments({ name: 'Lost pro' }).exec(),
    ).resolves.toBe(0);
  });

  it('keeps the old price when the edit event is lost, and records the price before and after when it is not', async () => {
    const plan = await seedPlan('Plus', 790);
    loseTheNextEvent();

    await expect(
      service.updatePlan(plan.id, { price: 890 }, ACTOR),
    ).rejects.toThrow('activity insert failed');
    await expect(
      planModel.findById(plan._id).lean().exec(),
    ).resolves.toMatchObject({ price: 790 });
    await expect(
      eventsFor('subscription_plan.updated', plan.id),
    ).resolves.toHaveLength(0);

    await service.updatePlan(plan.id, { price: 890 }, ACTOR);
    await expect(
      planModel.findById(plan._id).lean().exec(),
    ).resolves.toMatchObject({ price: 890 });
    const events = await eventsFor('subscription_plan.updated', plan.id);
    expect(events).toHaveLength(1);
    expect(events[0].metadata).toEqual({
      changes: [{ field: 'price', from: 790, to: 890 }],
    });
  });

  it('keeps the plan when the delete event is lost, and deletes it with one row when it is not', async () => {
    const plan = await seedPlan('Spare', 49);
    loseTheNextEvent();

    await expect(service.deletePlan(plan.id, ACTOR)).rejects.toThrow(
      'activity insert failed',
    );
    await expect(
      planModel.findById(plan._id).lean().exec(),
    ).resolves.not.toBeNull();

    await expect(service.deletePlan(plan.id, ACTOR)).resolves.toEqual({
      deleted: true,
    });
    await expect(
      planModel.findById(plan._id).lean().exec(),
    ).resolves.toBeNull();
    await expect(
      eventsFor('subscription_plan.deleted', plan.id),
    ).resolves.toHaveLength(1);
  });
});
