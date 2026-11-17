import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { type Connection, Types } from 'mongoose';

import {
  UserAdmin,
  UserAdminSchema,
} from 'src/admin/user-admin/schemas/user-admin.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MongoAlertDigestsAdapter } from './alert-digests.mongo.adapter';
import { OnHoldConversionDigestService } from './on-hold-conversion-digest.service';
import { OpsAlertRecipientsService } from './ops-alert-recipients.service';
import { OverdueConfirmationService } from './overdue-confirmation.service';
import { OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV } from './partner-order-notice';
import { WithdrawSlaReminderService } from './withdraw-sla-reminder.service';

/**
 * The driver commands the on-hold digest, the overdue-confirmation digests, the
 * withdrawal SLA reminder and the alert recipients' lookup send (#6401 Part 9).
 * The recording was taken on the code before the move, and the same steps run
 * on the code behind the port. Every command is kept whole, in the key order
 * the driver sent it: `$db`, `lsid`, `$clusterTime` and `txnNumber` are the only
 * fields dropped. The harness in `recorded-service-call.ts` keeps neither the
 * options nor the key order, so it cannot show that a sort, a limit or a
 * projection survived the move.
 *
 * Each value is compared as the JSON text of the command, so a changed key
 * order fails too. Dates are written as `{ "$date": ... }`, an ObjectId as
 * `{ "$oid": ... }` (so an id sent as text is not read as an id sent as an
 * ObjectId) and a pattern as `{ "$regex": ..., "$flags": ... }` (JSON would
 * print it as `{}`). A find sort comes out of its Map first, or it would be
 * pinned as `{}`. None of the four services writes a row, so a write command
 * of any kind on these collections fails the step. Every step is given its
 * clock, so nothing here reads the time of the run.
 */
const EXPECTED = JSON.parse(
  readFileSync(path.join(__dirname, 'ops-alert-part9.commands.json'), 'utf8'),
) as Record<string, unknown[]>;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const TOUCHED = new Set(['conversions', 'offers', 'withdraws', 'useradmins']);
const READ_COMMANDS = new Set(['find', 'aggregate', 'count']);
const WRITE_COMMANDS = new Set([
  'insert',
  'update',
  'delete',
  'findAndModify',
  'createIndexes',
  'create',
  'drop',
]);
const DROPPED_FIELDS = new Set(['$db', 'lsid', '$clusterTime', 'txnNumber']);

const DAY_MS = 24 * 60 * 60 * 1000;
/** 06:00 on Tuesday 17 Nov 2026 in Bangkok. */
const NOW = new Date('2026-11-16T23:00:00.000Z');
const ago = (days: number): Date => new Date(NOW.getTime() - days * DAY_MS);

const oid = (n: number) =>
  new Types.ObjectId(`6551d0000000000000000${String(n).padStart(3, '0')}`);

type Row = Record<string, unknown>;

/** The command as it went out, minus the fields that change on every run. */
function commandText(command: Record<string, unknown>): string {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(command)) {
    if (DROPPED_FIELDS.has(key)) continue;
    kept[key] = value instanceof Map ? Object.fromEntries(value) : value;
  }
  return JSON.stringify(kept, function (this: unknown, key, value: unknown) {
    const raw = (this as Record<string, unknown>)[key];
    if (raw instanceof Date) return { $date: raw.toISOString() };
    if (raw instanceof Map) return Object.fromEntries(raw);
    // A pattern is `{}` in JSON, so a changed pattern would go unseen.
    if (raw instanceof RegExp) return { $regex: raw.source, $flags: raw.flags };
    if ((raw as { _bsontype?: string } | null)?._bsontype === 'ObjectId') {
      return { $oid: String(raw) };
    }
    return value;
  });
}

