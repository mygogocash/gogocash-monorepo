import { ConflictException, NotFoundException } from '@nestjs/common';
import { adminV2MembershipTierInUseMessage } from '@gogocash/contracts';
import mongoose, { Types } from 'mongoose';

import { createRevenueCatOptions } from 'src/customer-billing/revenuecat.options';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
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
 * #4367 against a REAL replica set: a tier delete and an admin tier assignment
 * race for real, with real transactions, WriteConflicts and the driver's rerun.
 * The unit spec fakes all three, so only this suite shows that the race guard
 * holds. Skipped unless QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback replica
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
const SEEDED_AT = new Date('2026-10-01T00:00:00.000Z');
const ENDED_AT = new Date('2026-11-01T00:00:00.000Z');

suite('Tier delete on a real replica set (#4367)', () => {
  // Races take real round trips: allow for a busy shared host.
  jest.setTimeout(120_000);

  const database = `membership_tier_delete_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let tierModel: mongoose.Model<MembershipTier>;
  let membershipModel: mongoose.Model<Membership>;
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
        'The tier delete real-Mongo suite needs a loopback replica set ' +
          '(transactions); set QA_LOCAL_MONGO_URI to e.g. ' +
          'mongodb://127.0.0.1:27018/?replicaSet=rs0',
      );
    }
    const userModel = connection.model<User>(User.name, UserSchema);
    tierModel = connection.model<MembershipTier>(
      MembershipTier.name,
      MembershipTierSchema,
    );
    membershipModel = connection.model<Membership>(
      Membership.name,
      MembershipSchema,
    );
    await membershipModel.createCollection();
    await membershipModel.createIndexes();
    activityModel = connection.model<AdminActivityEvent>(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
    );
    // No RevenueCat tier is configured: these races are about members only.
    service = new MembershipService(
      new MongoMembershipAdapter(userModel, tierModel, membershipModel),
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

  /** A tier, as the admin creates one. */
  function makeTier(name: string) {
    return tierModel.create({ name, price: 199, currency: 'THB' });
  }

  /** A member whose active admin membership is on `tier`. */
  async function seedMember(tier: Types.ObjectId) {
    const userId = new Types.ObjectId();
    await membershipModel.create({
      user_id: userId,
      tier_id: tier,
      start_date: SEEDED_AT,
      end_date: ENDED_AT,
      source: 'admin',
      status: 'active',
    });
    return userId;
  }

  /** The delete's answer, or the error it was refused with. */
  function deleteOutcome(tierId: string) {
    return service.deleteTier(tierId, ACTOR).catch((caught: unknown) => caught);
  }

  /** How many membership_tier.deleted events the tier has. */
  function deletedRows(tierId: string) {
    return activityModel
      .countDocuments({ action: 'membership_tier.deleted', entity_id: tierId })
      .exec();
  }

  it('deletes a tier no active member is on, with one membership_tier.deleted row', async () => {
    const tier = await makeTier('Spare');

    await expect(service.deleteTier(tier.id, ACTOR)).resolves.toEqual({
      deleted: true,
    });

    await expect(
      tierModel.findById(tier._id).lean().exec(),
    ).resolves.toBeNull();
    await expect(deletedRows(tier.id)).resolves.toBe(1);
  });

  it('refuses a tier with one active member, keeps the tier, and writes no event', async () => {
    const tier = await makeTier('Plus');
    await seedMember(tier._id);

    const outcome = await deleteOutcome(tier.id);

    expect(outcome).toBeInstanceOf(ConflictException);
    expect((outcome as ConflictException).message).toBe(
      adminV2MembershipTierInUseMessage(1),
    );
    await expect(
      tierModel.findById(tier._id).lean().exec(),
    ).resolves.not.toBeNull();
    await expect(deletedRows(tier.id)).resolves.toBe(0);
  });

  it('refuses a delete whose count ran before an assignment committed, and keeps the member on the tier', async () => {
    const tierT = await makeTier('Target');
    const tierU = await makeTier('Parked');
    const member = await seedMember(tierU._id);

    // The assignment commits between the delete's count and its write.
    const realDeleteOne = tierModel.deleteOne.bind(tierModel);
    jest.spyOn(tierModel, 'deleteOne').mockImplementationOnce((...args) => {
      const query = realDeleteOne(...args);
      const run = query.exec.bind(query);
      query.exec = async () => {
        await service.changeTier(member.toHexString(), tierT.id, HQ_ACCESS);
        return run();
      };
      return query;
    });

    const outcome = await deleteOutcome(tierT.id);

    expect(outcome).toBeInstanceOf(ConflictException);
    expect((outcome as ConflictException).message).toBe(
      adminV2MembershipTierInUseMessage(1),
    );
    await expect(
      tierModel.findById(tierT._id).lean().exec(),
    ).resolves.not.toBeNull();
    await expect(
      membershipModel.findOne({ user_id: member }).lean().exec(),
    ).resolves.toMatchObject({ tier_id: tierT._id });
    await expect(deletedRows(tierT.id)).resolves.toBe(0);
  });

  it('answers 404 to an assignment that overlaps a committed delete, and leaves the member where it was', async () => {
    const tierT = await makeTier('Retired');
    const tierU = await makeTier('Current');
    const member = await seedMember(tierU._id);

    // The delete commits before the assignment's own write runs.
    const realUpdateOne = tierModel.updateOne.bind(tierModel);
    jest.spyOn(tierModel, 'updateOne').mockImplementationOnce((...args) => {
      const query = realUpdateOne(...args);
      const run = query.exec.bind(query);
      query.exec = async () => {
        await service.deleteTier(tierT.id, ACTOR);
        return run();
      };
      return query;
    });

    await expect(
      service.changeTier(member.toHexString(), tierT.id, HQ_ACCESS),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      tierModel.findById(tierT._id).lean().exec(),
    ).resolves.toBeNull();
    await expect(
      membershipModel.findOne({ user_id: member }).lean().exec(),
    ).resolves.toMatchObject({ tier_id: tierU._id });
  });

  it('keeps the invariant under ten racing deletes and ten racing assignments', async () => {
    const tierT = await makeTier('Racing');
    const tierU = await makeTier('Waiting');
    const members = await Promise.all(
      Array.from({ length: 10 }, () => seedMember(tierU._id)),
    );

    await Promise.allSettled([
      ...Array.from({ length: 10 }, () => deleteOutcome(tierT.id)),
      ...members.map((member) =>
        service.changeTier(member.toHexString(), tierT.id, HQ_ACCESS),
      ),
    ]);

    const active = await membershipModel
      .find({ status: 'active' })
      .lean()
      .exec();
    const referenced = [
      ...new Set(active.map((row) => String(row.tier_id))),
    ].sort();
    const existing = await tierModel
      .find({ _id: { $in: referenced.map((id) => new Types.ObjectId(id)) } })
      .lean()
      .exec();
    expect(existing.map((row) => String(row._id)).sort()).toEqual(referenced);
    await expect(deletedRows(tierT.id)).resolves.toBeLessThanOrEqual(1);
  });

  it('lets six concurrent assignments onto one tier all succeed and all land there', async () => {
    const target = await makeTier('Busy');
    const parked = await makeTier('Quiet');
    const members = await Promise.all(
      Array.from({ length: 6 }, () => seedMember(parked._id)),
    );

    await Promise.all(
      members.map((member) =>
        service.changeTier(member.toHexString(), target.id, HQ_ACCESS),
      ),
    );

    const landed = await membershipModel
      .find({ user_id: { $in: members } })
      .lean()
      .exec();
    expect(landed).toHaveLength(6);
    for (const row of landed) {
      expect(String(row.tier_id)).toBe(target.id);
    }
  });

  it('stores a tier_id given as a hex string as an ObjectId, and counts it (#2867)', async () => {
    const tier = await makeTier('Hex');
    // Membership.tier_id is an ObjectId path (#2867): Mongoose casts the hex
    // string on write, so the row holds an ObjectId and the count matches it.
    const member = await membershipModel.create({
      user_id: new Types.ObjectId(),
      tier_id: tier.id,
      status: 'active',
      source: 'admin',
      start_date: SEEDED_AT,
      end_date: ENDED_AT,
    });
    await expect(
      membershipModel.collection.countDocuments({
        _id: member._id,
        tier_id: { $type: 'objectId' },
      }),
    ).resolves.toBe(1);

    const outcome = await deleteOutcome(tier.id);

    expect(outcome).toBeInstanceOf(ConflictException);
    expect((outcome as ConflictException).message).toBe(
      adminV2MembershipTierInUseMessage(1),
    );
    await expect(
      tierModel.findById(tier._id).lean().exec(),
    ).resolves.not.toBeNull();
  });
});
