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
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from '../wallets/schemas/wallet-adjustment.schema';
import { commitWalletAdjustment } from '../wallets/wallet-adjustment-command';
import { RewardListService } from './reward-list.service';
import { MongoRewardListAdapter } from './reward-list.mongo.adapter';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from './schemas/reward-key.schema';
import { MongoRewardsReadAdapter } from './rewards-read.mongo.adapter';
import { RewardsService } from './rewards.service';
import { ScheduledRewardCancelService } from './scheduled-reward-cancel.service';
import { MongoScheduledRewardCancelAdapter } from './scheduled-reward-cancel.mongo.adapter';
import { ScheduledRewardPayoutService } from './scheduled-reward-payout.service';
import { MongoScheduledRewardPayoutAdapter } from './scheduled-reward-payout.mongo.adapter';
import {
  ScheduledReward,
  ScheduledRewardSchema,
} from './schemas/scheduled-reward.schema';

/**
 * #3504 S2 on a REAL replica set: real transactions, the real member lock,
 * the real unique indexes and the worker's lease. A later payout is kept with
 * no wallet line, pays once at its time (also under two workers), never pays
 * after a cancel, is refused at its time for a frozen wallet, a closed or
 * merged account or a key another record holds, and pays late once the switch
 * is back on. Balance before plus what was paid equals balance after.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI, for example
 * mongodb://127.0.0.1:27027/?replicaSet=rs0&directConnection=true.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ACTOR = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };
const CANCEL_ACTOR = { id: 'admin-9', label: 'Admin B', role: 'superadmin' };
const NOW = new Date('2026-11-03T03:00:00.000Z');
const MINUTE = 60_000;
const NOTHING = { paid: 0, not_given: 0, failed: 0, retried: 0, skipped: 0 };
const SWITCHES: Record<string, string> = {
  REWARD_BATCH_ENABLED: '1',
  REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: '1',
  REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY: 'true',
  REWARD_SCHEDULE_ENABLED: '1',
};
type AnyModel = Model<any>;
type Row = Record<string, unknown>;

describeLocalMongo(
  'Later reward payouts on a real replica set (#3504 S2)',
  () => {
    jest.setTimeout(60_000);
    const database = `reward_schedule_${process.pid}_${Date.now()}`;
    const names = [
      ...Object.keys(SWITCHES),
      'PAYOUT_RECORD_DUAL_WRITE_ENABLED',
    ];
    const saved: Record<string, string | undefined> = {};
    let connection: Connection;
    let userModel: AnyModel;
    let conversionModel: AnyModel;
    let adjustmentModel: AnyModel;
    let activityModel: AnyModel;
    let scheduledModel: AnyModel;
    let list: RewardListService;
    let payout: ScheduledRewardPayoutService;
    let releaseModel: AnyModel;
    let keySeq = 0;

    const activity = () =>
      new AdminActivityService(
        new MongoAdminActivityAdapter(activityModel as never),
      );
    /** A worker; `users` stands in for the member model when a test acts at its lock. */
    const worker = (users: unknown = userModel) =>
      new ScheduledRewardPayoutService(
        new MongoScheduledRewardPayoutAdapter(
          scheduledModel as never,
          users as never,
          adjustmentModel as never,
          conversionModel as never,
          connection as never,
          activity(),
          releaseModel as never,
        ),
      );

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
      conversionModel = connection.model(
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
      scheduledModel = connection.model(
        ScheduledReward.name,
        ScheduledRewardSchema,
      ) as AnyModel;
      // #5484: the reward key store every grant reads.
      const refusalModel = connection.model(
        RewardKeyRefusal.name,
        RewardKeyRefusalSchema,
      ) as AnyModel;
      releaseModel = connection.model(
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
      list = new RewardListService(
        new MongoRewardListAdapter(
          userModel as never,
          adjustmentModel as never,
          conversionModel as never,
          connection as never,
          activity(),
          scheduledModel as never,
          refusalModel as never,
          releaseModel as never,
        ),
      );
      payout = worker();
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

    beforeEach(async () => {
      // A tick pays every due payout in the database: each test sees only its own.
      await connection.collection('scheduled_rewards').deleteMany({});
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
        key: `schedule-key-${keySeq}`,
        user,
        reward_kind: 'prize',
        reason: 'October quest, 2nd place',
        amount: '500.00',
        currency: 'THB',
        ...patch,
      };
    }

    const at = (ms: number) => new Date(ms).toISOString();
    const oid = (id: string) => new Types.ObjectId(id);
    const count = (collection: string, filter: Row) =>
      connection.collection(collection).countDocuments(filter);
    const payoutOf = (id: string) =>
      connection.collection('scheduled_rewards').findOne({ _id: oid(id) });

    /** The member's wallet ledger in satang, as the withdraw gate reads each line. */
    async function ledgerMinor(user: string): Promise<number> {
      const lines = await connection
        .collection('walletadjustments')
        .find({ user_id: oid(user) })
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

    /** The member model, whose credit lock first runs `before` (another admin's write, committed). */
    function lockAfter(before: () => Promise<unknown>) {
      return {
        findOne: (...args: unknown[]) => (userModel as any).findOne(...args),
        findOneAndUpdate: (...args: unknown[]) => {
          const lock = (userModel as any).findOneAndUpdate(...args);
          return {
            lean: () => ({
              exec: async () => {
                await before();
                return lock.lean().exec();
              },
            }),
          };
        },
      };
    }

    it('a later row is kept with one reward.scheduled row and no wallet line; the same list again replays it as scheduled, before and after it paid', async () => {
      const a = await member();
      const payAtMs = NOW.getTime() + 10 * MINUTE;
      const rows = [row(a, { pay_at: at(payAtMs) })];

      const first = await list.give(rows, ACTOR, HQ_ACCESS, NOW);

      expect(first.results[0]).toMatchObject({
        outcome: 'scheduled',
        pay_at: at(payAtMs),
        replayed: false,
      });
      const id = String(first.results[0].scheduled_id);
      expect(await payoutOf(id)).toMatchObject({
        status: 'scheduled',
        attempts: 0,
      });
      expect(await ledgerMinor(a)).toBe(0);
      expect(
        await count('admin_activity_events', {
          action: 'reward.scheduled',
          entity_id: id,
        }),
      ).toBe(1);
      const indexes = await connection
        .collection('scheduled_rewards')
        .indexes();
      expect(indexes.map((index) => index.name)).toEqual(
        expect.arrayContaining([
          'uniq_scheduled_reward_user_key',
          'scheduled_reward_due',
          // #5484 review: the reward key release reads later payouts by key.
          'scheduled_reward_idempotency_key',
        ]),
      );

      const again = await list.give(rows, ACTOR, HQ_ACCESS, NOW);
      expect(again.results[0]).toEqual({ ...first.results[0], replayed: true });

      await payout.payDue(new Date(payAtMs));
      const afterPaid = await list.give(
        rows,
        ACTOR,
        HQ_ACCESS,
        new Date(payAtMs + 60 * MINUTE),
      );

      expect(afterPaid.results[0]).toEqual({
        ...first.results[0],
        replayed: true,
      });
      expect(await payoutOf(id)).toMatchObject({ status: 'paid' });
      expect(await ledgerMinor(a)).toBe(50_000);
      expect(await count('scheduled_rewards', { user_id: oid(a) })).toBe(1);
    });

    it('two identical lists at once keep each later row once', async () => {
      const a = await member();
      const b = await member();
      const rows = [
        row(a, { pay_at: at(NOW.getTime() + 10 * MINUTE) }),
        row(b, { pay_at: at(NOW.getTime() + 20 * MINUTE) }),
      ];

      const [one, two] = await Promise.all([
        list.give(rows, ACTOR, HQ_ACCESS, NOW),
        list.give(rows, ACTOR, HQ_ACCESS, NOW),
      ]);

      for (const index of [0, 1]) {
        expect(one.results[index].outcome).toBe('scheduled');
        expect(two.results[index].outcome).toBe('scheduled');
        expect(one.results[index].scheduled_id).toBe(
          two.results[index].scheduled_id,
        );
        expect(
          [one.results[index].replayed, two.results[index].replayed].sort(),
        ).toEqual([false, true]);
      }
      expect(
        await count('scheduled_rewards', {
          user_id: { $in: [oid(a), oid(b)] },
        }),
      ).toBe(2);
      expect(
        await count('admin_activity_events', {
          action: 'reward.scheduled',
          entity_id: {
            $in: one.results.map((result) => String(result.scheduled_id)),
          },
        }),
      ).toBe(2);
    });

    it('nothing pays before its pay_at; at its time it pays once through the reward record, with scheduled_id, pay_at and late, and balance before plus paid equals after', async () => {
      const a = await member();
      const payAtMs = NOW.getTime() + 10 * MINUTE;
      const first = await list.give(
        [row(a, { amount: '123.45', pay_at: at(payAtMs) })],
        ACTOR,
        HQ_ACCESS,
        NOW,
      );
      const id = String(first.results[0].scheduled_id);
      const before = await ledgerMinor(a);

      await expect(payout.payDue(new Date(payAtMs - 1))).resolves.toEqual(
        NOTHING,
      );
      expect(await ledgerMinor(a)).toBe(before);

      await expect(
        payout.payDue(new Date(payAtMs + 2 * MINUTE)),
      ).resolves.toEqual({ ...NOTHING, paid: 1 });

      expect(await ledgerMinor(a)).toBe(before + 12_345);
      const kept = await payoutOf(id);
      expect(kept).toMatchObject({ status: 'paid', late: false, attempts: 1 });
      expect(kept?.lease_token).toBeUndefined();
      const record = await connection
        .collection('walletadjustments')
        .findOne({ _id: kept?.record_id });
      expect(record).toMatchObject({
        idempotency_key: kept?.idempotency_key,
        idempotency_effect_hash: kept?.idempotency_effect_hash,
        amount: 123.45,
        reward_kind: 'prize',
        admin_id: 'admin-7',
        admin_name: 'Admin A',
        late: false,
      });
      expect(String(record?.scheduled_id)).toBe(id);
      expect(record?.pay_at).toEqual(new Date(payAtMs));
      expect(
        await connection.collection('admin_activity_events').findOne({
          action: 'conversion.reward_granted',
          entity_id: String(record?._id),
        }),
      ).toMatchObject({
        actor_type: 'system',
        actor_id: 'system:reward-schedule',
      });

      await expect(
        payout.payDue(new Date(payAtMs + 3 * MINUTE)),
      ).resolves.toEqual(NOTHING);
      expect(await count('walletadjustments', { user_id: oid(a) })).toBe(1);
    });

    it('two workers at once pay a due payout once', async () => {
      const a = await member();
      const payAtMs = NOW.getTime() + 10 * MINUTE;
      await list.give([row(a, { pay_at: at(payAtMs) })], ACTOR, HQ_ACCESS, NOW);
      const due = new Date(payAtMs + MINUTE);

      const [one, two] = await Promise.all([
        payout.payDue(due),
        worker().payDue(due),
      ]);

      expect(one.paid + two.paid).toBe(1);
      expect(await count('walletadjustments', { user_id: oid(a) })).toBe(1);
      expect(await ledgerMinor(a)).toBe(50_000);
      expect(
        await count('admin_activity_events', {
          action: 'conversion.reward_granted',
          'metadata.user_id': a,
        }),
      ).toBe(1);
    });

    it('at its time a frozen wallet, a closed account, a merged account, a disabled account or a key another record holds is not given: no money, one row each, never tried again', async () => {
      const frozen = await member();
      const closed = await member();
      const merged = await member();
      const disabled = await member();
      const spent = await member();
      const payAtMs = NOW.getTime() + 10 * MINUTE;
      const first = await list.give(
        [
          row(frozen, { pay_at: at(payAtMs) }),
          row(closed, { pay_at: at(payAtMs) }),
          row(merged, { pay_at: at(payAtMs) }),
          row(disabled, { pay_at: at(payAtMs) }),
          row(spent, { key: 'm5-spent', pay_at: at(payAtMs) }),
        ],
        ACTOR,
        HQ_ACCESS,
        NOW,
      );
      const ids = first.results.map((result) => String(result.scheduled_id));
      const users = connection.collection('users');
      await users.updateOne(
        { _id: oid(frozen) },
        { $set: { wallet_frozen: true } },
      );
      await users.updateOne(
        { _id: oid(closed) },
        {
          $set: {
            deletion_scheduled_for: new Date('2026-12-01T00:00:00.000Z'),
          },
        },
      );
      await users.updateOne(
        { _id: oid(merged) },
        { $set: { merged_into_user_id: new Types.ObjectId() } },
      );
      // #5376: disabled after it was kept (the account can no longer sign in).
      await users.updateOne(
        { _id: oid(disabled) },
        { $set: { disabled: true } },
      );
      // A single give spends the key before the worker runs.
      await commitWalletAdjustment(
        {
          userModel: userModel as never,
          walletAdjustmentModel: adjustmentModel as never,
          connection,
          adminActivity: activity(),
        },
        {
          userId: spent,
          effect: {
            type: 'credit',
            amount: 10,
            currency: 'THB',
            reason: 'Given by hand',
            reward_kind: 'giveaway',
          },
          actor: ACTOR,
          idempotencyKey: 'm5-spent',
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

      await expect(payout.payDue(new Date(payAtMs + MINUTE))).resolves.toEqual({
        ...NOTHING,
        not_given: 5,
      });

      const codes: unknown[] = [];
      for (const id of ids) codes.push((await payoutOf(id))?.not_given_code);
      expect(codes).toEqual([
        'wallet_frozen',
        'account_closed',
        'account_closed',
        'account_disabled',
        'key_conflict',
      ]);
      for (const user of [frozen, closed, merged, disabled]) {
        expect(await ledgerMinor(user)).toBe(0);
      }
      expect(await ledgerMinor(spent)).toBe(1_000);
      expect(
        await count('admin_activity_events', {
          action: 'reward.schedule_not_given',
          entity_id: { $in: ids },
        }),
      ).toBe(5);

      await expect(
        payout.payDue(new Date(payAtMs + 2 * MINUTE)),
      ).resolves.toEqual(NOTHING);
    });

    it('a payout cancelled before its time never pays, and one cancelled after the worker took it is not paid', async () => {
      const a = await member();
      const b = await member();
      const payAtMs = NOW.getTime() + 10 * MINUTE;
      const first = await list.give(
        [row(a, { pay_at: at(payAtMs) }), row(b, { pay_at: at(payAtMs) })],
        ACTOR,
        HQ_ACCESS,
        NOW,
      );
      const [early, raced] = first.results.map((result) =>
        oid(String(result.scheduled_id)),
      );
      const scheduled = connection.collection('scheduled_rewards');
      // S2b's cancel, before the payout's time.
      await scheduled.updateOne(
        { _id: early },
        { $set: { status: 'cancelled' } },
      );
      // And one that commits after the worker took the payout, before its
      // credit locks the member.
      const racing = worker(
        lockAfter(() =>
          scheduled.updateOne(
            { _id: raced, status: 'scheduled' },
            { $set: { status: 'cancelled' } },
          ),
        ),
      );

      await expect(racing.payDue(new Date(payAtMs + MINUTE))).resolves.toEqual({
        ...NOTHING,
        skipped: 1,
      });

      expect(await scheduled.findOne({ _id: early })).toMatchObject({
        status: 'cancelled',
        attempts: 0,
      });
      expect(await scheduled.findOne({ _id: raced })).toMatchObject({
        status: 'cancelled',
        attempts: 1,
      });
      expect(await ledgerMinor(a)).toBe(0);
      expect(await ledgerMinor(b)).toBe(0);
      expect(
        await count('admin_activity_events', {
          action: {
            $in: ['conversion.reward_granted', 'reward.schedule_not_given'],
          },
          'metadata.user_id': { $in: [a, b] },
        }),
      ).toBe(0);
    });

    it('a payout that came due while the switch was off waits, then pays at the first tick back, marked late', async () => {
      const a = await member();
      const payAtMs = NOW.getTime() + 10 * MINUTE;
      const first = await list.give(
        [row(a, { pay_at: at(payAtMs) })],
        ACTOR,
        HQ_ACCESS,
        NOW,
      );
      const id = String(first.results[0].scheduled_id);

      delete process.env.REWARD_SCHEDULE_ENABLED;
      try {
        await expect(
          payout.payDue(new Date(payAtMs + MINUTE)),
        ).resolves.toEqual(NOTHING);
        expect(await payoutOf(id)).toMatchObject({
          status: 'scheduled',
          attempts: 0,
        });
      } finally {
        process.env.REWARD_SCHEDULE_ENABLED = '1';
      }

      await expect(
        payout.payDue(new Date(payAtMs + 30 * MINUTE)),
      ).resolves.toEqual({ ...NOTHING, paid: 1 });

      expect(await payoutOf(id)).toMatchObject({ status: 'paid', late: true });
      expect(
        await connection
          .collection('walletadjustments')
          .findOne({ user_id: oid(a) }),
      ).toMatchObject({ late: true });
      expect(await ledgerMinor(a)).toBe(50_000);
    });

    it('a payout another worker holds is left alone, and one whose holder died (its lease ran out) is paid once', async () => {
      const a = await member();
      const b = await member();
      const payAtMs = NOW.getTime() + 10 * MINUTE;
      await list.give(
        [row(a, { pay_at: at(payAtMs) }), row(b, { pay_at: at(payAtMs) })],
        ACTOR,
        HQ_ACCESS,
        NOW,
      );
      const due = new Date(payAtMs + MINUTE);
      const scheduled = connection.collection('scheduled_rewards');
      await scheduled.updateOne(
        { user_id: oid(a) },
        {
          $set: {
            lease_token: 'live-worker',
            lease_expires_at: new Date(due.getTime() + 30_000),
            attempts: 1,
          },
        },
      );
      await scheduled.updateOne(
        { user_id: oid(b) },
        {
          $set: {
            lease_token: 'dead-worker',
            lease_expires_at: new Date(due.getTime() - 1),
            attempts: 1,
          },
        },
      );

      await expect(payout.payDue(due)).resolves.toEqual({
        ...NOTHING,
        paid: 1,
      });

      expect(await scheduled.findOne({ user_id: oid(a) })).toMatchObject({
        status: 'scheduled',
        lease_token: 'live-worker',
        attempts: 1,
      });
      expect(await scheduled.findOne({ user_id: oid(b) })).toMatchObject({
        status: 'paid',
        attempts: 2,
      });
      expect(await ledgerMinor(a)).toBe(0);
      expect(await ledgerMinor(b)).toBe(50_000);
    });

    // #3504 S2b C0 (S2a review LOW-2(c)): a takeover in the middle of a credit.
    it("S2b C0 LOW-2(c): a second worker takes the payout over during the first worker's credit: the first worker credits nothing, and the payout pays once", async () => {
      const a = await member();
      const payAtMs = NOW.getTime() + 10 * MINUTE;
      const first = await list.give(
        [row(a, { pay_at: at(payAtMs) })],
        ACTOR,
        HQ_ACCESS,
        NOW,
      );
      const id = oid(String(first.results[0].scheduled_id));
      const due = new Date(payAtMs + MINUTE);
      const scheduled = connection.collection('scheduled_rewards');
      let tookOver = false;
      // Inside the first worker's member lock: its lease ran out and a second
      // worker claimed the payout (a new lease) before the first one's flip.
      const overtaken = worker(
        lockAfter(async () => {
          if (tookOver) return;
          tookOver = true;
          await scheduled.updateOne(
            { _id: id },
            {
              $set: {
                lease_token: 'second-worker',
                lease_expires_at: new Date(due.getTime() + 60_000),
              },
              $inc: { attempts: 1 },
            },
          );
        }),
      );

      await expect(overtaken.payDue(due)).resolves.toEqual({
        ...NOTHING,
        skipped: 1,
      });

      expect(await scheduled.findOne({ _id: id })).toMatchObject({
        status: 'scheduled',
        lease_token: 'second-worker',
        attempts: 2,
      });
      expect(await count('walletadjustments', { user_id: oid(a) })).toBe(0);

      // The second worker's lease runs out unpaid; the next tick pays it once.
      await scheduled.updateOne(
        { _id: id },
        { $set: { lease_expires_at: new Date(due.getTime() - 1) } },
      );
      await expect(
        payout.payDue(new Date(due.getTime() + MINUTE)),
      ).resolves.toEqual({ ...NOTHING, paid: 1 });
      expect(await count('walletadjustments', { user_id: oid(a) })).toBe(1);
      expect(await ledgerMinor(a)).toBe(50_000);
      expect(await scheduled.findOne({ _id: id })).toMatchObject({
        status: 'paid',
        attempts: 3,
      });
    });

    it("S2b C0 LOW-2(c): a second worker takes over and pays during the first worker's credit: one record, and the first worker is skipped", async () => {
      const a = await member();
      const payAtMs = NOW.getTime() + 10 * MINUTE;
      const first = await list.give(
        [row(a, { pay_at: at(payAtMs) })],
        ACTOR,
        HQ_ACCESS,
        NOW,
      );
      const id = oid(String(first.results[0].scheduled_id));
      const due = new Date(payAtMs + MINUTE);
      const scheduled = connection.collection('scheduled_rewards');
      let second: unknown;
      const overtaken = worker(
        lockAfter(async () => {
          if (second !== undefined) return;
          second = 'running';
          await scheduled.updateOne(
            { _id: id },
            { $set: { lease_expires_at: new Date(due.getTime() - 1) } },
          );
          second = await worker().payDue(due);
        }),
      );

      await expect(overtaken.payDue(due)).resolves.toEqual({
        ...NOTHING,
        skipped: 1,
      });

      expect(second).toEqual({ ...NOTHING, paid: 1 });
      expect(await count('walletadjustments', { user_id: oid(a) })).toBe(1);
      expect(await ledgerMinor(a)).toBe(50_000);
      expect(await scheduled.findOne({ _id: id })).toMatchObject({
        status: 'paid',
        attempts: 2,
      });
      expect(
        await count('admin_activity_events', {
          action: 'reward.schedule_not_given',
          entity_id: String(id),
        }),
      ).toBe(0);
    });

    // #3504 S2b: the cancel, the cancel racing the worker, and the list by
    // status, on the same replica set.
    const cancelService = (audit: unknown = activity()) =>
      new ScheduledRewardCancelService(
        new MongoScheduledRewardCancelAdapter(
          scheduledModel as never,
          userModel as never,
          connection as never,
          audit as never,
        ),
      );
    const keepOne = async (user: string, payAtMs: number) => {
      const kept = await list.give(
        [row(user, { pay_at: at(payAtMs) })],
        ACTOR,
        HQ_ACCESS,
        NOW,
      );
      return String(kept.results[0].scheduled_id);
    };
    const cancelRows = (id: string) =>
      count('admin_activity_events', {
        action: 'reward.schedule_cancelled',
        entity_id: id,
      });

    it('S2b: a payout cancelled before its time is stored cancelled with who and why, writes one reward.schedule_cancelled row and no money, never pays, and a second cancel is 409 REWARD_NOT_SCHEDULED', async () => {
      const a = await member({ username: 'cancel.a' });
      const payAtMs = NOW.getTime() + 10 * MINUTE;
      const id = await keepOne(a, payAtMs);

      const answer = await cancelService().cancel(
        id,
        '  Wrong amount  ',
        CANCEL_ACTOR,
        HQ_ACCESS,
        NOW,
      );

      expect(answer).toMatchObject({
        status: 'cancelled',
        scheduled_id: id,
        given_at: null,
        source: 'scheduled_reward',
        username: 'cancel.a',
        cancelled_by: 'Admin B',
        cancel_reason: 'Wrong amount',
      });
      expect(await payoutOf(id)).toMatchObject({
        status: 'cancelled',
        cancelled_at: NOW,
        cancelled_by: 'Admin B',
        cancelled_by_id: 'admin-9',
        cancel_reason: 'Wrong amount',
        attempts: 0,
      });
      expect(await cancelRows(id)).toBe(1);
      await expect(payout.payDue(new Date(payAtMs + MINUTE))).resolves.toEqual(
        NOTHING,
      );
      expect(await ledgerMinor(a)).toBe(0);
      await expect(
        cancelService().cancel(id, 'Again', CANCEL_ACTOR, HQ_ACCESS, NOW),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'REWARD_NOT_SCHEDULED' },
      });
      expect(await cancelRows(id)).toBe(1);
    });

    it('S2b: a cancel after the payout paid is 409 REWARD_ALREADY_PAID and changes nothing', async () => {
      const a = await member();
      const payAtMs = NOW.getTime() + 10 * MINUTE;
      const id = await keepOne(a, payAtMs);
      await payout.payDue(new Date(payAtMs + MINUTE));

      await expect(
        cancelService().cancel(id, 'Too late', CANCEL_ACTOR, HQ_ACCESS, NOW),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'REWARD_ALREADY_PAID' },
      });

      const kept = await payoutOf(id);
      expect(kept).toMatchObject({ status: 'paid' });
      expect(kept?.cancelled_at).toBeUndefined();
      expect(await ledgerMinor(a)).toBe(50_000);
      expect(await cancelRows(id)).toBe(0);
    });

    it('S2b: a payout that came due while the switch was off can be cancelled, and it never pays once the switch is back on', async () => {
      const a = await member();
      const payAtMs = NOW.getTime() + 10 * MINUTE;
      const id = await keepOne(a, payAtMs);

      delete process.env.REWARD_SCHEDULE_ENABLED;
      try {
        await expect(
          payout.payDue(new Date(payAtMs + MINUTE)),
        ).resolves.toEqual(NOTHING);
        await expect(
          cancelService().cancel(
            id,
            'Not owed',
            CANCEL_ACTOR,
            HQ_ACCESS,
            new Date(payAtMs + 2 * MINUTE),
          ),
        ).resolves.toMatchObject({ status: 'cancelled' });
      } finally {
        process.env.REWARD_SCHEDULE_ENABLED = '1';
      }

      await expect(
        payout.payDue(new Date(payAtMs + 30 * MINUTE)),
      ).resolves.toEqual(NOTHING);
      expect(await ledgerMinor(a)).toBe(0);
    });

    it('S2b: a cancel that commits after the worker took the payout, before its flip, wins: the worker is skipped and nothing is paid', async () => {
      const a = await member();
      const payAtMs = NOW.getTime() + 10 * MINUTE;
      const id = await keepOne(a, payAtMs);
      const due = new Date(payAtMs + MINUTE);
      let answer: unknown;
      const racing = worker(
        lockAfter(async () => {
          if (answer !== undefined) return;
          answer = await cancelService().cancel(
            id,
            'Wrong member',
            CANCEL_ACTOR,
            HQ_ACCESS,
            due,
          );
        }),
      );

      await expect(racing.payDue(due)).resolves.toEqual({
        ...NOTHING,
        skipped: 1,
      });

      expect(answer).toMatchObject({ status: 'cancelled' });
      expect(await payoutOf(id)).toMatchObject({
        status: 'cancelled',
        attempts: 1,
      });
      expect(await count('walletadjustments', { user_id: oid(a) })).toBe(0);
      expect(await ledgerMinor(a)).toBe(0);
    });

    it("S2b: a cancel that arrives while the worker's credit holds the payout waits for it and answers 409 REWARD_ALREADY_PAID", async () => {
      const a = await member();
      const payAtMs = NOW.getTime() + 10 * MINUTE;
      const id = await keepOne(a, payAtMs);
      const due = new Date(payAtMs + MINUTE);
      let lateCancel: Promise<unknown> | undefined;
      // The worker's credit has flipped the payout to paid and not committed
      // yet when the cancel starts.
      const holding = new ScheduledRewardPayoutService(
        new MongoScheduledRewardPayoutAdapter(
          scheduledModel as never,
          userModel as never,
          adjustmentModel as never,
          conversionModel as never,
          connection as never,
          {
            appendRequired: async (
              input: { action?: string },
              session: unknown,
            ) => {
              if (input.action === 'conversion.reward_granted' && !lateCancel) {
                lateCancel = cancelService()
                  .cancel(id, 'Sent twice', CANCEL_ACTOR, HQ_ACCESS, due)
                  .then(
                    () => 'cancelled',
                    (error: unknown) => error,
                  );
                await new Promise((resolve) => setTimeout(resolve, 100));
              }
              await activity().appendRequired(input as never, session as never);
            },
          } as never,
          releaseModel as never,
        ),
      );

      await expect(holding.payDue(due)).resolves.toEqual({
        ...NOTHING,
        paid: 1,
      });

      await expect(lateCancel).resolves.toMatchObject({
        status: 409,
        response: { code: 'REWARD_ALREADY_PAID' },
      });
      expect(await payoutOf(id)).toMatchObject({ status: 'paid' });
      expect(await ledgerMinor(a)).toBe(50_000);
      expect(await cancelRows(id)).toBe(0);
    });

    it('S2b: a worker flip that arrives while a cancel holds the payout waits for it: the cancel wins and the worker is skipped', async () => {
      const a = await member();
      const payAtMs = NOW.getTime() + 10 * MINUTE;
      const id = await keepOne(a, payAtMs);
      const due = new Date(payAtMs + MINUTE);
      let cancelled: Promise<unknown> | undefined;
      let wrote: () => void = () => undefined;
      const cancelWrote = new Promise<void>((resolve) => {
        wrote = resolve;
      });
      // The cancel has moved the payout and written its row, and not
      // committed yet, when the worker's credit reaches its flip.
      const holdingCancel = cancelService({
        appendRequired: async (input: unknown, session: unknown) => {
          await activity().appendRequired(input as never, session as never);
          wrote();
          await new Promise((resolve) => setTimeout(resolve, 100));
        },
      });
      const racing = worker(
        lockAfter(async () => {
          if (cancelled) return;
          cancelled = holdingCancel.cancel(
            id,
            'Wrong member',
            CANCEL_ACTOR,
            HQ_ACCESS,
            due,
          );
          await cancelWrote;
        }),
      );

      await expect(racing.payDue(due)).resolves.toEqual({
        ...NOTHING,
        skipped: 1,
      });

      await expect(cancelled).resolves.toMatchObject({ status: 'cancelled' });
      expect(await payoutOf(id)).toMatchObject({ status: 'cancelled' });
      expect(await count('walletadjustments', { user_id: oid(a) })).toBe(0);
      expect(await ledgerMinor(a)).toBe(0);
      expect(await cancelRows(id)).toBe(1);
    });

    it('S2b: a cancel racing the worker ends as exactly one of paid or cancelled, every round (20 rounds)', async () => {
      let paid = 0;
      let cancelled = 0;
      for (let round = 0; round < 20; round += 1) {
        const a = await member();
        const payAtMs = NOW.getTime() + 10 * MINUTE;
        const id = await keepOne(a, payAtMs);
        const due = new Date(payAtMs + MINUTE);

        const [tick, cancel] = await Promise.allSettled([
          worker().payDue(due),
          cancelService().cancel(
            id,
            `Round ${round}`,
            CANCEL_ACTOR,
            HQ_ACCESS,
            due,
          ),
        ]);

        expect(tick.status).toBe('fulfilled');
        const counts = (tick as PromiseFulfilledResult<typeof NOTHING>).value;
        const stored = await payoutOf(id);
        const records = await count('walletadjustments', { user_id: oid(a) });
        if (stored?.status === 'paid') {
          paid += 1;
          expect(counts.paid).toBe(1);
          expect(records).toBe(1);
          expect(await ledgerMinor(a)).toBe(50_000);
          expect(cancel).toMatchObject({
            status: 'rejected',
            reason: { status: 409, response: { code: 'REWARD_ALREADY_PAID' } },
          });
          expect(await cancelRows(id)).toBe(0);
        } else {
          cancelled += 1;
          expect(stored?.status).toBe('cancelled');
          expect(counts.paid).toBe(0);
          expect(records).toBe(0);
          expect(await ledgerMinor(a)).toBe(0);
          expect(cancel.status).toBe('fulfilled');
          expect(await cancelRows(id)).toBe(1);
        }
      }
      expect(paid + cancelled).toBe(20);
    });

    it('S2b: GET /admin/rewards by status on the replica set: a paid payout stays a given row with what paid it, scheduled is the next payout first, a cancelled one carries its words, from/to read pay_at, and a country admin sees only their markets', async () => {
      const a = await member({ username: 'status.a' });
      const t = NOW.getTime();
      const paidLater = await keepOne(a, t + 10 * MINUTE);
      const sooner = await keepOne(a, t + 20 * MINUTE);
      const laterStill = await keepOne(a, t + 30 * MINUTE);
      const toCancel = await keepOne(a, t + 40 * MINUTE);
      await payout.payDue(new Date(t + 16 * MINUTE));
      await cancelService().cancel(
        toCancel,
        'Sent twice',
        CANCEL_ACTOR,
        HQ_ACCESS,
        NOW,
      );
      const read = new RewardsService(
        new MongoRewardsReadAdapter(
          adjustmentModel as never,
          userModel as never,
        ),
        activity(),
      );

      const given = await read.listHistory({ user: a });
      expect(given.data).toEqual([
        expect.objectContaining({
          status: 'given',
          source: 'wallet_adjustment',
          scheduled_id: paidLater,
          pay_at: at(t + 10 * MINUTE),
          late: true,
          amount: 500,
          username: 'status.a',
        }),
      ]);

      const scheduled = await read.listHistory({
        user: a,
        status: 'scheduled',
      });
      expect(scheduled.data.map((r) => r.scheduled_id)).toEqual([
        sooner,
        laterStill,
      ]);
      expect(scheduled.data[0]).toMatchObject({
        given_at: null,
        source: 'scheduled_reward',
        given_by: 'Admin A',
        amount: 500,
        currency: 'THB',
        status: 'scheduled',
      });

      const cancelledRows = await read.listHistory({
        user: a,
        status: 'cancelled',
      });
      expect(cancelledRows.data).toEqual([
        expect.objectContaining({
          scheduled_id: toCancel,
          status: 'cancelled',
          cancelled_at: NOW.toISOString(),
          cancelled_by: 'Admin B',
          cancel_reason: 'Sent twice',
        }),
      ]);

      const every = await read.listHistory({ user: a, status: 'all' });
      expect(every.meta.total).toBe(4);
      expect(
        every.data
          .filter((r) => r.source === 'scheduled_reward')
          .map((r) => r.scheduled_id),
      ).toEqual([toCancel, laterStill, sooner]);

      const inWindow = await read.listHistory({
        user: a,
        status: 'scheduled',
        from: at(t + 25 * MINUTE),
        to: at(t + 35 * MINUTE),
      });
      expect(inWindow.data.map((r) => r.scheduled_id)).toEqual([laterStill]);

      const TH: AdminGeoAccess = {
        scope: { kind: 'country', countryCodes: ['TH'] },
        countrySet: ['TH'],
      };
      const VN: AdminGeoAccess = {
        scope: { kind: 'country', countryCodes: ['VN'] },
        countrySet: ['VN'],
      };
      await expect(
        read.listHistory({ status: 'scheduled', q: 'status.a' }, TH),
      ).resolves.toMatchObject({ meta: { total: 2 } });
      await expect(
        read.listHistory({ status: 'scheduled', q: 'status.a' }, VN),
      ).resolves.toMatchObject({ data: [], meta: { total: 0 } });
    });
  },
);
