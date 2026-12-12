import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import {
  type ReferralClaimSettleDeps,
  type ReferralClaimSettleInput,
  type ReferralClaimSettlement,
  settleReferralClaim,
} from './referral-claim-settle';
import {
  ReferralClaim,
  ReferralClaimSchema,
} from './schemas/referral-claim.schema';

/**
 * #5225 on a real replica set: two decisions on one referral claim at once.
 *
 * `settleReferralClaim` used to write the friend's inviter first and answer
 * "settled" whatever its stamp on the claim matched, so an Approve racing a
 * Reject could leave an inviter on a Rejected claim and both admins told their
 * decision stood. `referral-claim-settle.race.spec.ts` pins the logic against
 * an in-memory world; this runs it against the real collections, so the stamp
 * is MongoDB's own single-document compare-and-set and the put-back goes
 * through the real one-open-claim index.
 *
 * Each round lines the two calls up at the read of the claim, so both have
 * seen it waiting before either writes. Whichever call then wins the stamp, the
 * money is the same: one decision stands, the claim, the friend and the queued
 * join points agree, and the other call answers `not_pending`.
 *
 * Its own database, dropped in afterAll. `npm run test:mongo -w gogocash-api
 * -- src/user/referral-claim-settle.race.mongo.spec.ts` starts one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<Record<string, unknown>>;

const ROUNDS = 12;
const ANN = 'ann@gogocash.co';
const BOB = 'bob@gogocash.co';
const SOMEBODY_ELSE = new Types.ObjectId().toHexString();

/** Every caller waits here until all `parties` have arrived (or 2 s pass). */
function lineUp(parties: number): () => Promise<void> {
  let arrived = 0;
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const fallback = setTimeout(() => open(), 2_000);
  return async () => {
    arrived += 1;
    if (arrived >= parties) {
      clearTimeout(fallback);
      open();
    }
    await opened;
  };
}

