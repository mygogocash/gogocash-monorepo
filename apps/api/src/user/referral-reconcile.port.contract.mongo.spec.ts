import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  QuestOutbox,
  type QuestOutboxDocument,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoReferralReconcileAdapter } from './referral-reconcile.mongo.adapter';
import { describeReferralReconcilePortContract } from './referral-reconcile.port.contract';
import {
  ReferralClaim,
  ReferralClaimSchema,
} from './schemas/referral-claim.schema';
import {
  ReferralFunnelDay,
  ReferralFunnelDaySchema,
} from './schemas/referral-funnel-day.schema';
import {
  ReferralVisit,
  ReferralVisitSchema,
} from './schemas/referral-visit.schema';
import { User, UserSchema } from './schemas/user.schema';

/**
 * The nightly referral repair's port on a real MongoDB replica set, so the
 * shared contract holds on both stores (#9114, #9118). Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function dateOrNull(value: unknown): Date | null {
  return value instanceof Date ? value : null;
}

describeLocalMongo('MongoReferralReconcileAdapter on a real MongoDB', () => {
  jest.setTimeout(60_000);
  const database = `referral_reconcile_contract_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let users: Model<User>;
  let visits: Model<ReferralVisit>;
  let claims: Model<ReferralClaim>;
  let funnel: Model<ReferralFunnelDay>;
  let outbox: Model<QuestOutboxDocument>;
  let adapter: MongoReferralReconcileAdapter;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    users = connection.model(User.name, UserSchema);
    visits = connection.model(ReferralVisit.name, ReferralVisitSchema);
    claims = connection.model(ReferralClaim.name, ReferralClaimSchema);
    funnel = connection.model(ReferralFunnelDay.name, ReferralFunnelDaySchema);
    outbox = connection.model<QuestOutboxDocument>(
      QuestOutbox.name,
      QuestOutboxSchema,
    );
    for (const model of [users, visits, claims, funnel, outbox]) {
      await model.createCollection();
    }
    adapter = new MongoReferralReconcileAdapter(
      connection,
      users,
      visits,
      claims,
      funnel,
      outbox,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close().catch(() => undefined);
  });

  beforeEach(async () => {
    for (const model of [users, visits, claims, funnel, outbox]) {
      await model.collection.deleteMany({});
    }
    await connection.collection('affiliate_mint_reservations').deleteMany({});
    await connection.collection('conversions').deleteMany({});
  });

  describeReferralReconcilePortContract('mongo', {
    port: () => adapter,
    seedUser: async (user) => {
      // Stored as the documents are: the merge pointer an ObjectId, the
      // inviter a hex string, a key left out when the seed leaves it out.
      await users.collection.insertOne({
        _id: user._id,
        id_firebase: user.id_firebase ?? `fb-${user._id.toHexString()}`,
        ...(user.referral_code === undefined
          ? {}
          : { referral_code: user.referral_code }),
        ...(user.referred_by === undefined
          ? {}
          : { referred_by: user.referred_by }),
        ...(user.merged_into_user_id === undefined
          ? {}
          : {
              merged_into_user_id:
                user.merged_into_user_id === null
                  ? null
                  : new Types.ObjectId(user.merged_into_user_id),
            }),
        ...(user.verified_phone_e164 === undefined
          ? {}
          : { verified_phone_e164: user.verified_phone_e164 }),
        ...(user.createdAt === undefined ? {} : { createdAt: user.createdAt }),
      });
    },
    seedVisit: async (visit) => {
      const id = visit._id ?? new Types.ObjectId();
      await visits.collection.insertOne({
        _id: id,
        view_id: `view-${id.toHexString()}`,
        converted_user_id: visit.converted_user_id ?? null,
        ...(visit.converted_at === undefined
          ? {}
          : { converted_at: visit.converted_at }),
        referral_code: visit.referral_code ?? 'REF000',
        device: 'web',
        first_seen_at: visit.first_seen_at ?? new Date(),
        last_seen_at: visit.last_seen_at ?? new Date(),
        consent_granted: visit.consent_granted ?? false,
        steps_reached: visit.steps_reached ?? [],
        trail: [],
      });
    },
    setUnfollowableMergePointer: async (userId, pointer) => {
      await users.collection.updateOne(
        { _id: userId },
        { $set: { merged_into_user_id: pointer } },
      );
    },
    seedActivation: async (userId, status) => {
      await connection
        .collection('affiliate_mint_reservations')
        .insertOne({ _id: new Types.ObjectId(), user_id: userId, status });
    },
    seedConversion: async (userId, conversionStatus) => {
      await connection.collection('conversions').insertOne({
        _id: new Types.ObjectId(),
        user_id: userId,
        conversion_status: conversionStatus,
      });
    },
    readUserReferredBy: async (userId) => {
      const row = await users.collection.findOne(
        { _id: userId },
        { projection: { referred_by: 1 } },
      );
      const value: unknown = row?.referred_by;
      return typeof value === 'string' ? value : null;
    },
    seedStoredInviter: async (userId, referredBy) => {
      await users.collection.insertOne({
        _id: userId,
        id_firebase: `fb-${userId.toHexString()}`,
        referred_by: referredBy,
      });
    },
    readStoredInviter: async (userId) => {
      const row = await users.collection.findOne(
        { _id: userId },
        { projection: { referred_by: 1 } },
      );
      if (!row || !('referred_by' in row)) return { stored: false };
      const value: unknown = row.referred_by;
      if (value instanceof Types.ObjectId) {
        return { stored: true, value: value.toHexString() };
      }
      if (value === null) return { stored: true, value: null };
      if (typeof value === 'string') return { stored: true, value };
      throw new Error(`unexpected stored inviter: ${String(value)}`);
    },
    countOutboxRows: async (sourceType, sourceEventId) =>
      outbox.collection.countDocuments({
        source_type: sourceType,
        source_event_id: sourceEventId,
      }),
    readOutboxRow: async (sourceType, sourceEventId) => {
      const row = await outbox.collection.findOne({
        source_type: sourceType,
        source_event_id: sourceEventId,
      });
      return row
        ? {
            payload: row.payload ?? null,
            availableAt: dateOrNull(row.available_at),
            createdAt: dateOrNull(row.createdAt),
          }
        : null;
    },
    countClaimsForClaimant: async (claimantId) =>
      claims.collection.countDocuments({ claimant_id: claimantId }),
    readClaimTimestamps: async (claimantId) => {
      const row = await claims.collection.findOne({ claimant_id: claimantId });
      return row
        ? {
            createdAt: dateOrNull(row.createdAt),
            updatedAt: dateOrNull(row.updatedAt),
          }
        : null;
    },
    readFunnelStepCount: async (day, step) => {
      const rows = await funnel.collection
        .aggregate<{
          count: number;
        }>([
          { $match: { day, step } },
          { $group: { _id: null, count: { $sum: '$count' } } },
        ])
        .toArray();
      return rows[0]?.count ?? 0;
    },
  });
});
