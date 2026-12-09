import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';
import { Resend } from 'resend';

import { MongoNotificationDeliveryAdapter } from '../notification/notification-delivery.mongo.adapter';
import { MongoNotificationPreferenceAdapter } from '../notification/notification-preference.mongo.adapter';
import { NotificationService } from '../notification/notification.service';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from '../notification/schemas/notification-delivery.schema';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from '../notification/schemas/notification-preference.schema';
import {
  OpsAlertDelivery,
  OpsAlertDeliverySchema,
} from '../ops-alert/schemas/ops-alert-delivery.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import { User, UserSchema } from '../user/schemas/user.schema';
import { MongoUserAccountAdapter } from '../user/user-account.mongo.adapter';
import { UserService } from '../user/user.service';
import {
  UserContactOtp,
  UserContactOtpSchema,
} from '../withdraw/schemas/user-contact-otp.schema';
import { UserContactOtpService } from '../withdraw/user-contact-otp.service';
import { MongoUserContactOtpAdapter } from '../withdraw/user-contact-otp.mongo.adapter';
import { BrandedEmailRenderer } from './branded-email.renderer';
import { markEmailUndeliverable } from './email-undeliverable';
import type { ResendLike } from './resend.provider';
import { MongoResendWebhookAdapter } from './resend-webhook/resend-webhook.mongo.adapter';
import { ResendWebhookService } from './resend-webhook/resend-webhook.service';
import {
  FIXTURE_ADDRESS,
  TEST_RESEND_WEBHOOK_SECRET,
  resendEmailEventBody,
  signResendWebhook,
} from './resend-webhook/resend-webhook.test-support';
import {
  ResendWebhookEvent,
  ResendWebhookEventSchema,
} from './resend-webhook/schemas/resend-webhook-event.schema';
import { MongoNotificationMemberReadAdapter } from 'src/notification/notification-member-read.mongo.adapter';