describeLocalMongo(
  'two decisions on one referral claim at once (real Mongo, #5225)',
  () => {
    const database = `referral_settle_race_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let claimModel: AnyModel;
    let userModel: AnyModel;
    let outboxModel: AnyModel;

    const decision = (
      claimId: string,
      approve: boolean,
      adminId: string,
      extra: Partial<ReferralClaimSettleInput> = {},
    ): ReferralClaimSettleInput => ({
      adminId,
      approve,
      claimId,
      now: new Date(),
      ...(approve ? {} : { reason: `Not an invitation, said ${adminId}.` }),
      ...extra,
    });

    /**
     * The deps as the admin service builds them, with the claim read held until
     * `parties` calls have made it, and an optional step before the first
     * write that gives somebody an inviter (a write landing beside the settle).
     */
    const racingDeps = (
      parties: number,
      beforeCredit?: () => Promise<unknown>,
    ) => {
      const arrive = lineUp(parties);
      let credited = false;
      const warn = jest.fn();
      const deps: ReferralClaimSettleDeps = {
        claimModel: {
          findOne: (filter) => ({
            lean: () => ({
              exec: async () => {
                const row = await claimModel.findOne(filter).lean().exec();
                await arrive();
                return row as Record<string, unknown> | null;
              },
            }),
          }),
          updateOne: async (filter, update) =>
            (await claimModel.updateOne(filter, update)) as never,
        },
        userModel: {
          findById: (id) => userModel.findById(id) as never,
          updateOne: async (filter, update) => {
            const gives = Boolean(
              (update.$set as Record<string, unknown> | undefined)?.referred_by,
            );
            if (gives && !credited) {
              credited = true;
              await beforeCredit?.();
            }
            return (await userModel.updateOne(filter, update)) as never;
          },
        },
        questOutboxModel: outboxModel as never,
        warn,
      };
      return { deps, warn };
    };

    const seedFriend = async (): Promise<string> => {
      const friendId = new Types.ObjectId();
      await userModel.collection.insertOne({ _id: friendId, referred_by: '' });
      return String(friendId);
    };

    const seedClaim = async (
      inviterId: Types.ObjectId,
      friendId?: string,
    ): Promise<string> => {
      const claim = await claimModel.create(
        friendId
          ? {
              claimant_id: new Types.ObjectId(friendId),
              inviter_id: inviterId,
              status: 'pending',
            }
          : { inviter_id: inviterId, masked: 'friend•••', status: 'unmatched' },
      );
      return String(claim._id);
    };

    const storedClaim = (claimId: string) =>
      claimModel.collection.findOne({ _id: new Types.ObjectId(claimId) });

    const referredBy = async (friendId: string) =>
      (
        await userModel.collection.findOne({
          _id: new Types.ObjectId(friendId),
        })
      )?.referred_by;

    const queuedFor = (friendId: string) =>
      outboxModel.countDocuments({ aggregate_id: friendId });

    const settledOnce = (results: ReferralClaimSettlement[]) => {
      expect(results.filter((result) => result.settled)).toHaveLength(1);
      expect(results.filter((result) => !result.settled)).toEqual([
        { settled: false, status: 'not_pending' },
      ]);
      return results.find((result) => result.settled)!;
    };

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const hello = await connection.db.admin().command({ hello: 1 });
      if (connection.db.databaseName !== database || !hello.setName) {
        throw new Error(
          'This suite needs a loopback replica set and its own database; run it with npm run test:mongo -w gogocash-api.',
        );
      }
      claimModel = connection.model(
        ReferralClaim.name,
        ReferralClaimSchema,
      ) as unknown as AnyModel;
      userModel = connection.model(
        User.name,
        UserSchema,
      ) as unknown as AnyModel;
      outboxModel = connection.model(
        QuestOutbox.name,
        QuestOutboxSchema,
      ) as unknown as AnyModel;
      await Promise.all(
        [claimModel, userModel, outboxModel].map((model) =>
          model.createCollection(),
        ),
      );
      // The partial unique index the put-back re-enters: one open claim per
      // friend. Built here because the connection leaves autoIndex off.
      await Promise.all([
        claimModel.createIndexes(),
        outboxModel.createIndexes(),
      ]);
    }, 60_000);

    afterAll(async () => {
      await connection?.dropDatabase();
      await connection?.close();
    });

    it('given the one-open-claim index > then the suite really runs against it', async () => {
      const indexes = await claimModel.collection.indexes();
      expect(indexes).toContainEqual(
        expect.objectContaining({
          key: { claimant_id: 1 },
          partialFilterExpression: { status: 'pending' },
          unique: true,
        }),
      );
    });

    it.each([
      ['an Approve and a Reject', [true, false]],
      ['a Reject and an Approve', [false, true]],
      ['two Approves', [true, true]],
      ['two Rejects', [false, false]],
    ])(
      'given %s at once > then one stands, and the claim, the friend and the points agree',
      async (_name, approvals) => {
        for (let round = 0; round < ROUNDS; round += 1) {
          const inviterId = new Types.ObjectId();
          const friendId = await seedFriend();
          const claimId = await seedClaim(inviterId, friendId);
          const { deps } = racingDeps(approvals.length);

          const results = await Promise.all(
            approvals.map((approve, index) =>
              settleReferralClaim(
                deps,
                decision(claimId, approve, index === 0 ? ANN : BOB),
              ),
            ),
          );

          const winner = settledOnce(results);
          const approved = winner.status === 'approved';
          expect(await storedClaim(claimId)).toMatchObject({
            status: winner.status,
          });
          expect(await referredBy(friendId)).toBe(
            approved ? String(inviterId) : '',
          );
          expect(await queuedFor(friendId)).toBe(approved ? 1 : 0);
        }
      },
      60_000,
    );

    /*
     * The worse variant: an unmatched report names nobody, so each approval
     * names the account its admin found, and the member filter cannot help
     * because the two writes land on different documents.
     */
    it('given two approvals of one unmatched report naming two accounts at once > then only one account is credited', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const inviterId = new Types.ObjectId();
        const [friendA, friendB] = [await seedFriend(), await seedFriend()];
        const claimId = await seedClaim(inviterId);
        const { deps } = racingDeps(2);

        const results = await Promise.all([
          settleReferralClaim(
            deps,
            decision(claimId, true, ANN, { friendId: friendA }),
          ),
          settleReferralClaim(
            deps,
            decision(claimId, true, BOB, { friendId: friendB }),
          ),
        ]);

        settledOnce(results);
        const friends = [friendA, friendB];
        const owners = await Promise.all(friends.map((id) => referredBy(id)));
        const credited = friends.filter(
          (_id, index) => owners[index] === String(inviterId),
        );
        // One account gained the inviter, and it is the one the claim names.
        expect(credited).toHaveLength(1);
        const claim = await storedClaim(claimId);
        expect(claim).toMatchObject({ status: 'approved' });
        expect(String(claim?.claimant_id)).toBe(credited[0]);
        expect((await queuedFor(friendA)) + (await queuedFor(friendB))).toBe(1);
      }
    }, 60_000);

    /*
     * The stamp now comes first, so an approval the member write refuses has
     * already stamped the claim and must put it back. On a real collection the
     * put-back moves it back into the one-open-claim index.
     */
    it('given the friend gains an inviter after the read > then the claim goes back to waiting, inside the real index', async () => {
      const inviterId = new Types.ObjectId();
      const friendId = await seedFriend();
      const claimId = await seedClaim(inviterId, friendId);
      const { deps } = racingDeps(1, () =>
        userModel.collection.updateOne(
          { _id: new Types.ObjectId(friendId) },
          { $set: { referred_by: SOMEBODY_ELSE } },
        ),
      );

      await expect(
        settleReferralClaim(deps, decision(claimId, true, ANN)),
      ).resolves.toEqual({ settled: false, status: 'already_referred' });

      const claim = await storedClaim(claimId);
      expect(claim).toMatchObject({ status: 'pending' });
      expect(claim).not.toHaveProperty('decided_by');
      expect(claim).not.toHaveProperty('decided_at');
      expect(claim).not.toHaveProperty('decided_reason');
      expect(await referredBy(friendId)).toBe(SOMEBODY_ELSE);
      expect(await queuedFor(friendId)).toBe(0);
      // Open again: the index refuses a second open claim for the same friend.
      await expect(
        claimModel.create({
          claimant_id: new Types.ObjectId(friendId),
          inviter_id: new Types.ObjectId(),
          status: 'pending',
        }),
      ).rejects.toMatchObject({ code: 11000 });
      // And an operator can still settle it.
      const { deps: plain } = racingDeps(1);
      await expect(
        settleReferralClaim(plain, decision(claimId, false, BOB)),
      ).resolves.toEqual({ settled: true, status: 'rejected' });
    }, 30_000);

    it('given an unmatched report approved for an account that was just credited > then it goes back with no account on it', async () => {
      const inviterId = new Types.ObjectId();
      const friendId = await seedFriend();
      const claimId = await seedClaim(inviterId);
      const { deps } = racingDeps(1, () =>
        userModel.collection.updateOne(
          { _id: new Types.ObjectId(friendId) },
          { $set: { referred_by: SOMEBODY_ELSE } },
        ),
      );

      await expect(
        settleReferralClaim(deps, decision(claimId, true, ANN, { friendId })),
      ).resolves.toEqual({ settled: false, status: 'already_referred' });

      const claim = await storedClaim(claimId);
      expect(claim).toMatchObject({ status: 'unmatched' });
      expect(claim).not.toHaveProperty('claimant_id');
      expect(claim).not.toHaveProperty('decided_by');
    }, 30_000);

    /*
     * #9096 on the real schema: the claim names an inviter whose account was
     * merged into another one. The approval checks and writes the kept
     * account. The member read is lean, so a pointer that is not an id comes
     * back as it is stored, and the approval fails closed on it.
     */
    describe('an inviter whose account was merged into another one (#9096)', () => {
      const seedClosedInviter = async (
        pointer: unknown,
      ): Promise<Types.ObjectId> => {
        const closed = new Types.ObjectId();
        await userModel.collection.insertOne({
          _id: closed,
          merged_into_user_id: pointer,
        });
        return closed;
      };

      it('given the inviter was merged into another account > then the approval records that account', async () => {
        const kept = new Types.ObjectId();
        await userModel.collection.insertOne({ _id: kept });
        const closed = await seedClosedInviter(kept);
        const friendId = await seedFriend();
        const claimId = await seedClaim(closed, friendId);
        const { deps } = racingDeps(1);

        await expect(
          settleReferralClaim(deps, decision(claimId, true, ANN)),
        ).resolves.toEqual({ settled: true, status: 'approved' });

        expect(await referredBy(friendId)).toBe(kept.toHexString());
        const queued = await outboxModel
          .findOne({ aggregate_id: friendId })
          .lean()
          .exec();
        expect(queued?.payload).toMatchObject({
          referrer_id: kept.toHexString(),
        });
        expect(String((await storedClaim(claimId))?.inviter_id)).toBe(
          closed.toHexString(),
        );
      }, 30_000);

      it('given the inviter was merged into an account the friend invited > then the approval is refused as a loop', async () => {
        const friendId = await seedFriend();
        const kept = new Types.ObjectId();
        await userModel.collection.insertOne({
          _id: kept,
          referred_by: friendId,
        });
        const closed = await seedClosedInviter(kept);
        const claimId = await seedClaim(closed, friendId);
        const { deps } = racingDeps(1);

        await expect(
          settleReferralClaim(deps, decision(claimId, true, ANN)),
        ).resolves.toEqual({ settled: false, status: 'referral_cycle' });

        expect(await referredBy(friendId)).toBe('');
        expect(await queuedFor(friendId)).toBe(0);
        expect(await storedClaim(claimId)).toMatchObject({ status: 'pending' });
      }, 30_000);

      it('given the inviter holds a merge pointer that names no account > then the approval fails closed', async () => {
        const friendId = await seedFriend();
        const closed = await seedClosedInviter('closed by support');
        const claimId = await seedClaim(closed, friendId);
        const { deps, warn } = racingDeps(1);

        await expect(
          settleReferralClaim(deps, decision(claimId, true, ANN)),
        ).resolves.toEqual({ settled: false, status: 'referral_cycle' });

        expect(await referredBy(friendId)).toBe('');
        expect(await queuedFor(friendId)).toBe(0);
        expect(await storedClaim(claimId)).toMatchObject({ status: 'pending' });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0]?.[0])).toContain(
          `userRef=${closed.toHexString().slice(-6)}`,
        );
      }, 30_000);
    });
  },
);
