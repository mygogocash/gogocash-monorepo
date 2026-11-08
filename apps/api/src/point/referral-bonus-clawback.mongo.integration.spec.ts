import { randomUUID } from 'node:crypto';

import mongoose, { type Connection, Types } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { buildWithdrawableUserConversionsFilter } from 'src/withdraw/conversion-user-id.util';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { migrateMoneyCollectionIndexes } from 'src/withdraw/schemas/money-collection-index.migration';
import { signedWalletAdjustment } from 'src/withdraw/withdraw-wallet-ledger';
import { buildReferralBonusClawbackNotifyHook } from 'src/notification/reward-notify.hooks';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from 'src/notification/schemas/notification-delivery.schema';

import {
  clawBackReferralBonuses,
  type ReferralBonusClawbackMode,
  type ReferralBonusClawbackNotifyHook,
} from './referral-bonus-clawback';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from './schemas/referral-payout.schema';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;
const INVITER = new Types.ObjectId();
const FRIEND = new Types.ObjectId();
const NIGHT_1 = new Date('2026-11-02T17:00:05.000Z');
const NIGHT_2 = new Date('2026-11-03T17:00:05.000Z');
const friendKey = (id: number) =>
  `legacy:purchase:conversion:involve:default:${id}`;
const bonusKey = (id: number) => `referral:bonus:v1:source:${friendKey(id)}`;

/**
 * 18B (#4812) on a real MongoDB: the strict schemas keep every field the step
 * writes, its `$not`/`$type` filters read as the unit fake says, the unique line
 * key holds two overlapping runs to one debit, and the inviter's balance and the
 * friend's ten move as decided. Runs only with MONGO_TEST_URI set; CI does not.
 */
