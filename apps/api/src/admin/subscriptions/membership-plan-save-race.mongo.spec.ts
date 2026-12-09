import mongoose from 'mongoose';
import { NotFoundException, ConflictException } from '@nestjs/common';
import { createRevenueCatOptions } from 'src/customer-billing/revenuecat.options';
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
import { MembershipService } from '../membership/membership.service';
import { MongoMembershipAdapter } from '../membership/membership.mongo.adapter';
import {
  MembershipTier,
  MembershipTierSchema,
} from '../membership/schemas/membership-tier.schema';
import {
  Membership,
  MembershipSchema,
} from '../membership/schemas/membership.schema';

const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;
const ACTOR = { id: '65f0c0ffee1234567890abce', label: 'ops' };
const MAPPED = '65f0c0ffee1234567890aaaa';

suite('rev 3960 races', () => {
  jest.setTimeout(120_000);
  const db = `rev3960_${process.pid}_${Date.now()}`;
  let c: mongoose.Connection;
  let plan: mongoose.Model<SubscriptionPlan>;
  let tier: mongoose.Model<MembershipTier>;
  let act: mongoose.Model<AdminActivityEvent>;
  let subs: SubscriptionsService;
  let mem: MembershipService;
  beforeAll(async () => {
    c = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, db), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    plan = c.model<SubscriptionPlan>(
      SubscriptionPlan.name,
      SubscriptionPlanSchema,
    );
    tier = c.model<MembershipTier>(MembershipTier.name, MembershipTierSchema);
    act = c.model<AdminActivityEvent>(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
    );
    await plan.createCollection();
    await tier.createCollection();
    await act.createCollection();
    const activity = new AdminActivityService(
      new MongoAdminActivityAdapter(act),
    );
    subs = new SubscriptionsService(
      new MongoUserReadAdapter(c.model<User>(User.name, UserSchema) as never),
      new MongoSubscriptionPlansAdapter(plan),
      new MongoSubscriptionsAdapter(
        c.model<Subscription>(Subscription.name, SubscriptionSchema),
      ),
      activity,
      new MongoTransactionAdapter(c),
    );
    mem = new MembershipService(
      new MongoMembershipAdapter(
        c.model<User>(User.name, UserSchema),
        tier,
        c.model<Membership>(Membership.name, MembershipSchema),
      ),
      activity,
      createRevenueCatOptions({ REVENUECAT_GOGOPASS_TIER_ID: MAPPED }),
      new MongoTransactionAdapter(c),
    );
  });
  afterAll(async () => {
    await c?.dropDatabase();
    await c?.close();
  });
  afterEach(() => jest.restoreAllMocks());

  it('plan deleted by someone else mid-delete: 404, no event', async () => {
    const p = await plan.create({
      name: 'Gone',
      description: 'd',
      price: 1,
      billing_cycle: 'monthly',
    });
    const orig = plan.deleteOne.bind(plan);
    let once = true;
    let calls = 0;
    jest.spyOn(plan, 'deleteOne').mockImplementation(((...a: any[]) => {
      calls++;
      if (once) {
        once = false;
        return {
          exec: async () => {
            await plan.collection.deleteOne({ _id: p._id });
            return (orig as any)(...a).exec();
          },
        };
      }
      return (orig as any)(...a);
    }) as any);
    const err = await subs.deletePlan(p.id, ACTOR).catch((e) => e);
    expect(err).toBeInstanceOf(NotFoundException);
    expect(await act.countDocuments({ entity_id: p.id })).toBe(0);
    console.log('deleteOne calls', calls);
  });

  it('plan edited by someone else mid-edit: event from is the replaced value', async () => {
    const p = await plan.create({
      name: 'E',
      description: 'd',
      price: 100,
      billing_cycle: 'monthly',
    });
    const orig = plan.findByIdAndUpdate.bind(plan);
    let once = true;
    jest.spyOn(plan, 'findByIdAndUpdate').mockImplementation(((...a: any[]) => {
      if (once) {
        once = false;
        const q = (orig as any)(...a);
        const exec = q.exec.bind(q);
        q.exec = async () => {
          await plan.collection.updateOne(
            { _id: p._id },
            { $set: { price: 500 } },
          );
          return exec();
        };
        return q;
      }
      return (orig as any)(...a);
    }) as any);
    await subs.updatePlan(p.id, { price: 900 }, ACTOR);
    const ev = await act
      .find({ entity_id: p.id, action: 'subscription_plan.updated' })
      .lean();
    expect(ev).toHaveLength(1);
    expect(ev[0].metadata).toEqual({
      changes: [{ field: 'price', from: 500, to: 900 }],
    });
  });

  it('tier edited by someone else mid-edit: event from is the replaced value', async () => {
    const t = await tier.create({ name: 'T', price: 100, currency: 'THB' });
    const orig = tier.findByIdAndUpdate.bind(tier);
    let once = true;
    jest.spyOn(tier, 'findByIdAndUpdate').mockImplementation(((...a: any[]) => {
      if (once) {
        once = false;
        const q = (orig as any)(...a);
        const exec = q.exec.bind(q);
        q.exec = async () => {
          await tier.collection.updateOne(
            { _id: t._id },
            { $set: { price: 500 } },
          );
          return exec();
        };
        return q;
      }
      return (orig as any)(...a);
    }) as any);
    await mem.updateTier(t.id, { price: 900 } as never, ACTOR);
    const ev = await act
      .find({ entity_id: t.id, action: 'membership_tier.updated' })
      .lean();
    expect(ev).toHaveLength(1);
    expect(ev[0].metadata).toEqual({
      changes: [{ field: 'price', from: 500, to: 900 }],
    });
  });

  it('mapped tier Off refused on real Mongo, nothing written', async () => {
    await tier.collection.insertOne({
      _id: new mongoose.Types.ObjectId(MAPPED),
      name: 'GoGoPass',
      price: 1,
      currency: 'THB',
      is_active: true,
    } as any);
    const err = await mem
      .updateTier(MAPPED, { is_active: false } as never, ACTOR)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({
      code: 'MEMBERSHIP_TIER_REVENUECAT_MAPPED',
    });
    expect((await tier.findById(MAPPED).lean())!.is_active).toBe(true);
    expect(await act.countDocuments({ entity_id: MAPPED })).toBe(0);
  });
});
