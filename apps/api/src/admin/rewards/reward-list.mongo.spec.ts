import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { signedWalletAdjustment } from 'src/withdraw/withdraw-wallet-ledger';
import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from '../wallets/schemas/wallet-adjustment.schema';
import { commitWalletAdjustment } from '../wallets/wallet-adjustment-command';
import {
  ScheduledReward,
  ScheduledRewardSchema,
} from './schemas/scheduled-reward.schema';
import { RewardListService } from './reward-list.service';
import { MongoRewardListAdapter } from './reward-list.mongo.adapter';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from './schemas/reward-key.schema';

/**
 * #3504 S1 on a REAL replica set: real transactions, the real member lock and
 * the real unique index on { user_id, idempotency_key }. Two identical lists at
 * once pay each row once; a list sent again pays nothing new; balance before
 * plus the paid rows equals balance after.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI, for example
 * mongodb://127.0.0.1:27027/?replicaSet=rs0&directConnection=true.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ACTOR = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };
const NOW = new Date('2026-11-03T03:00:00.000Z');
const SWITCHES: Record<string, string> = {
  REWARD_BATCH_ENABLED: '1',
  REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
  REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY: 'true',
};
type AnyModel = Model<any>;
type Row = Record<string, unknown>;

describeLocalMongo(
  'POST /admin/rewards/give on a real replica set (#3504 S1)',
  () => {
    jest.setTimeout(60_000);
    const database = `reward_list_${process.pid}_${Date.now()}`;
    const names = [
      ...Object.keys(SWITCHES),
      'PAYOUT_RECORD_DUAL_WRITE_ENABLED',
    ];
    const saved: Record<string, string | undefined> = {};
    let connection: Connection;
    let userModel: AnyModel;
    let adjustmentModel: AnyModel;
    let activityModel: AnyModel;
    let service: RewardListService;
    let keySeq = 0;

    beforeAll(async () => {
      for (const name of names) saved[name] = process.env[name];
      Object.assign(process.env, SWITCHES);
      delete process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const hello = await connection.db.admin().command({ hello: 1 });
      if (connection.db.databaseName !== database || !hello.setName) {
        throw new Error(
          'This suite needs a loopback replica set and its own database; set QA_LOCAL_MONGO_URI to e.g. mongodb://127.0.0.1:27027/?replicaSet=rs0&directConnection=true',
        );
      }
      userModel = connection.model(User.name, UserSchema) as AnyModel;
      const conversionModel = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as AnyModel;
      adjustmentModel = connection.model(
        WalletAdjustment.name,
        WalletAdjustmentSchema,
      ) as AnyModel;
      activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as AnyModel;
      const scheduledModel = connection.model(
        ScheduledReward.name,
        ScheduledRewardSchema,
      ) as AnyModel;
      // #5484: the reward key store every grant reads.
      const refusalModel = connection.model(
        RewardKeyRefusal.name,
        RewardKeyRefusalSchema,
      ) as AnyModel;
      const releaseModel = connection.model(
        RewardKeyRelease.name,
        RewardKeyReleaseSchema,
      ) as AnyModel;
      await Promise.allSettled(
        Object.values(connection.models).map((model) => model.init()),
      );
      for (const name of [
        'users',
        'conversions',
        'walletadjustments',
        'admin_activity_events',
        'scheduled_rewards',
        'reward_key_refusals',
        'reward_key_releases',
      ]) {
        await connection.createCollection(name);
      }
      await adjustmentModel.createIndexes();
      await refusalModel.createIndexes();
      await releaseModel.createIndexes();
      await connection.collection('conversions').createIndex(
        { reward_idempotency_key: 1 },
        {
          name: 'uniq_conversion_reward_idempotency_key',
          unique: true,
          partialFilterExpression: {
            reward_idempotency_key: { $type: 'string', $gt: '' },
          },
        },
      );
      service = new RewardListService(
        new MongoRewardListAdapter(
          userModel as never,
          adjustmentModel as never,
          conversionModel as never,
          connection as never,
          new AdminActivityService(
            new MongoAdminActivityAdapter(activityModel as never),
          ),
          scheduledModel as never,
          refusalModel as never,
          releaseModel as never,
        ),
      );
    });

    afterAll(async () => {
      for (const name of names) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
      if (connection) {
        await Promise.allSettled(
          Object.values(connection.models).map((model) => model.init()),
        );
        await connection.dropDatabase();
        await connection.close();
      }
    });

    async function member(fields: Row = {}): Promise<string> {
      const _id = new Types.ObjectId();
      await connection
        .collection('users')
        .insertOne({ _id, market: 'TH', withdraw_lock_seq: 0, ...fields });
      return _id.toHexString();
    }

    function row(user: string, patch: Row = {}): Row {
      keySeq += 1;
      return {
        key: `mongo-key-${keySeq}`,
        user,
        reward_kind: 'prize',
        reason: 'October quest, 2nd place',
        amount: '500.00',
        currency: 'THB',
        ...patch,
      };
    }

    /** The member's wallet ledger in satang, as the withdraw gate reads each line. */
    async function ledgerMinor(user: string): Promise<number> {
      const lines = await connection
        .collection('walletadjustments')
        .find({ user_id: new Types.ObjectId(user) })
        .toArray();
      let total = 0;
      for (const line of lines) {
        const signed = signedWalletAdjustment(
          line as { type?: unknown; amount?: unknown; currency?: unknown },
        );
        if (signed.currency === 'THB') total += Math.round(signed.amount * 100);
      }
      return total;
    }

    const count = (collection: string, filter: Row) =>
      connection.collection(collection).countDocuments(filter);

    it('pays each open member once, refuses the frozen, closed, merged, disabled and unknown rows, and balance before + paid = after', async () => {
      const a = await member();
      const b = await member();
      const frozen = await member({ wallet_frozen: true });
      const closed = await member({
        deletion_scheduled_for: new Date('2026-12-01T00:00:00.000Z'),
      });
      const merged = await member({
        merged_into_user_id: new Types.ObjectId(),
      });
      // #5376: a disabled account (it cannot sign in) takes no credit either.
      const disabled = await member({ disabled: true });
      const unknown = new Types.ObjectId().toHexString();
      const listsBefore = await count('admin_activity_events', {
        action: 'reward.list_given',
      });

      const answer = await service.give(
        [
          row(a, { amount: '100.00' }),
          row(b, { amount: '50.50' }),
          row(frozen),
          row(closed),
          row(merged),
          row(disabled),
          row(unknown),
        ],
        ACTOR,
        HQ_ACCESS,
        NOW,
      );

      expect(answer.results.map((r) => [r.outcome, r.code ?? null])).toEqual([
        ['paid', null],
        ['paid', null],
        ['not_given', 'wallet_frozen'],
        ['not_given', 'account_closed'],
        ['not_given', 'account_closed'],
        ['not_given', 'account_disabled'],
        ['not_given', 'member_not_found'],
      ]);
      expect(answer.counts).toEqual({ paid: 2, scheduled: 0, not_given: 5 });
      expect(await ledgerMinor(a)).toBe(10_000);
      expect(await ledgerMinor(b)).toBe(5_050);
      for (const user of [frozen, closed, merged, disabled]) {
        expect(await ledgerMinor(user)).toBe(0);
      }
      const granted = await connection
        .collection('admin_activity_events')
        .find({
          action: 'conversion.reward_granted',
          'metadata.user_id': { $in: [a, b] },
        })
        .toArray();
      expect(granted.map((event) => event.entity_id).sort()).toEqual(
        [answer.results[0].record_id, answer.results[1].record_id].sort(),
      );
      expect(
        await count('admin_activity_events', { action: 'reward.list_given' }),
      ).toBe(listsBefore + 1);
    });

    it('the same list sent again pays nothing new and answers each paid row replayed', async () => {
      const a = await member();
      const frozen = await member({ wallet_frozen: true });
      const rows = [row(a), row(frozen)];
      const first = await service.give(rows, ACTOR, HQ_ACCESS, NOW);
      const ledgerAfterFirst = await ledgerMinor(a);

      const again = await service.give(rows, ACTOR, HQ_ACCESS, NOW);

      expect(again.results[0]).toEqual({ ...first.results[0], replayed: true });
      expect(again.results[1]).toEqual(first.results[1]);
      expect(
        await count('walletadjustments', { user_id: new Types.ObjectId(a) }),
      ).toBe(1);
      expect(await ledgerMinor(a)).toBe(ledgerAfterFirst);
      expect(
        await count('admin_activity_events', {
          action: 'conversion.reward_granted',
          'metadata.user_id': a,
        }),
      ).toBe(1);
    });

    it('two identical lists at once pay each row once', async () => {
      const a = await member();
      const b = await member();
      const rows = [row(a, { amount: '70.00' }), row(b, { amount: '30.00' })];

      const [one, two] = await Promise.all([
        service.give(rows, ACTOR, HQ_ACCESS, NOW),
        service.give(rows, ACTOR, HQ_ACCESS, NOW),
      ]);

      for (const index of [0, 1]) {
        expect(one.results[index].outcome).toBe('paid');
        expect(two.results[index].outcome).toBe('paid');
        expect(one.results[index].record_id).toBe(two.results[index].record_id);
        expect(
          [one.results[index].replayed, two.results[index].replayed].sort(),
        ).toEqual([false, true]);
      }
      expect(
        await count('walletadjustments', {
          user_id: { $in: [new Types.ObjectId(a), new Types.ObjectId(b)] },
        }),
      ).toBe(2);
      expect(await ledgerMinor(a)).toBe(7_000);
      expect(await ledgerMinor(b)).toBe(3_000);
    });

    it('a key already used for another reward is key_conflict and pays nothing', async () => {
      const a = await member();
      const b = await member();
      await service.give(
        [row(a, { key: 'kc-amount', amount: '10.00' })],
        ACTOR,
        HQ_ACCESS,
        NOW,
      );
      await connection.collection('conversions').insertOne({
        reward_idempotency_key: 'kc-conversion',
        user_id: new Types.ObjectId(b),
        offer_name: 'reward_conversion_quest',
      });
      await commitWalletAdjustment(
        {
          userModel: userModel as never,
          walletAdjustmentModel: adjustmentModel as never,
          connection,
          adminActivity: new AdminActivityService(
            new MongoAdminActivityAdapter(activityModel as never),
          ),
        },
        {
          userId: a,
          effect: {
            type: 'credit',
            amount: 500,
            currency: 'THB',
            reason: 'October quest, 2nd place',
            reward_kind: 'prize',
          },
          actor: ACTOR,
          idempotencyKey: 'kc-single',
          activity: (adjustmentId) => ({
            actor_type: 'admin',
            actor_id: ACTOR.id,
            actor_label: ACTOR.label,
            action: 'conversion.reward_granted',
            entity_type: 'wallet_adjustment',
            entity_id: adjustmentId,
            summary: 'single give',
            metadata: {},
          }),
        },
      );
      const ledgerBefore = await ledgerMinor(a);

      const answer = await service.give(
        [
          row(a, { key: 'kc-amount', amount: '11.00' }),
          row(a, { key: 'kc-conversion' }),
          row(a, { key: 'kc-single' }),
        ],
        ACTOR,
        HQ_ACCESS,
        NOW,
      );

      expect(answer.results.map((r) => r.code)).toEqual([
        'key_conflict',
        'key_conflict',
        'key_conflict',
      ]);
      expect(await ledgerMinor(a)).toBe(ledgerBefore);
    });

    it('a list sent again after its pay_at has passed still replays', async () => {
      const a = await member();
      const rows = [
        row(a, { pay_at: new Date(NOW.getTime() - 2 * 60_000).toISOString() }),
      ];
      const first = await service.give(rows, ACTOR, HQ_ACCESS, NOW);

      const later = await service.give(
        rows,
        ACTOR,
        HQ_ACCESS,
        new Date(NOW.getTime() + 60 * 60_000),
      );

      expect(first.results[0]).toMatchObject({
        outcome: 'paid',
        replayed: false,
      });
      expect(later.results[0]).toEqual({ ...first.results[0], replayed: true });
      expect(
        await count('walletadjustments', { user_id: new Types.ObjectId(a) }),
      ).toBe(1);
    });

    it('#5862 L-3, the stuck list: a member whose email becomes the admin own mid-request answers own_account, and the same list sent again answers it again with the other row replayed, never a refusal of the whole list', async () => {
      const admin = { ...ACTOR, email: 'Owner@GoGoCash.co' };
      const other = await member({ email: 'member@example.com' });
      const own = await member({ email: 'member2@example.com' });
      // The list's own-account read sees the old email; the row's own
      // transaction then locks the member row that holds the admin's.
      const realFind = userModel.find.bind(userModel);
      const find = jest.spyOn(userModel, 'find').mockImplementationOnce(((
        ...args: Parameters<typeof userModel.find>
      ) => ({
        lean: () => ({
          exec: async () => {
            const read = await realFind(...args)
              .lean()
              .exec();
            await connection
              .collection('users')
              .updateOne(
                { _id: new Types.ObjectId(own) },
                { $set: { email: 'owner+rewards@gogocash.co' } },
              );
            return read;
          },
        }),
      })) as never);
      const rows = [row(other, { amount: '25.00' }), row(own)];

      try {
        const first = await service.give(rows, admin, HQ_ACCESS, NOW);
        const again = await service.give(rows, admin, HQ_ACCESS, NOW);

        expect(first.results.map((r) => [r.outcome, r.code ?? null])).toEqual([
          ['paid', null],
          ['not_given', 'own_account'],
        ]);
        expect(again.results).toEqual([
          { ...first.results[0], replayed: true },
          first.results[1],
        ]);
        expect(await ledgerMinor(other)).toBe(2_500);
        expect(await ledgerMinor(own)).toBe(0);
        expect(
          await count('walletadjustments', {
            user_id: new Types.ObjectId(own),
          }),
        ).toBe(0);
        expect(
          await count('reward_key_refusals', {
            user_id: new Types.ObjectId(own),
          }),
        ).toBe(0);
      } finally {
        find.mockRestore();
      }
    });
  },
);
