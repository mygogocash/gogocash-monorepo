import path from 'node:path';

import mongoose, { type Connection } from 'mongoose';

import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';

import {
  ReferralClaim,
  ReferralClaimSchema,
} from './schemas/referral-claim.schema';
import { User, UserSchema } from './schemas/user.schema';
import {
  CREDIT_CLAIM_FRIEND,
  CREDIT_CLAIM_INVITER,
  CREDIT_CLAIM_RECORDED_AT,
  CREDIT_CLAIM_STEPS,
  type CreditClaimTrail,
  creditClaimCall,
  isoOrNull,
} from './testing/referral-credit-claim.steps';
import { MongoUserServiceAuxAdapter } from './user-service-aux.mongo.adapter';

type Doc = Record<string, unknown>;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const hexOrNull = (value: unknown) => (value == null ? null : String(value));

describeLocalMongo(
  'instant referral credit on MongoDB, recorded for the PostgreSQL twin (#9098)',
  () => {
    jest.setTimeout(60_000);
    const database = `recorded_credit_claim_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let users: mongoose.Model<User>;
    let claims: mongoose.Model<ReferralClaim>;
    let outbox: mongoose.Model<QuestOutbox>;
    let port: MongoUserServiceAuxAdapter;

    async function trail(): Promise<CreditClaimTrail> {
      const friend = await users.collection.findOne({
        _id: CREDIT_CLAIM_FRIEND,
      });
      const claimDocs = await claims.collection.find({}).toArray();
      const queued = await outbox.collection.find({}).toArray();
      return {
        referredBy: hexOrNull(friend?.referred_by),
        claims: claimDocs.map((doc: Doc) => ({
          claimant_id: hexOrNull(doc.claimant_id),
          inviter_id: String(doc.inviter_id),
          named_by: (doc.named_by as string | undefined) ?? null,
          evidence: (doc.evidence as string | undefined) ?? null,
          masked: (doc.masked as string | undefined) ?? null,
          referral_code: (doc.referral_code as string | undefined) ?? null,
          status: String(doc.status),
          decided_by: (doc.decided_by as string | undefined) ?? null,
          decided_at: isoOrNull(doc.decided_at),
          decided_reason: (doc.decided_reason as string | undefined) ?? null,
          created_at: isoOrNull(doc.createdAt),
          updated_at: isoOrNull(doc.updatedAt),
          version: (doc.__v as number | undefined) ?? null,
        })),
        joinPoints: queued.map((doc: Doc) => ({
          source_type: String(doc.source_type),
          source_event_id: String(doc.source_event_id),
          aggregate_id: String(doc.aggregate_id),
          event_type: String(doc.event_type),
          transition_version: Number(doc.transition_version),
          occurred_at: String(isoOrNull(doc.occurred_at)),
          payload: doc.payload,
          status: String(doc.status),
          attempts: Number(doc.attempts),
        })),
      };
    }

    const replay = recordedServiceCalls(
      path.join(
        __dirname,
        '..',
        'test-support',
        'recorded',
        'referral-credit-claim',
      ),
      { effects: { trail: { begin: () => undefined, end: trail } } },
    );

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database))
        .asPromise();
      users = connection.model(User.name, UserSchema, 'users');
      claims = connection.model(
        ReferralClaim.name,
        ReferralClaimSchema,
        'referralclaims',
      );
      outbox = connection.model(
        QuestOutbox.name,
        QuestOutboxSchema,
        'quest_outbox',
      );
      await Promise.all([users.init(), claims.init(), outbox.init()]);
      // The adapter takes its stores by position: users, outbox, claims.
      port = new MongoUserServiceAuxAdapter(
        users,
        undefined,
        undefined,
        undefined,
        outbox as never,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        claims,
      );
      jest.useFakeTimers({
        now: CREDIT_CLAIM_RECORDED_AT,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
    });

    afterAll(async () => {
      jest.useRealTimers();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    it.each(CREDIT_CLAIM_STEPS.map((step) => [step.name, step] as const))(
      '%s',
      (name, step) =>
        replay(
          name,
          creditClaimCall(step),
          () => port.creditReferralClaimNow(step.input),
          async () => {
            await users.collection.deleteMany({});
            await claims.collection.deleteMany({});
            await outbox.collection.deleteMany({});
            await users.collection.insertMany([
              {
                _id: CREDIT_CLAIM_FRIEND,
                id_firebase: 'synthetic-friend',
                ...(step.friendInviter
                  ? { referred_by: step.friendInviter }
                  : {}),
              },
              { _id: CREDIT_CLAIM_INVITER, id_firebase: 'synthetic-inviter' },
            ] as never[]);
          },
        ),
    );

    it('replays every recording', () => {
      expect(replay.unreplayed()).toEqual([]);
    });
  },
);
