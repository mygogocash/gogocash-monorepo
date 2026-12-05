import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';
import { Resend } from 'resend';

import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from '../../notification/schemas/notification-delivery.schema';
import {
  OpsAlertDelivery,
  OpsAlertDeliverySchema,
} from '../../ops-alert/schemas/ops-alert-delivery.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../../test-support/local-mongo-uri';
import { User, UserSchema } from '../../user/schemas/user.schema';
import type { ResendLike } from '../resend.provider';
import { MongoResendWebhookAdapter } from './resend-webhook.mongo.adapter';
import { ResendWebhookService } from './resend-webhook.service';
import {
  FIXTURE_ADDRESS,
  FIXTURE_EMAIL_ID,
  TEST_RESEND_WEBHOOK_SECRET,
  fixtureSignedAtMs,
  resendEmailEventBody,
  signResendWebhook,
  signedBounceFixture,
  type SignedResendWebhook,
} from './resend-webhook.test-support';
import {
  ResendWebhookEvent,
  ResendWebhookEventSchema,
} from './schemas/resend-webhook-event.schema';

/**
 * #5724 slice 3.1 on a REAL MongoDB: Mongoose casts the `$min` and `$set`
 * on the nested `provider_outcome` paths (a unit fake cannot show that), the
 * first time of each outcome is kept whatever order events arrive in, a
 * replay writes nothing, an unknown id is one counted row, and the lookup by
 * `provider_message_id` reads an index on both ledgers.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const NOW_SECONDS = Math.floor(Date.UTC(2026, 10, 7, 2, 0, 0) / 1000);

describeLocalMongo(
  'ResendWebhookService on a real MongoDB (#5724 slice 3.1)',
  () => {
    jest.setTimeout(60_000);
    const database = `resend_webhook_${process.pid}_${Date.now()}`;
    const saved = {
      enabled: process.env.RESEND_WEBHOOK_ENABLED,
      secret: process.env.RESEND_WEBHOOK_SECRET,
    };
    let connection: Connection;
    let notifications: Model<NotificationDelivery>;
    let opsAlerts: Model<OpsAlertDelivery>;
    let inbox: Model<ResendWebhookEvent>;
    let service: ResendWebhookService;
    const member = new Types.ObjectId();

    const handle = (signed: SignedResendWebhook) =>
      service.handle({
        rawBody: Buffer.from(signed.body, 'utf8'),
        headers: {
          id: signed.headers['svix-id'],
          timestamp: signed.headers['svix-timestamp'],
          signature: signed.headers['svix-signature'],
        },
      });

    const signed = (
      type: string,
      id: string,
      options: Parameters<typeof resendEmailEventBody>[1] = {},
    ) =>
      signResendWebhook(resendEmailEventBody(type, options), {
        id,
        timestampSeconds: NOW_SECONDS,
      });

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      notifications = connection.model(
        NotificationDelivery.name,
        NotificationDeliverySchema,
      );
      opsAlerts = connection.model(
        OpsAlertDelivery.name,
        OpsAlertDeliverySchema,
      );
      inbox = connection.model(
        ResendWebhookEvent.name,
        ResendWebhookEventSchema,
      );
      await Promise.all([notifications.init(), opsAlerts.init()]);
    });

    afterAll(async () => {
      await connection?.dropDatabase();
      await connection?.close();
    });

    beforeEach(async () => {
      process.env.RESEND_WEBHOOK_ENABLED = '1';
      process.env.RESEND_WEBHOOK_SECRET = TEST_RESEND_WEBHOOK_SECRET;
      jest.spyOn(Date, 'now').mockReturnValue(NOW_SECONDS * 1000 + 30_000);
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await Promise.all([
        notifications.deleteMany({}),
        opsAlerts.deleteMany({}),
        inbox.deleteMany({}),
      ]);
      await notifications.create([
        {
          user_id: member,
          event_key: 'withdrawal.paid',
          channel: 'email',
          idempotency_key: 'withdrawal.paid:email:w1',
          status: 'sent',
          provider_message_id: FIXTURE_EMAIL_ID,
          sent_at: new Date('2026-11-07T01:01:30.000Z'),
        },
        {
          // A push ticket can never be an email outcome, even with the same id.
          user_id: member,
          event_key: 'withdrawal.paid',
          channel: 'push',
          idempotency_key: 'withdrawal.paid:push:w1',
          status: 'sent',
          provider_message_id: FIXTURE_EMAIL_ID,
        },
      ]);
      await opsAlerts.create({
        event_key: 'ops.withdrawal.requested',
        recipient: 'ops@gogocash.co',
        channel: 'email',
        idempotency_key: 'ops.withdrawal.requested:email:w1',
        status: 'sent',
        provider_message_id: 'ops-message-1',
      });
      service = new ResendWebhookService(
        new MongoResendWebhookAdapter(
          inbox,
          notifications,
          opsAlerts,
          // #5724 slice 3.2: the hard bounce marks no one here (no such
          // member); email-undeliverable.mongo.spec.ts covers the mark.
          connection.model(User.name, UserSchema),
        ),
        new Resend('re_test_local_key') as unknown as ResendLike,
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

    const emailRow = () =>
      notifications
        .findOne({ channel: 'email', provider_message_id: FIXTURE_EMAIL_ID })
        .lean();

    it('the signed fixture stores the bounce on the email row only, with no address anywhere', async () => {
      const fixture = signedBounceFixture();
      (Date.now as jest.Mock).mockReturnValue(
        fixtureSignedAtMs(fixture) + 1_000,
      );

      await expect(handle(fixture)).resolves.toEqual({
        received: true,
        outcome: 'notification',
      });

      const row = await emailRow();
      expect(row?.provider_outcome).toEqual({
        bounced_at: new Date('2026-11-07T01:02:00.000Z'),
        bounce_type: 'Permanent',
        bounce_sub_type: 'General',
      });
      const push = await notifications.findOne({ channel: 'push' }).lean();
      expect(push?.provider_outcome).toBeUndefined();

      const stored = JSON.stringify([
        await notifications.find().lean(),
        await inbox.find().lean(),
      ]);
      expect(stored).not.toContain(FIXTURE_ADDRESS);
      expect(stored).not.toContain('550 5.1.1');
    });

    it('keeps the first time of each outcome whatever order the events arrive in', async () => {
      // First, then later, then between: neither the first nor the last to
      // arrive decides; the earliest time does.
      await handle(
        signed('email.delivered', 'msg_middle', {
          createdAt: '2026-11-07T01:04:00.000Z',
        }),
      );
      await handle(
        signed('email.delivered', 'msg_earliest', {
          createdAt: '2026-11-07T01:03:00.000Z',
        }),
      );
      await handle(
        signed('email.delivered', 'msg_latest', {
          createdAt: '2026-11-07T01:05:00.000Z',
        }),
      );
      await handle(
        signed('email.complained', 'msg_complaint', {
          createdAt: '2026-11-07T09:00:00.000Z',
        }),
      );

      const row = await emailRow();
      expect(row?.provider_outcome).toEqual({
        delivered_at: new Date('2026-11-07T01:03:00.000Z'),
        complained_at: new Date('2026-11-07T09:00:00.000Z'),
      });
    });

    it('a replayed event writes nothing again and answers duplicate', async () => {
      const first = signed('email.delivered', 'msg_replayed');
      await handle(first);
      const before = await emailRow();

      await expect(handle(first)).resolves.toEqual({
        received: true,
        duplicate: true,
        outcome: 'notification',
      });

      expect(await emailRow()).toEqual(before);
      expect(await inbox.countDocuments({ webhook_id: 'msg_replayed' })).toBe(
        1,
      );
    });

    it('an ops-alert message id is stored on the ops ledger', async () => {
      await expect(
        handle(
          signed('email.suppressed', 'msg_ops', {
            emailId: 'ops-message-1',
            data: { suppressed: { type: 'OnAccountSuppressionList' } },
          }),
        ),
      ).resolves.toMatchObject({ outcome: 'ops_alert' });

      const row = await opsAlerts.findOne().lean();
      expect(row?.provider_outcome).toEqual({
        suppressed_at: new Date('2026-11-07T01:02:00.000Z'),
        suppressed_type: 'OnAccountSuppressionList',
      });
    });

    it('an unknown message id changes no ledger row and is counted once, replay or not', async () => {
      const unknown = signed('email.delivered', 'msg_unknown', {
        emailId: 'a-message-we-never-sent',
      });

      await handle(unknown);
      await handle(unknown);

      expect(
        await notifications.countDocuments({
          provider_outcome: { $exists: true },
        }),
      ).toBe(0);
      expect(
        await opsAlerts.countDocuments({ provider_outcome: { $exists: true } }),
      ).toBe(0);
      expect(await inbox.countDocuments({ outcome: 'unmatched' })).toBe(1);
    });

    it('builds the indexes it relies on: the lookup reads one on both ledgers, the inbox is unique and expires', async () => {
      await handle(signed('email.delivered', 'msg_index'));

      for (const model of [notifications, opsAlerts] as Model<unknown>[]) {
        const indexes = await model.collection.indexes();
        expect(indexes).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: 'provider_message_id_1',
              key: { provider_message_id: 1 },
              sparse: true,
            }),
          ]),
        );
        const plan = JSON.stringify(
          await model
            .find({ provider_message_id: 'x', channel: 'email' })
            .explain('queryPlanner'),
        );
        expect(plan).toContain('IXSCAN');
        expect(plan).toContain('provider_message_id_1');
      }

      const inboxIndexes = await inbox.collection.indexes();
      expect(inboxIndexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: { webhook_id: 1 },
            unique: true,
          }),
          expect.objectContaining({
            key: { createdAt: 1 },
            expireAfterSeconds: 35 * 24 * 60 * 60,
          }),
        ]),
      );
    });
  },
);
