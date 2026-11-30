import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createSlowView,
  isMaxTimeMSExpired,
} from 'src/test-support/mongo-port-contract';

import { MongoMembershipSummaryAdapter } from './membership-summary.mongo.adapter';
import type { MembershipSummaryMonth } from './membership-summary.port';
import { Membership, MembershipSchema } from './schemas/membership.schema';

/**
 * #6402 Part 21b: the three reads `MembershipSummaryPort` bounds by the admin
 * summaries' time limit (5 s) stop at it on a real replica set, while the
 * same read with no limit answers. Skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI (`npm run test:mongo`). A view whose every row costs 2.6 s of
 * server time stands in for a slow store (the test replica set refuses fail
 * points), so each read takes about 5.2 s. Kept apart from the contract's
 * spec, whose mutant runs should not pay these 30 seconds.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MS_PER_ROW = 2600;
const MONTH: MembershipSummaryMonth = {
  monthStart: new Date('2026-10-31T17:00:00.000Z'),
  nextMonthStart: new Date('2026-11-30T17:00:00.000Z'),
};
const IN_MONTH = new Date('2026-11-10T05:00:00.000Z');

describeLocalMongo(
  'MongoMembershipSummaryAdapter bounded reads on a real MongoDB (#6402 Part 21b)',
  () => {
    jest.setTimeout(120_000);
    const database = `membership_summary_bounded_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let slowMemberships: Model<Membership>;
    let slowLedger: Model<GoGoPassBillingEvent>;
    let slow: MongoMembershipSummaryAdapter;
    const members = [new Types.ObjectId(), new Types.ObjectId()];

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const memberships: Model<Membership> = connection.model(
        Membership.name,
        MembershipSchema,
      );
      const ledger: Model<GoGoPassBillingEvent> = connection.model(
        GoGoPassBillingEvent.name,
        GoGoPassBillingEventSchema,
      );
      await memberships.createCollection();
      await ledger.createCollection();
      await memberships.createIndexes();
      await ledger.createIndexes();
      for (const [n, member] of members.entries()) {
        await memberships.collection.insertOne({
          _id: new Types.ObjectId(),
          user_id: member,
          tier_id: new Types.ObjectId(),
          status: 'expired',
          end_date: IN_MONTH,
        });
        await ledger.collection.insertOne({
          _id: new Types.ObjectId(),
          provider: 'revenuecat',
          verification: 'reported',
          event_id: `synthetic-event-${n}`,
          provider_event_type: 'RENEWAL',
          event_type: 'renewal',
          store: 'play_store',
          store_transaction_id: `synthetic-transaction-${n}`,
          environment: 'production',
          price_minor: 4900,
          purchased_at: IN_MONTH,
          observed_at: IN_MONTH,
          received_at: IN_MONTH,
          user_id: member,
        });
      }
      await createSlowView(
        connection,
        'memberships',
        'memberships_slow',
        MS_PER_ROW,
      );
      await createSlowView(
        connection,
        ledger.collection.name,
        'gogopass_billing_events_slow',
        MS_PER_ROW,
      );
      slowMemberships = connection.model(
        `${Membership.name}Slow`,
        MembershipSchema,
        'memberships_slow',
      ) as unknown as Model<Membership>;
      slowLedger = connection.model(
        `${GoGoPassBillingEvent.name}Slow`,
        GoGoPassBillingEventSchema,
        'gogopass_billing_events_slow',
      ) as unknown as Model<GoGoPassBillingEvent>;
      slow = new MongoMembershipSummaryAdapter(slowMemberships, slowLedger);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const failureOf = async (call: () => Promise<unknown>) => {
      try {
        await call();
      } catch (error) {
        return error;
      }
      throw new Error('the bounded read answered');
    };
    const hexes = () => members.map((id) => id.toHexString());

    it('the left count stops at the time limit; the same count with no limit answers', async () => {
      const started = Date.now();
      expect(
        isMaxTimeMSExpired(
          await failureOf(() => slow.countLeftInMonth({}, MONTH)),
        ),
      ).toBe(true);
      expect(Date.now() - started).toBeGreaterThanOrEqual(4_500);
      await expect(
        slowMemberships.countDocuments({ status: 'expired' }).exec(),
      ).resolves.toBe(2);
    });

    it('the charged members stop at the time limit; the same read with no limit answers', async () => {
      const started = Date.now();
      expect(
        isMaxTimeMSExpired(
          await failureOf(() => slow.listChargedMemberIds(MONTH)),
        ),
      ).toBe(true);
      expect(Date.now() - started).toBeGreaterThanOrEqual(4_500);
      await expect(
        slowLedger
          .aggregate([
            { $match: { event_type: 'renewal' } },
            { $group: { _id: '$user_id' } },
          ])
          .exec(),
      ).resolves.toHaveLength(2);
    });

    it('the paid count stops at the time limit; the same count with no limit answers', async () => {
      const started = Date.now();
      expect(
        isMaxTimeMSExpired(
          await failureOf(() => slow.countChargedMembers({}, hexes())),
        ),
      ).toBe(true);
      expect(Date.now() - started).toBeGreaterThanOrEqual(4_500);
      await expect(
        slowMemberships.countDocuments({ user_id: { $in: members } }).exec(),
      ).resolves.toBe(2);
    });
  },
);
