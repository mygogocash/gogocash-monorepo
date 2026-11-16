import mongoose, { type Connection, type Model, Schema, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoMemberSignInAdapter } from './member-sign-in.mongo.adapter';
import {
  describeMemberSignInPortContract,
  type MemberSignInSeed,
  type MemberSignInStoredView,
} from './member-sign-in.port.contract';
import {
  MEMBER_SIGN_IN_TTL_INDEX,
  MemberSignInEvent,
  MemberSignInEventSchema,
} from './schemas/member-sign-in-event.schema';

/**
 * #6399 Part 1: the member sign-in port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function asDate(value: unknown): string {
  return new Date(value as Date).toISOString();
}

function asId(value: unknown): string {
  return value instanceof Types.ObjectId ? value.toHexString() : String(value);
}

describeLocalMongo('MongoMemberSignInAdapter on a real MongoDB (#6399)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_member_sign_in_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let events: Model<MemberSignInEvent>;
  let broken: Model<MemberSignInEvent>;
  let noRetention: {
    createCollection(): Promise<unknown>;
    createIndexes(): Promise<unknown>;
  };

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    events = connection.model(MemberSignInEvent.name, MemberSignInEventSchema);
    await events.createCollection();
    await events.createIndexes();
    await createFailingView(
      connection,
      events.collection.name,
      'member_sign_in_events_failing',
    );
    broken = connection.model(
      `${MemberSignInEvent.name}Failing`,
      MemberSignInEventSchema,
      'member_sign_in_events_failing',
    );
    const noRetentionSchema = new Schema(
      { at: Date },
      { versionKey: false, autoIndex: false, autoCreate: false },
    );
    noRetentionSchema.index({ at: -1 }, { name: 'no_ttl_at' });
    noRetention = connection.model(
      'MemberSignInEventNoRetention',
      noRetentionSchema,
      'member_sign_in_events_no_retention',
    );
    await noRetention.createCollection();
    await noRetention.createIndexes();
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const stored = async (): Promise<MemberSignInStoredView[]> => {
    const docs = await connection
      .collection(events.collection.name)
      .find({}, { sort: { _id: 1 } })
      .toArray();
    return docs.map((doc) => ({
      id: asId(doc._id),
      userId: asId(doc.user_id),
      at: asDate(doc.at),
      action: String(doc.action),
      authMethod: String(doc.auth_method),
      ip: String(doc.ip),
      ipTrusted: doc.ip_trusted === true,
      platform: typeof doc.platform === 'string' ? doc.platform : null,
      appVersion: typeof doc.app_version === 'string' ? doc.app_version : null,
      userAgent: typeof doc.user_agent === 'string' ? doc.user_agent : null,
      expiresAt: asDate(doc.expires_at),
    }));
  };

  describeMemberSignInPortContract('MongoDB', () => ({
    port: () => new MongoMemberSignInAdapter(events),
    reset: async () => {
      await events.deleteMany({});
    },
    seed: async (rows: readonly MemberSignInSeed[]) => {
      for (const row of rows) {
        await events.collection.insertOne({
          _id: new Types.ObjectId(row.id),
          user_id: new Types.ObjectId(row.userId),
          at: new Date(row.at),
          action: row.action,
          auth_method: row.authMethod,
          ip: row.ip,
          ip_trusted: row.ipTrusted,
          platform: row.platform,
          app_version: row.appVersion,
          user_agent: row.userAgent,
          expires_at: new Date(row.expiresAt),
        });
      }
    },
    stored,
    brokenPort: () => new MongoMemberSignInAdapter(broken),
    withoutRetention: () => new MongoMemberSignInAdapter(noRetention as never),
  }));

  it('keeps the sign-in collection and its retention index', async () => {
    expect(events.collection.name).toBe('member_sign_in_events');
    const indexes = await events.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: { _id: 1 } }),
        expect.objectContaining({
          name: 'member_sign_in_user_at',
          key: { user_id: 1, at: -1 },
        }),
        expect.objectContaining({
          name: MEMBER_SIGN_IN_TTL_INDEX,
          key: { expires_at: 1 },
          expireAfterSeconds: 0,
        }),
      ]),
    );
  });
});