describeLocalMongo(
  'the digests and the recipients lookup send the commands they sent before the move (#6401)',
  () => {
    jest.setTimeout(60_000);
    let connection: Connection;
    const seen: Array<{ name: string; text: string }> = [];
    const saved: Record<string, string | undefined> = {};

    beforeAll(async () => {
      saved[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] =
        process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV];
      for (const level of ['log', 'warn', 'error', 'debug', 'verbose']) {
        jest
          .spyOn(Logger.prototype, level as 'log')
          .mockImplementation(() => undefined);
      }
      const database = `ops_alert_part9_commands_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      connection.getClient().on('commandStarted', (event) => {
        const command = event.command as Record<string, unknown>;
        const collection = command[event.commandName];
        if (
          (READ_COMMANDS.has(event.commandName) ||
            WRITE_COMMANDS.has(event.commandName)) &&
          typeof collection === 'string' &&
          TOUCHED.has(collection)
        ) {
          seen.push({ name: event.commandName, text: commandText(command) });
        }
      });
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    /** The commands of one step, as JSON text in the order they were sent, and no write. */
    const take = (name: string): void => {
      const sent = seen.splice(0);
      expect(sent.filter((each) => WRITE_COMMANDS.has(each.name))).toEqual([]);
      const actual = sent.map((each) => each.text);
      const expected = (EXPECTED[name] ?? []).map((c) => JSON.stringify(c));
      expect(actual).toEqual(expected);
    };

    const conversions = () => connection.collection('conversions');
    const offers = () => connection.collection('offers');
    const withdraws = () => connection.collection('withdraws');
    const admins = () => connection.collection('useradmins');

    /** The four services over the connection: the one place the move edits. */
    function build() {
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      const conversionModel = connection.model(
        Conversion.name,
        ConversionSchema,
      );
      const offerModel = connection.model(Offer.name, OfferSchema);
      const withdrawModel = connection.model(Withdraw.name, WithdrawSchema);
      const adminModel = connection.model(UserAdmin.name, UserAdminSchema);
      const digests = new MongoAlertDigestsAdapter(
        conversionModel as never,
        offerModel as never,
        withdrawModel as never,
        adminModel as never,
      );
      return {
        dispatch,
        onHold: new OnHoldConversionDigestService(digests, {
          dispatch,
        } as never),
        overdue: new OverdueConfirmationService(digests, {
          dispatch,
        } as never),
        sla: new WithdrawSlaReminderService(digests, {
          dispatch,
        } as never),
        recipients: new OpsAlertRecipientsService(digests),
      };
    }

    beforeEach(async () => {
      seen.length = 0;
      for (const name of TOUCHED) {
        await connection
          .collection(name)
          .deleteMany({})
          .catch(() => undefined);
      }
      seen.length = 0;
    });

    it("sends today's commands for the on-hold digest", async () => {
      const { onHold, dispatch } = build();

      await expect(onHold.sweepAndAlert(NOW)).resolves.toEqual({
        listed: 0,
        status: 'noop',
      });
      take('onHoldQuiet');

      const conv = (n: number, over: Row = {}): Row => ({
        _id: oid(n),
        conversion_id: 8842000 + n,
        offer_name: `Shopee TH ${n}`,
        source: 'involve',
        user_id: oid(900 + n),
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
        datetime_conversion: ago(n),
        ...over,
      });
      await conversions().insertMany([
        conv(1),
        conv(2),
        conv(3, { flag_reason: 'activation_mismatch' }),
        conv(4, { conversion_status: 'pending' }),
        conv(5, { datetime_conversion: ago(9) }),
      ] as never);
      seen.length = 0;
      await expect(onHold.sweepAndAlert(NOW)).resolves.toEqual({
        listed: 3,
        status: 'sent',
      });
      take('onHoldSent');

      dispatch.mockResolvedValueOnce({ status: 'failed' });
      await expect(onHold.sweepAndAlert(NOW)).resolves.toEqual({
        listed: 0,
        status: 'failed',
      });
      take('onHoldFailed');
    });

    it("sends today's commands for the overdue pending orders", async () => {
      const { overdue } = build();
      process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '0';
      await expect(overdue.sweepAndAlert(NOW)).resolves.toEqual({
        listed: 0,
        status: 'disabled',
      });
      take('overdueDisabled');

      process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '1';
      await expect(overdue.sweepAndAlert(NOW)).resolves.toEqual({
        listed: 0,
        status: 'noop',
      });
      take('overdueQuiet');

      await offers().insertMany([
        {
          _id: oid(50),
          offer_id: 10,
          offer_name: 'Shopee TH - CPS',
          tracking_mode: 'manual',
          tracking_days: 30,
          confirm_mode: 'manual',
          confirm_days: 30,
        },
        {
          _id: oid(51),
          offer_id: 10,
          offer_name: 'Shopee VN - CPS',
          offer_name_display: 'Shopee Vietnam',
          tracking_mode: 'manual',
          tracking_days: 45,
          confirm_mode: 'manual',
          confirm_days: 30,
        },
        {
          _id: oid(52),
          offer_id: 20,
          offer_name: 'Quick Shop',
          flow_type: 'two_step',
          confirm_mode: 'manual',
          confirm_days: 7,
        },
        {
          _id: oid(53),
          offer_id: 30,
          offer_name: 'Not Pending Shop',
        },
      ] as never);
      const conv = (n: number, over: Row = {}): Row => ({
        _id: oid(n),
        conversion_id: 7000 + n,
        offer_id: 10,
        offer_name: 'Shopee TH - CPS',
        source: 'involve',
        user_id: oid(900 + n),
        conversion_status: 'pending',
        datetime_conversion: ago(100),
        ...over,
      });
      await conversions().insertMany([
        conv(1),
        conv(2, { offer_id: 20, offer_name: 'Quick Shop', source: 'optimise' }),
        conv(3, { offer_id: 99, offer_name: 'Gone Shop', source: undefined }),
        conv(4, { offer_name: 'referral_bonus_conversion' }),
        conv(5, { datetime_conversion: ago(0.5) }),
        conv(6, { conversion_status: 'approved' }),
        conv(7, { datetime_conversion: '2026-01-01' }),
        conv(8, { offer_id: 30, datetime_conversion: ago(3) }),
      ] as never);
      seen.length = 0;
      await expect(overdue.sweepAndAlert(NOW)).resolves.toEqual({
        listed: 3,
        status: 'sent',
      });
      take('overdueSent');

      // Every pending order is still inside its shop's window.
      await conversions().deleteMany({});
      await conversions().insertMany([
        conv(11, { datetime_conversion: ago(2) }),
        conv(12, { offer_id: 20, datetime_conversion: ago(2) }),
      ] as never);
      seen.length = 0;
      await expect(overdue.sweepAndAlert(NOW)).resolves.toEqual({
        listed: 0,
        status: 'noop',
      });
      take('overdueInWindow');
    });

    it("sends today's commands for the unpaid approved orders", async () => {
      const { overdue, dispatch } = build();
      process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '0';
      await expect(overdue.sweepPaymentOverdue(NOW)).resolves.toEqual({
        listed: 0,
        status: 'disabled',
      });
      take('paymentDisabled');

      process.env[OVERDUE_CONFIRMATION_ALERT_ENABLED_ENV] = '1';
      await expect(overdue.sweepPaymentOverdue(NOW)).resolves.toEqual({
        listed: 0,
        status: 'noop',
      });
      take('paymentQuiet');

      const conv = (n: number, over: Row = {}): Row => ({
        _id: oid(n),
        conversion_id: 9000 + n,
        offer_id: 77,
        offer_name: 'Shopee TH - CPS',
        source: 'involve',
        conversion_status: 'approved',
        partner_status: 'approved',
        partner_approved_at: ago(90 - n),
        ...over,
      });
      await conversions().insertMany([
        conv(1),
        conv(2, { source: undefined, offer_id: 78, offer_name: '' }),
        conv(3, { partner_paid_at: ago(3) }),
        conv(4, { partner_status: 'paid' }),
        conv(5, { partner_reversal_open_at: ago(2) }),
        conv(6, { quest_synthetic_reward: true }),
        conv(7, { offer_name: 'reward_conversion_quest' }),
        conv(8, { source: 'optimise' }),
        conv(9, { conversion_id: 0 }),
        conv(10, { partner_approved_at: ago(10) }),
        conv(11, { conversion_status: 'pending' }),
      ] as never);
      seen.length = 0;
      await expect(overdue.sweepPaymentOverdue(NOW)).resolves.toEqual({
        listed: 2,
        status: 'sent',
      });
      take('paymentSent');

      dispatch.mockResolvedValueOnce({ status: 'failed' });
      await expect(overdue.sweepPaymentOverdue(NOW)).resolves.toEqual({
        listed: 2,
        status: 'failed',
      });
      take('paymentFailed');
    });

    it("sends today's commands for the withdrawal SLA reminder", async () => {
      const { sla } = build();

      await expect(sla.sweepAndAlert(NOW)).resolves.toEqual({
        alerted: 0,
        status: 'noop',
      });
      take('slaQuiet');

      const pending = (n: number, over: Row = {}): Row => ({
        _id: oid(n),
        user_id: oid(900 + n),
        status: 'pending',
        method: 'bank_transfer',
        currency: 'THB',
        amount_total: 500,
        withdraw_fee_final: 10,
        createdAt: ago(20 - n),
        ...over,
      });
      // Younger than two bank-open days: read, never emailed, so no companion read.
      await withdraws().insertMany([
        pending(1, { createdAt: new Date(NOW.getTime() - 60 * 60 * 1000) }),
      ] as never);
      seen.length = 0;
      await expect(sla.sweepAndAlert(NOW)).resolves.toEqual({
        alerted: 0,
        status: 'noop',
      });
      take('slaNotDue');

      await withdraws().deleteMany({});
      await withdraws().insertMany([
        pending(1),
        pending(2, { parent_withdraw_id: null }),
        pending(3, { status: 'awaiting_payout_details' }),
        pending(4, { method: 'crypto' }),
        pending(5, { parent_withdraw_id: oid(1) }),
        pending(6, { mycashback_voided_at: ago(2) }),
        pending(7, { createdAt: ago(1) }),
        {
          _id: oid(20),
          parent_withdraw_id: oid(1),
          amount_total: 40,
          status: 'pending',
          mycashback_voided_at: null,
        },
        {
          _id: oid(21),
          parent_withdraw_id: oid(2),
          amount_total: 25.5,
          status: 'pending',
        },
        {
          _id: oid(22),
          parent_withdraw_id: oid(1),
          amount_total: 99,
          status: 'pending',
          mycashback_voided_at: ago(5),
        },
      ] as never);
      seen.length = 0;
      await expect(sla.sweepAndAlert(NOW)).resolves.toEqual({
        alerted: 2,
        status: 'sent',
      });
      take('slaSent');
    });

    it("sends today's command for the alert recipients", async () => {
      const { recipients } = build();
      await admins().insertMany([
        { _id: oid(1), email: 'boss@gogocash.co', role: 'super_admin' },
        { _id: oid(2), email: 'api@gogocash.co', role: 'superadmin' },
        { _id: oid(3), email: 'ops@gogocash.co', role: 'admin' },
        { _id: oid(4), email: 'approver@gogocash.co', role: 'approver' },
        { _id: oid(5), email: 'viewer@gogocash.co', role: 'viewer' },
        { _id: oid(6), role: 'super_admin' },
      ] as never);
      seen.length = 0;

      await expect(
        recipients.recipientsFor('ops.scheduler.heartbeat_stale', 'ops@x.co'),
      ).resolves.toEqual(['ops@x.co', 'boss@gogocash.co', 'api@gogocash.co']);
      take('recipientsSuperAdmins');

      await expect(
        recipients.recipientsFor('ops.withdrawal.requested', 'ops@x.co'),
      ).resolves.toEqual([
        'ops@x.co',
        'boss@gogocash.co',
        'api@gogocash.co',
        'ops@gogocash.co',
        'approver@gogocash.co',
      ]);
      take('recipientsApprovers');
    });

    it('matched the captured commands', () => {
      expect(Object.keys(EXPECTED).sort()).toEqual([
        'onHoldFailed',
        'onHoldQuiet',
        'onHoldSent',
        'overdueDisabled',
        'overdueInWindow',
        'overdueQuiet',
        'overdueSent',
        'paymentDisabled',
        'paymentFailed',
        'paymentQuiet',
        'paymentSent',
        'recipientsApprovers',
        'recipientsSuperAdmins',
        'slaNotDue',
        'slaQuiet',
        'slaSent',
      ]);
    });
  },
);