/**
 * #5724 slice 3.2 on a REAL MongoDB, end to end: a signed hard bounce from
 * the Resend webhook marks the member's address on the `users` document
 * (Mongoose strict mode keeps the declared fields; a unit fake cannot show
 * that), the member's next notice is skipped with no provider call and the
 * skip is stored on the ledger with its reason, a changed address sends, and
 * a correct code to the same address (`UserService.clearEmailUndeliverable`,
 * which POST /auth/email/verify-otp calls) clears the mark for good: an event
 * about an email sent before the clear does not mark it again.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const NOW_SECONDS = Math.floor(Date.UTC(2026, 10, 7, 2, 0, 0) / 1000);
const FINGERPRINT = createHash('sha256').update(FIXTURE_ADDRESS).digest('hex');

describeLocalMongo(
  'Undeliverable addresses on a real MongoDB (#5724 slice 3.2)',
  () => {
    jest.setTimeout(60_000);
    const database = `email_undeliverable_${process.pid}_${Date.now()}`;
    const saved = {
      enabled: process.env.RESEND_WEBHOOK_ENABLED,
      secret: process.env.RESEND_WEBHOOK_SECRET,
    };
    let connection: Connection;
    let users: Model<User>;
    let deliveries: Model<NotificationDelivery>;
    let preferences: Model<NotificationPreference>;
    let webhook: ResendWebhookService;
    let webhookPort: MongoResendWebhookAdapter;
    let notifications: NotificationService;
    let sendEmail: jest.Mock;
    let memberId: Types.ObjectId;
    let otps: Model<UserContactOtp>;
    let sendOtp: jest.Mock;
    let contacts: UserContactOtpService;

    const clear = (address: string, now: Date) =>
      (
        UserService.prototype.clearEmailUndeliverable as (
          this: unknown,
          address: string,
          now?: Date,
        ) => Promise<number>
      ).call(
        { userAccountPort: new MongoUserAccountAdapter(users) },
        address,
        now,
      );

    // The two writers that store a code-proven address (#5724 review round 1,
    // M1), called on a stand-in `this` with the account port over the real
    // model (#6399 Part 7a: they write through the port only).
    const replaceVerifiedEmail = (...args: unknown[]) =>
      (
        UserService.prototype.replaceVerifiedEmail as unknown as (
          this: unknown,
          ...rest: unknown[]
        ) => Promise<unknown>
      ).call({ userAccountPort: new MongoUserAccountAdapter(users) }, ...args);
    const claimVerifiedEmail = (...args: unknown[]) =>
      (
        UserService.prototype.claimVerifiedEmail as unknown as (
          this: unknown,
          ...rest: unknown[]
        ) => Promise<unknown>
      ).call({ userAccountPort: new MongoUserAccountAdapter(users) }, ...args);

    /**
     * The admin's withdraw-page contact save (#5724 review round 2, F1), with
     * the member's code relayed: send, verify, save, through the real service.
     */
    const adminSaveEmail = async (target: string) => {
      const userId = memberId.toHexString();
      await contacts.sendOtp({ userId, channel: 'email', target });
      const calls = sendOtp.mock.calls;
      const code = calls[calls.length - 1][1] as string;
      await contacts.verifyOtp({ userId, channel: 'email', target, otp: code });
      return contacts.updateWithdrawUser({ userId, emails: [target] });
    };

    /** A member email Resend took, with the id its events will carry. */
    const sentEmail = (emailId: string, sentAt: Date, occurrence = emailId) =>
      deliveries.create({
        user_id: memberId,
        event_key: 'withdrawal.paid',
        channel: 'email',
        idempotency_key: `withdrawal.paid:email:${occurrence}`,
        status: 'sent',
        provider_message_id: emailId,
        sent_at: sentAt,
      });

    const deliver = (
      type: string,
      emailId: string,
      svixId: string,
      data: Record<string, unknown> = {},
    ) => {
      const signed = signResendWebhook(
        resendEmailEventBody(type, { emailId, data }),
        { id: svixId, timestampSeconds: NOW_SECONDS },
      );
      return webhook.handle({
        rawBody: Buffer.from(signed.body, 'utf8'),
        headers: {
          id: signed.headers['svix-id'],
          timestamp: signed.headers['svix-timestamp'],
          signature: signed.headers['svix-signature'],
        },
      });
    };

    const hardBounce = (emailId: string, svixId: string) =>
      deliver('email.bounced', emailId, svixId, {
        bounce: { type: 'Permanent', subType: 'General' },
      });

    const member = async () =>
      (await users.findById(memberId).lean()) as unknown as Record<
        string,
        unknown
      > | null;

    const notify = (occurrenceId: string) =>
      notifications.dispatch({
        userId: memberId.toHexString(),
        event: 'withdrawal.paid',
        occurrenceId,
        vars: { amount: '25.00', currency: 'USDT', method: 'minipay_manual' },
      });

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      users = connection.model(User.name, UserSchema);
      deliveries = connection.model(
        NotificationDelivery.name,
        NotificationDeliverySchema,
      );
      preferences = connection.model(
        NotificationPreference.name,
        NotificationPreferenceSchema,
      );
      const opsAlerts = connection.model(
        OpsAlertDelivery.name,
        OpsAlertDeliverySchema,
      );
      const inbox = connection.model(
        ResendWebhookEvent.name,
        ResendWebhookEventSchema,
      );
      otps = connection.model(UserContactOtp.name, UserContactOtpSchema);
      await Promise.all([users.init(), deliveries.init(), otps.init()]);
      webhookPort = new MongoResendWebhookAdapter(
        inbox,
        deliveries,
        opsAlerts,
        users,
      );
      webhook = new ResendWebhookService(
        webhookPort,
        new Resend('re_test_local_key') as unknown as ResendLike,
      );
      sendEmail = jest.fn();
      notifications = new NotificationService(
        new MongoNotificationMemberReadAdapter(users as never),
        new MongoNotificationPreferenceAdapter(preferences),
        new MongoNotificationDeliveryAdapter(deliveries),
        { sendEmail } as never,
        new BrandedEmailRenderer({
          get: () => 'https://logo.test/gogocash-logo.png',
        } as never),
      );
      sendOtp = jest.fn();
      contacts = new UserContactOtpService(
        new MongoUserContactOtpAdapter(otps as never, users, {} as never),
        { sendOtp } as never,
        notifications,
        // The session end is UserService's own write, pinned elsewhere.
        { incrementSessionVersion: async () => 1 } as never,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase();
      await connection?.close();
    });

    beforeEach(async () => {
      process.env.RESEND_WEBHOOK_ENABLED = '1';
      process.env.RESEND_WEBHOOK_SECRET = TEST_RESEND_WEBHOOK_SECRET;
      jest.spyOn(Date, 'now').mockReturnValue(NOW_SECONDS * 1000 + 30_000);
      for (const method of ['log', 'warn', 'error'] as const) {
        jest.spyOn(Logger.prototype, method).mockImplementation(() => {});
      }
      await Promise.all(
        connection
          .modelNames()
          .map((name) => connection.model(name).deleteMany({})),
      );
      sendEmail.mockReset();
      sendEmail.mockResolvedValue({ providerMessageId: 'msg-after' });
      sendOtp.mockReset();
      sendOtp.mockResolvedValue(undefined);
      const created = await users.create({
        id_firebase: 'firebase-bounced-member',
        email: FIXTURE_ADDRESS,
        email_verified: true,
      });
      memberId = created._id;
      await preferences.create({ user_id: memberId, email_enabled: true });
      await sentEmail(
        '11111111-1111-4111-8111-111111111111',
        new Date('2026-11-07T01:01:30.000Z'),
        'w1',
      );
    });

    afterEach(() => {
      jest.restoreAllMocks();
      if (saved.enabled === undefined)
        delete process.env.RESEND_WEBHOOK_ENABLED;
      else process.env.RESEND_WEBHOOK_ENABLED = saved.enabled;
      if (saved.secret === undefined) delete process.env.RESEND_WEBHOOK_SECRET;
      else process.env.RESEND_WEBHOOK_SECRET = saved.secret;
    });

    it('a signed hard bounce marks the address; the next notice is skipped with no provider call, and the ledger stores why', async () => {
      await expect(
        hardBounce('11111111-1111-4111-8111-111111111111', 'svix-1'),
      ).resolves.toEqual({ received: true, outcome: 'notification' });

      expect(await member()).toMatchObject({
        email: FIXTURE_ADDRESS,
        email_undeliverable_at: new Date('2026-11-07T01:02:00.000Z'),
        email_undeliverable_reason: 'hard_bounce',
        email_undeliverable_fingerprint: FINGERPRINT,
      });

      await expect(notify('w2')).resolves.toEqual({
        status: 'skipped_undeliverable',
      });
      await expect(notify('w2')).resolves.toEqual({
        status: 'skipped_undeliverable',
      });
      expect(sendEmail).not.toHaveBeenCalled();
      const skipped = await deliveries
        .find({
          channel: 'email',
          event_key: 'withdrawal.paid',
          status: 'skipped',
        })
        .lean();
      expect(skipped).toHaveLength(1);
      expect(skipped[0]).toMatchObject({
        idempotency_key: 'withdrawal.paid:email:w2:undeliverable',
        skip_reason: 'undeliverable',
        undeliverable_reason: 'hard_bounce',
      });
      // The occurrence's own claim was never taken.
      expect(
        await deliveries.countDocuments({
          idempotency_key: 'withdrawal.paid:email:w2',
        }),
      ).toBe(0);
      // No address on any ledger row or webhook record.
      const everything = JSON.stringify(
        await Promise.all([
          deliveries.find({}).lean(),
          connection.model(ResendWebhookEvent.name).find({}).lean(),
        ]),
      );
      expect(everything).not.toContain(FIXTURE_ADDRESS);
    });

    it('a complaint marks it too, and a replay of it changes nothing', async () => {
      await deliver(
        'email.complained',
        '11111111-1111-4111-8111-111111111111',
        'svix-c',
      );
      const first = await member();
      expect(first).toMatchObject({ email_undeliverable_reason: 'complaint' });

      await expect(
        deliver(
          'email.complained',
          '11111111-1111-4111-8111-111111111111',
          'svix-c',
        ),
      ).resolves.toMatchObject({ duplicate: true });
      expect(await member()).toEqual(first);
    });

    it('a second hard bounce keeps the first mark time', async () => {
      await hardBounce('11111111-1111-4111-8111-111111111111', 'svix-1');
      await sentEmail(
        '22222222-2222-4222-8222-222222222222',
        new Date('2026-11-07T01:01:40.000Z'),
      );
      await deliver(
        'email.bounced',
        '22222222-2222-4222-8222-222222222222',
        'svix-2',
        { bounce: { type: 'Permanent' } },
      );

      expect(await member()).toMatchObject({
        email_undeliverable_at: new Date('2026-11-07T01:02:00.000Z'),
      });
    });

    it('per address: once the member has another address, notices send again', async () => {
      await hardBounce('11111111-1111-4111-8111-111111111111', 'svix-1');
      await users.updateOne(
        { _id: memberId },
        { $set: { email: 'new.address@example.com' } },
      );

      await expect(notify('w2')).resolves.toEqual({ status: 'sent' });
      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(sendEmail.mock.calls[0][0].to).toBe('new.address@example.com');
    });

    it('a bounce for the old address after the member changed it marks nothing', async () => {
      await users.updateOne(
        { _id: memberId },
        { $set: { email: 'new.address@example.com' } },
      );

      await hardBounce('11111111-1111-4111-8111-111111111111', 'svix-1');

      expect(await member()).not.toHaveProperty('email_undeliverable_at');
    });

    it('a stale mark for an old address is replaced when the current address bounces', async () => {
      await users.updateOne(
        { _id: memberId },
        {
          $set: {
            email_undeliverable_at: new Date('2026-10-01T00:00:00.000Z'),
            email_undeliverable_reason: 'complaint',
            email_undeliverable_fingerprint: createHash('sha256')
              .update('old.address@example.com')
              .digest('hex'),
          },
        },
      );

      await hardBounce('11111111-1111-4111-8111-111111111111', 'svix-1');

      expect(await member()).toMatchObject({
        email_undeliverable_at: new Date('2026-11-07T01:02:00.000Z'),
        email_undeliverable_reason: 'hard_bounce',
        email_undeliverable_fingerprint: FINGERPRINT,
      });
    });

    it('a correct code to the same address clears the mark, and the skipped occurrence sends on its retry', async () => {
      await hardBounce('11111111-1111-4111-8111-111111111111', 'svix-1');
      await expect(notify('w2')).resolves.toEqual({
        status: 'skipped_undeliverable',
      });
      const clearedAt = new Date('2026-11-08T03:00:00.000Z');

      // Typed in another case, as a member might.
      await expect(
        clear(' Bounced.Member@example.com ', clearedAt),
      ).resolves.toBe(1);

      const after = await member();
      expect(after).toMatchObject({
        email_undeliverable_cleared_at: clearedAt,
      });
      expect(after).not.toHaveProperty('email_undeliverable_at');
      expect(after).not.toHaveProperty('email_undeliverable_reason');
      expect(after).not.toHaveProperty('email_undeliverable_fingerprint');
      await expect(notify('w2')).resolves.toEqual({ status: 'sent' });
      expect(sendEmail).toHaveBeenCalledTimes(1);
    });

    it('after a clear, a late event about an email sent before it does not mark again; one sent after it does', async () => {
      await hardBounce('11111111-1111-4111-8111-111111111111', 'svix-1');
      await clear(FIXTURE_ADDRESS, new Date('2026-11-07T01:30:00.000Z'));

      // Sent 01:01:40, before the clear: its complaint arrives late.
      await sentEmail(
        '22222222-2222-4222-8222-222222222222',
        new Date('2026-11-07T01:01:40.000Z'),
      );
      await deliver(
        'email.complained',
        '22222222-2222-4222-8222-222222222222',
        'svix-late',
      );
      expect(await member()).not.toHaveProperty('email_undeliverable_at');

      // Sent 01:45, after the clear: its bounce marks the address again.
      await sentEmail(
        '33333333-3333-4333-8333-333333333333',
        new Date('2026-11-07T01:45:00.000Z'),
      );
      await hardBounce('33333333-3333-4333-8333-333333333333', 'svix-3');
      expect(await member()).toMatchObject({
        email_undeliverable_reason: 'hard_bounce',
      });
    });

    it('the clear touches only that address', async () => {
      const otherFingerprint = createHash('sha256')
        .update('other.member@example.com')
        .digest('hex');
      const other = await users.create({
        id_firebase: 'firebase-other-member',
        email: 'other.member@example.com',
        email_verified: true,
        email_undeliverable_at: new Date('2026-11-01T00:00:00.000Z'),
        email_undeliverable_reason: 'complaint',
        email_undeliverable_fingerprint: otherFingerprint,
      });
      await hardBounce('11111111-1111-4111-8111-111111111111', 'svix-1');

      await clear(FIXTURE_ADDRESS, new Date('2026-11-08T03:00:00.000Z'));

      expect(await users.findById(other._id).lean()).toMatchObject({
        email_undeliverable_fingerprint: otherFingerprint,
      });
    });

    // #5724 review round 1, M1: the code to X (verify-otp) runs while the
    // account still holds Y, so its clear finds nothing; the change itself
    // must lift the old mark, or every notice to X, the security alert about
    // this very change among them, is skipped.
    it('changing back to an address that bounced before (X to Y to X) lifts its mark; security.email_changed and later notices send', async () => {
      const OTHER = 'other.address@example.com';
      await hardBounce('11111111-1111-4111-8111-111111111111', 'svix-1');
      expect(await member()).toMatchObject({
        email_undeliverable_fingerprint: FINGERPRINT,
      });

      await expect(
        replaceVerifiedEmail(
          memberId,
          FIXTURE_ADDRESS,
          OTHER,
          undefined,
          undefined,
          new Date('2026-11-07T02:10:00.000Z'),
        ),
      ).resolves.toMatchObject({ email: OTHER });
      // Step 3 of the change back: verify-otp for X while the account holds Y.
      await expect(
        clear(FIXTURE_ADDRESS, new Date('2026-11-07T03:00:00.000Z')),
      ).resolves.toBe(0);
      const changedBackAt = new Date('2026-11-07T03:00:30.000Z');
      await expect(
        replaceVerifiedEmail(
          memberId,
          OTHER,
          FIXTURE_ADDRESS,
          undefined,
          undefined,
          changedBackAt,
        ),
      ).resolves.toMatchObject({ email: FIXTURE_ADDRESS });

      const after = await member();
      expect(after).toMatchObject({
        email: FIXTURE_ADDRESS,
        email_undeliverable_cleared_at: changedBackAt,
      });
      expect(after).not.toHaveProperty('email_undeliverable_at');
      expect(after).not.toHaveProperty('email_undeliverable_reason');
      expect(after).not.toHaveProperty('email_undeliverable_fingerprint');

      await expect(
        notifications.dispatch({
          userId: memberId.toHexString(),
          event: 'security.email_changed',
          occurrenceId: 'change-back',
          vars: { occurredAt: '2026-11-07T03:00:30.000Z' },
        }),
      ).resolves.toEqual({ status: 'sent' });
      await expect(notify('w2')).resolves.toEqual({ status: 'sent' });
      expect(sendEmail).toHaveBeenCalledTimes(2);
      expect(sendEmail.mock.calls.map(([message]) => message.to)).toEqual([
        FIXTURE_ADDRESS,
        FIXTURE_ADDRESS,
      ]);

      // A late complaint about an email sent to X before the change back
      // does not mark it again.
      await sentEmail(
        '44444444-4444-4444-8444-444444444444',
        new Date('2026-11-07T01:50:00.000Z'),
      );
      await deliver(
        'email.complained',
        '44444444-4444-4444-8444-444444444444',
        'svix-late-x',
      );
      expect(await member()).not.toHaveProperty('email_undeliverable_at');
    });

    it('linking an address marked earlier with a code (link/email-password) lifts its mark, and notices send', async () => {
      await hardBounce('11111111-1111-4111-8111-111111111111', 'svix-1');
      // The account lost the address since (an admin contact save, say); the
      // mark naming it stayed.
      await users.updateOne(
        { _id: memberId },
        { $unset: { email: '' }, $set: { email_verified: false } },
      );
      // verify-otp for the address runs before the link stores it.
      await expect(
        clear(FIXTURE_ADDRESS, new Date('2026-11-07T03:00:00.000Z')),
      ).resolves.toBe(0);
      const linkedAt = new Date('2026-11-07T03:00:30.000Z');

      await expect(
        claimVerifiedEmail(memberId, FIXTURE_ADDRESS, undefined, linkedAt),
      ).resolves.toMatchObject({ email: FIXTURE_ADDRESS });

      const after = await member();
      expect(after).toMatchObject({
        email: FIXTURE_ADDRESS,
        email_verified: true,
        email_undeliverable_cleared_at: linkedAt,
      });
      expect(after).not.toHaveProperty('email_undeliverable_at');
      expect(after).not.toHaveProperty('email_undeliverable_fingerprint');
      await expect(notify('w-link')).resolves.toEqual({ status: 'sent' });
      expect(sendEmail).toHaveBeenCalledTimes(1);
    });

    // #5724 review round 2, F1: the admin's withdraw-page contact save is the
    // third writer that stores an address only after a code to it. The code
    // (verifyOtp) runs while the account holds Y, so nothing clears X's mark
    // unless the save lifts it.
    describe('the admin withdraw-page contact save (#5724 review round 2, F1)', () => {
      const OTHER = 'other.address@example.com';

      it('X to Y to X, each with a code to the address: the mark lifts, the save alert and later notices send, and a late event does not mark again', async () => {
        await hardBounce('11111111-1111-4111-8111-111111111111', 'svix-1');
        expect(await member()).toMatchObject({
          email_undeliverable_fingerprint: FINGERPRINT,
        });
        // The proof's expiry is checked against `new Date()`, the real clock.
        jest.mocked(Date.now).mockRestore();
        const before = new Date();

        await adminSaveEmail(OTHER);
        await adminSaveEmail(FIXTURE_ADDRESS);

        const after = await member();
        expect(after).toMatchObject({
          email: FIXTURE_ADDRESS,
          email_verified: true,
        });
        expect(after).not.toHaveProperty('email_undeliverable_at');
        expect(after).not.toHaveProperty('email_undeliverable_reason');
        expect(after).not.toHaveProperty('email_undeliverable_fingerprint');
        const clearedAt = after!.email_undeliverable_cleared_at as Date;
        expect(clearedAt).toBeInstanceOf(Date);
        expect(clearedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
        // Both saves' security.email_changed went out, the second to X.
        expect(sendEmail.mock.calls.map(([message]) => message.to)).toEqual([
          OTHER,
          FIXTURE_ADDRESS,
        ]);
        await expect(notify('w-after')).resolves.toEqual({ status: 'sent' });

        // A late complaint about an email sent to X before the save back does
        // not mark it again.
        await sentEmail(
          '44444444-4444-4444-8444-444444444444',
          new Date(before.getTime() - 60_000),
        );
        jest.spyOn(Date, 'now').mockReturnValue(NOW_SECONDS * 1000 + 30_000);
        await deliver(
          'email.complained',
          '44444444-4444-4444-8444-444444444444',
          'svix-late-admin',
        );
        expect(await member()).not.toHaveProperty('email_undeliverable_at');
      });

      it('clearing the email takes the mark with it; adding X back with a code sends again', async () => {
        await hardBounce('11111111-1111-4111-8111-111111111111', 'svix-1');
        jest.mocked(Date.now).mockRestore();
        const userId = memberId.toHexString();

        await contacts.updateWithdrawUser({ userId, emails: [] });
        const cleared = await member();
        expect(cleared).not.toHaveProperty('email');
        expect(cleared).not.toHaveProperty('email_undeliverable_fingerprint');
        expect(cleared).not.toHaveProperty('email_undeliverable_at');
        // No code proved anything, so no clear time.
        expect(cleared).not.toHaveProperty('email_undeliverable_cleared_at');

        await adminSaveEmail(FIXTURE_ADDRESS);
        expect(await member()).not.toHaveProperty(
          'email_undeliverable_fingerprint',
        );
        expect(sendEmail.mock.calls.map(([message]) => message.to)).toEqual([
          FIXTURE_ADDRESS,
        ]);
        await expect(notify('w-after')).resolves.toEqual({ status: 'sent' });
      });
    });

    // #5724 review round 2, F2: the code clear matches the stored address as
    // typed or lower-cased, and the app sends it lower-cased, so a stored
    // address with capitals could be marked but never cleared by the member's
    // code. Such an address is not marked: it fails open, as before.
    it('a stored address with capitals is not marked by a hard bounce, so notices still send', async () => {
      await users.updateOne(
        { _id: memberId },
        { $set: { email: 'Bounced.Member@Example.com' } },
      );

      await expect(
        hardBounce('11111111-1111-4111-8111-111111111111', 'svix-1'),
      ).resolves.toMatchObject({ received: true });

      expect(await member()).not.toHaveProperty('email_undeliverable_at');
      await expect(notify('w2')).resolves.toEqual({ status: 'sent' });
    });

    it('the mark write is a compare-and-set on the address: a change that lands between the read and the write wins', async () => {
      // The read saw the bounced address; the member changed it before the write.
      jest.spyOn(users, 'findById').mockImplementationOnce((() => ({
        select: () => ({
          lean: () =>
            Promise.resolve({ _id: memberId, email: FIXTURE_ADDRESS }),
        }),
      })) as never);
      await users.updateOne(
        { _id: memberId },
        { $set: { email: 'moved.on@example.com' } },
      );

      await expect(
        markEmailUndeliverable(webhookPort, {
          userId: memberId,
          reason: 'hard_bounce',
          at: new Date('2026-11-07T01:02:00.000Z'),
          sentAt: new Date('2026-11-07T01:01:30.000Z'),
          recipientFingerprint: FINGERPRINT,
        }),
      ).resolves.toBe('unchanged');
      expect(await member()).not.toHaveProperty('email_undeliverable_at');
    });
  },
);
