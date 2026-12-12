import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  ReferralPayout,
  ReferralPayoutSchema,
} from 'src/point/schemas/referral-payout.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { previewAttributionRepair } from './referral-attribution-repair';
import { MongoReferralAttributionRepairAdapter } from './referral-attribution-repair.mongo.adapter';

/**
 * #9096 on a real MongoDB with the real member schema: the attribution
 * repair reads each member's merge pointer as it is stored. A closed inviter
 * or friend is refused, and the loop guard follows merges up the proposed
 * inviter's chain. The read is lean, so a pointer the schema could not cast
 * (a name, a blank) still reads as merged; a hydrated read would drop it and
 * call the account open.
 *
 * Its own database, dropped in afterAll. `npm run test:mongo -w gogocash-api
 * -- src/admin/referrals/referral-attribution-repair.merged.mongo.spec.ts`
 * starts one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<Record<string, unknown>>;

describeLocalMongo(
  'the attribution repair and merged accounts (real Mongo, #9096)',
  () => {
    const database = `attribution_repair_merged_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let userModel: AnyModel;
    let blockedAs: (
      friendId: string,
      inviterId: string,
    ) => Promise<string | undefined>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      userModel = connection.model(
        User.name,
        UserSchema,
      ) as unknown as AnyModel;
      const payoutModel = connection.model(
        ReferralPayout.name,
        ReferralPayoutSchema,
      ) as unknown as AnyModel;
      await Promise.all(
        [userModel, payoutModel].map((model) => model.createCollection()),
      );
      // A preview reads members and credited bonuses only; the other models
      // serve writes it never makes.
      const adapter = new MongoReferralAttributionRepairAdapter(
        userModel as never,
        payoutModel as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );
      const ctx = {
        store: adapter.store(),
        now: () => new Date('2026-11-10T04:00:00.000Z'),
        maxConversions: 3,
        queueJoinPoints: true,
      };
      blockedAs = async (friendId, inviterId) =>
        (await previewAttributionRepair(ctx, { friendId, inviterId })).blocked
          ?.code;
    }, 60_000);

    afterAll(async () => {
      try {
        await connection?.dropDatabase();
      } finally {
        await connection?.close();
      }
    });

    /** A member written as the document is stored, past the schema's casts. */
    const seed = async (fields: Record<string, unknown> = {}) => {
      const id = new Types.ObjectId();
      await userModel.collection.insertOne({
        _id: id,
        username: `m_${id.toHexString().slice(-6)}`,
        ...fields,
      });
      return id.toHexString();
    };

    const POINTERS: [string, () => unknown][] = [
      ['an account id', () => new Types.ObjectId()],
      ['a value that is not an id', () => 'closed by support'],
      ['an empty string', () => ''],
    ];

    it('allows an ordinary repair, so each refusal below is the merge', async () => {
      expect(await blockedAs(await seed(), await seed())).toBeUndefined();
    });

    it.each(POINTERS)(
      'refuses an inviter whose stored merge pointer is %s',
      async (_label, pointer) => {
        const friend = await seed();
        const inviter = await seed({ merged_into_user_id: pointer() });
        expect(await blockedAs(friend, inviter)).toBe('inviter_merged');
      },
    );

    it.each(POINTERS)(
      'refuses a friend whose stored merge pointer is %s',
      async (_label, pointer) => {
        const friend = await seed({ merged_into_user_id: pointer() });
        expect(await blockedAs(friend, await seed())).toBe('friend_merged');
      },
    );

    it('refuses a loop that closes only through an account merged into the friend', async () => {
      const friend = await seed();
      const closedAbove = await seed({
        merged_into_user_id: new Types.ObjectId(friend),
      });
      const inviter = await seed({ referred_by: closedAbove });
      expect(await blockedAs(friend, inviter)).toBe('cycle');
    });

    it('refuses a chain with a merge link that names no account', async () => {
      const friend = await seed();
      const brokenAbove = await seed({
        merged_into_user_id: 'closed by support',
      });
      const inviter = await seed({ referred_by: brokenAbove });
      expect(await blockedAs(friend, inviter)).toBe('merge_link_unresolved');
    });
  },
);
