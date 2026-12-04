import mongoose from 'mongoose';

import { createRevenueCatOptions } from 'src/customer-billing/revenuecat.options';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { MembershipService } from './membership.service';
import { MongoMembershipAdapter } from './membership.mongo.adapter';
import {
  MembershipTier,
  MembershipTierSchema,
} from './schemas/membership-tier.schema';
import { Membership, MembershipSchema } from './schemas/membership.schema';

/**
 * #3960 against a REAL replica set: a tier create or edit and its Platform
 * activity event commit together or not at all. The unit spec fakes the
 * transaction, so only this suite shows that a lost event rolls the save
 * back. Skipped unless QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback
 * replica set, as the other *.mongo.spec.ts suites; runs in its own database,
 * dropped in afterAll.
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

suite('Tier create and edit on a real replica set (#3960)', () => {
  jest.setTimeout(120_000);

  const database = `membership_tier_save_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let tierModel: mongoose.Model<MembershipTier>;
  let activityModel: mongoose.Model<AdminActivityEvent>;
  let service: MembershipService;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    const hello = await connection.db.admin().command({ hello: 1 });
    if (!hello.setName) {
      await connection.close();
      throw new Error(
        'The tier save real-Mongo suite needs a loopback replica set ' +
          '(transactions); set QA_LOCAL_MONGO_URI to e.g. ' +
          'mongodb://127.0.0.1:27018/?replicaSet=rs0',
      );
    }
    tierModel = connection.model<MembershipTier>(
      MembershipTier.name,
      MembershipTierSchema,
    );
    activityModel = connection.model<AdminActivityEvent>(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
    );
    // Both collections exist before the first transaction writes to them.
    await tierModel.createCollection();
    await activityModel.createCollection();
    service = new MembershipService(
      new MongoMembershipAdapter(
        connection.model<User>(User.name, UserSchema),
        tierModel,
        connection.model<Membership>(Membership.name, MembershipSchema),
      ),
      new AdminActivityService(new MongoAdminActivityAdapter(activityModel)),
      createRevenueCatOptions({}),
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

  it('creates a tier with one membership_tier.created row', async () => {
    const row = await service.createTier(
      { name: 'Gold', price: 99, currency: 'THB' } as never,
      ACTOR,
    );
    const id = String(row._id);

    await expect(tierModel.findById(id).lean().exec()).resolves.toMatchObject({
      name: 'Gold',
      price: 99,
    });
    const events = await eventsFor('membership_tier.created', id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor_id: ACTOR.id });
  });

  it('keeps no tier when its created event is lost', async () => {
    loseTheNextEvent();

    await expect(
      service.createTier(
        { name: 'Lost gold', price: 99, currency: 'THB' } as never,
        ACTOR,
      ),
    ).rejects.toThrow('activity insert failed');

    await expect(
      tierModel.countDocuments({ name: 'Lost gold' }).exec(),
    ).resolves.toBe(0);
  });

  it('saves an edit with one membership_tier.updated row holding the price before and after', async () => {
    const tier = await tierModel.create({
      name: 'Plus',
      price: 199,
      currency: 'THB',
    });

    await service.updateTier(tier.id, { price: 249 }, ACTOR);

    await expect(
      tierModel.findById(tier._id).lean().exec(),
    ).resolves.toMatchObject({ price: 249 });
    const events = await eventsFor('membership_tier.updated', tier.id);
    expect(events).toHaveLength(1);
    expect(events[0].metadata).toEqual({
      changes: [{ field: 'price', from: 199, to: 249 }],
    });
  });

  it('keeps the old price when the edit event is lost', async () => {
    const tier = await tierModel.create({
      name: 'Max',
      price: 299,
      currency: 'THB',
    });
    loseTheNextEvent();

    await expect(
      service.updateTier(tier.id, { price: 349 }, ACTOR),
    ).rejects.toThrow('activity insert failed');

    await expect(
      tierModel.findById(tier._id).lean().exec(),
    ).resolves.toMatchObject({ price: 299 });
    await expect(
      eventsFor('membership_tier.updated', tier.id),
    ).resolves.toHaveLength(0);
  });
});