describeWithMongo(
  'referral bonus clawback real-Mongo acceptance (#4812)',
  () => {
    let connection: Connection;
    let conversions: mongoose.Model<Conversion>;
    let payouts: mongoose.Model<ReferralPayout>;
    let adjustments: mongoose.Model<WalletAdjustment>;
    let deliveries: mongoose.Model<NotificationDelivery>;
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(mongoTestUri as string, {
          dbName: `gogocash_referral_clawback_${randomUUID().replaceAll('-', '')}`,
        })
        .asPromise();
      conversions = connection.model(Conversion.name, ConversionSchema);
      payouts = connection.model(ReferralPayout.name, ReferralPayoutSchema);
      adjustments = connection.model(
        WalletAdjustment.name,
        WalletAdjustmentSchema,
      );
      await conversions.init();
      await payouts.init();
      await adjustments.init(); // builds uniq_wallet_adjustment_user_command
      deliveries = connection.model(
        NotificationDelivery.name,
        NotificationDeliverySchema,
      );
      await deliveries.init(); // builds uniq_notification_delivery_idempotency_key
      await migrateMoneyCollectionIndexes(connection.db as never, {
        apply: true,
      });
    }, 30_000);
    afterAll(async () => {
      if (!connection) return;
      await connection.dropDatabase();
      await connection.close();
    });
    beforeEach(async () => {
      await Promise.all([
        conversions.deleteMany({}),
        payouts.deleteMany({}),
        adjustments.deleteMany({}),
        deliveries.deleteMany({}),
      ]);
    });

    /** The friend's order, its paid bonus and the payout row; returns the bonus _id. */
    async function seed(): Promise<Types.ObjectId> {
      await conversions.collection.insertOne({
        conversion_id: 701,
        source: 'involve',
        user_id: FRIEND,
        aff_sub1: `user_id:${FRIEND.toString()}`,
        offer_name: 'Partner shop',
        conversion_status: 'approved',
        payout: 100,
        currency: 'THB',
        datetime_conversion: new Date('2026-10-20T03:00:00.000Z'),
        legacy_point_payout_key: friendKey(701),
      });
      const minted = await conversions.collection.insertOne({
        conversion_id: -701,
        offer_name: 'referral_bonus_conversion',
        source: 'involve',
        user_id: INVITER,
        aff_sub1: `user_id:${INVITER.toString()}`,
        conversion_status: 'approved',
        payout: 10.5,
        currency: 'THB',
        datetime_conversion: new Date('2026-10-29T03:00:00.000Z'),
        referral_bonus_payout_key: bonusKey(701),
        referral_bonus_source_conversion_id: 701,
      });
      await payouts.collection.insertOne({
        referrer_id: INVITER,
        referee_id: FRIEND,
        source_conversion_id: 701,
        source_payout_key: friendKey(701),
        source_amount: 100,
        percent: 15,
        bonus_amount: 10.5,
        idempotency_key: bonusKey(701),
        createdAt: new Date('2026-10-29T03:00:00.000Z'),
      });
      return minted.insertedId;
    }
    const friendSays = (update: Record<string, unknown>) =>
      conversions.collection.updateOne(
        { conversion_id: 701, legacy_point_payout_key: friendKey(701) },
        update,
      );
    const run = (
      mode: ReferralBonusClawbackMode,
      now: Date,
      notify?: ReferralBonusClawbackNotifyHook,
      batchSize?: number,
    ) =>
      clawBackReferralBonuses(
        {
          conversionModel: conversions as never,
          referralPayoutModel: payouts as never,
          walletAdjustmentModel: adjustments as never,
          logger,
          notify,
        },
        { mode, now, batchSize },
      );
    /**
     * The notification ledger's email claim on its real schema: the dispatcher
     * inserts `<event>:email:<occurrence>` before it sends, and the unique index
     * refuses a second claim (notification.service.ts).
     */
    const ledgerDispatch = () =>
      jest.fn(
        async (input: {
          userId: string;
          event: string;
          occurrenceId: string;
          vars?: unknown;
        }) => {
          try {
            await deliveries.create({
              user_id: new Types.ObjectId(input.userId),
              event_key: input.event,
              channel: 'email',
              idempotency_key: `${input.event}:email:${input.occurrenceId}`,
            });
            return { status: 'sent' };
          } catch (error) {
            if ((error as { code?: unknown }).code === 11000)
              return { status: 'duplicate' };
            throw error;
          }
        },
      );
    /** The inviter's withdrawable before its clamp: approved rows plus every signed line. */
    async function inviterBalance(): Promise<number> {
      const rows = await conversions
        .find(
          buildWithdrawableUserConversionsFilter(INVITER, null, false) as never,
        )
        .lean();
      const lines = await adjustments.find({ user_id: INVITER }).lean();
      return [
        ...rows.map((row) => Number(row.payout)),
        ...lines.map((doc) => signedWalletAdjustment(doc).amount),
      ].reduce((a, b) => a + b, 0);
    }
    const tenCount = () =>
      payouts.countDocuments({ referee_id: FRIEND, voided_at: null });

    it('M1 a final rejection > one debit with its 18B fields kept, the marker kept and marked final, the slot freed, balance 0; a second run and a re-approval add nothing', async () => {
      const bonusId = await seed();
      await friendSays({
        $set: { conversion_status: 'rejected', partner_status: 'rejected' },
      });
      expect(await run('apply', NIGHT_1)).toMatchObject({
        tookBack: 1,
        slotsFreed: 1,
        failed: 0,
        skipped: 0,
      });
      const lines = await adjustments.find({}).lean();
      expect(lines).toHaveLength(1);
      expect(lines[0].partner_reversal).toMatchObject({
        kind: 'take_back',
        subject: 'referral_bonus',
        episode: 1,
        conversion_id: '701',
        brand: 'Referral bonus',
      });
      expect(
        String(lines[0].partner_reversal?.bonus_conversion_object_id),
      ).toBe(String(bonusId));
      expect(await conversions.findById(bonusId).lean()).toMatchObject({
        conversion_status: 'approved',
        referral_bonus_reversal_open_at: NIGHT_1,
        referral_bonus_reversal_count: 1,
        referral_bonus_reversal_final_at: NIGHT_1,
      });
      expect(lines[0].partner_reversal?.final).toBe(true);
      expect([await tenCount(), await inviterBalance()]).toEqual([0, 0]);
      await run('apply', NIGHT_2);
      expect(await adjustments.countDocuments({})).toBe(1);
      // #4812: a final rejection has no restore, even when the partner's
      // re-read approves the order again.
      await friendSays({
        $set: { conversion_status: 'approved', partner_status: 'approved' },
      });
      expect(await run('restores-only', NIGHT_2)).toMatchObject({
        scanned: 0,
        restored: 0,
      });
      expect(await adjustments.countDocuments({})).toBe(1);
      expect([await tenCount(), await inviterBalance()]).toEqual([0, 0]);
    });

    it('M2 an open partner reversal, then its restore > debit with the slot kept, then one credit with the switch off and the marker removed', async () => {
      const bonusId = await seed();
      await friendSays({
        $set: { partner_reversal_open_at: NIGHT_1, partner_reversal_count: 1 },
      });
      expect(await run('apply', NIGHT_1)).toMatchObject({
        tookBack: 1,
        slotsFreed: 0,
      });
      await friendSays({ $unset: { partner_reversal_open_at: '' } });
      expect(await run('restores-only', NIGHT_2)).toMatchObject({
        restored: 1,
        failed: 0,
      });
      expect(
        await adjustments.findOne({ type: 'credit' }).lean(),
      ).toMatchObject({
        amount: 10.5,
        currency: 'THB',
        idempotency_key: `referral-bonus-reversal:${String(bonusId)}:1:restore`,
      });
      const bonus = await conversions.findById(bonusId).lean();
      expect([
        bonus?.referral_bonus_reversal_open_at,
        bonus?.referral_bonus_reversal_count,
      ]).toEqual([undefined, 1]);
      expect([await tenCount(), await inviterBalance()]).toEqual([1, 10.5]);
    });

    it('M3 two overlapping runs > exactly one debit, one winner, and one notice keyed by the stored line', async () => {
      await seed();
      await friendSays({ $set: { conversion_status: 'rejected' } });
      const dispatch = ledgerDispatch();
      const notify = buildReferralBonusClawbackNotifyHook({
        dispatch,
      } as never);
      const [first, second] = await Promise.all([
        run('apply', NIGHT_1, notify),
        run('apply', NIGHT_1, notify),
      ]);
      expect([
        first.tookBack + second.tookBack,
        first.failed + second.failed,
      ]).toEqual([1, 0]);
      expect([await adjustments.countDocuments({}), await tenCount()]).toEqual([
        1, 0,
      ]);
      // The run that wrote the line tells the inviter whatever its marker write
      // says; a run that finishes from the line repeats it under the same key,
      // and the ledger keeps one claim.
      const [stored] = await adjustments.find({}).lean();
      expect(dispatch).toHaveBeenCalled();
      expect(
        new Set(dispatch.mock.calls.map(([input]) => input.occurrenceId)),
      ).toEqual(new Set([stored.idempotency_key]));
      expect(
        (await deliveries.find({}).lean()).map((row) => row.idempotency_key),
      ).toEqual([`referral.bonus_taken_back:email:${stored.idempotency_key}`]);
    });

    it('M4 a take-back line a crashed run left without its notice > the next run sends it once under the line key; finishing it again adds no claim', async () => {
      const bonusId = await seed();
      await friendSays({ $set: { conversion_status: 'rejected' } });
      await run('apply', NIGHT_1);
      // The crash came after the line and before the marker: no notice went out.
      const crash = {
        $unset: {
          referral_bonus_reversal_open_at: '',
          referral_bonus_reversal_count: '',
          referral_bonus_reversal_final_at: '',
        },
      };
      await conversions.collection.updateOne({ _id: bonusId }, crash);
      const dispatch = ledgerDispatch();
      const notify = buildReferralBonusClawbackNotifyHook({
        dispatch,
      } as never);
      expect(await run('apply', NIGHT_2, notify)).toMatchObject({
        tookBack: 1,
        failed: 0,
      });
      // The friend's conversion id comes from the line as read, so this also
      // pins the lines read projecting it.
      const [stored] = await adjustments.find({}).lean();
      expect(
        dispatch.mock.calls.map(([input]) => [
          input.event,
          input.occurrenceId,
          input.vars,
        ]),
      ).toEqual([
        [
          'referral.bonus_taken_back',
          stored.idempotency_key,
          { amount: '10.50', currency: 'THB', reference: '701' },
        ],
      ]);
      await conversions.collection.updateOne({ _id: bonusId }, crash);
      expect(await run('apply', NIGHT_2, notify)).toMatchObject({
        tookBack: 1,
        failed: 0,
      });
      expect(dispatch).toHaveBeenCalledTimes(2);
      expect(
        (await deliveries.find({}).lean()).map((row) => row.idempotency_key),
      ).toEqual([`referral.bonus_taken_back:email:${stored.idempotency_key}`]);
    });

    // #5862 R-L3: the take-back pass reads candidates only, through the real
    // $lookup on conversion_id, so paid bonuses on approved orders no longer
    // fill the page cap ahead of a newer bonus on a rejected order.
    it('M5 sixty paid bonuses on approved orders and a newer one on a rejected order, one per page > only the candidate is read and taken back, not capped', async () => {
      const bonusId = await seed();
      await conversions.collection.updateOne(
        { _id: bonusId },
        { $set: { datetime_conversion: new Date('2026-10-30T03:00:00.000Z') } },
      );
      await friendSays({ $set: { conversion_status: 'rejected' } });
      for (let i = 0; i < 60; i += 1) {
        const id = 3000 + i;
        await conversions.collection.insertMany([
          {
            conversion_id: id,
            source: 'involve',
            user_id: FRIEND,
            offer_name: 'Partner shop',
            conversion_status: 'approved',
            payout: 100,
            currency: 'THB',
            datetime_conversion: new Date('2026-10-20T03:00:00.000Z'),
            legacy_point_payout_key: friendKey(id),
          },
          {
            conversion_id: -id,
            offer_name: 'referral_bonus_conversion',
            source: 'involve',
            user_id: INVITER,
            conversion_status: 'approved',
            payout: 10.5,
            currency: 'THB',
            datetime_conversion: new Date(Date.UTC(2026, 9, 21, 0, i)),
            referral_bonus_payout_key: bonusKey(id),
            referral_bonus_source_conversion_id: id,
          },
        ]);
      }

      expect(await run('apply', NIGHT_1, undefined, 1)).toMatchObject({
        scanned: 1,
        tookBack: 1,
        slotsFreed: 1,
        capped: false,
        failed: 0,
      });
      expect(
        (await adjustments.find({}).lean()).map((doc) => doc.idempotency_key),
      ).toEqual([`referral-bonus-reversal:${String(bonusId)}:1:take_back`]);
    });

    // #5862 R-L3: a take-back line a crash left unmarked, whose friend order
    // was confirmed again before the next run, is no longer a candidate; it is
    // found from the line, marked, and then given back, so the inviter ends
    // even.
    it('M6 a take-back line left unmarked, then the order restored > the next run marks it from the line and the run after gives it back', async () => {
      const bonusId = await seed();
      await friendSays({
        $set: { partner_reversal_open_at: NIGHT_1, partner_reversal_count: 1 },
      });
      await run('apply', NIGHT_1);
      await conversions.collection.updateOne(
        { _id: bonusId },
        {
          $unset: {
            referral_bonus_reversal_open_at: '',
            referral_bonus_reversal_count: '',
          },
        },
      );
      await friendSays({ $unset: { partner_reversal_open_at: '' } });

      expect(await run('restores-only', NIGHT_2)).toMatchObject({
        scanned: 1,
        tookBack: 1,
        failed: 0,
      });
      expect(await run('restores-only', NIGHT_2)).toMatchObject({
        restored: 1,
        failed: 0,
      });
      expect([await tenCount(), await inviterBalance()]).toEqual([1, 10.5]);
    });
  },
);
