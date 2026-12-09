import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { MongoNotificationDeliveryAdapter } from './notification-delivery.mongo.adapter';
import { MongoNotificationPreferenceAdapter } from './notification-preference.mongo.adapter';
import { NotificationService } from './notification.service';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from './schemas/notification-delivery.schema';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from './schemas/notification-preference.schema';
import { WelcomeEmailService } from './welcome-email.service';
import { MongoNotificationMemberReadAdapter } from './notification-member-read.mongo.adapter';

/**
 * #5726 slice 5.6 on a REAL MongoDB: the one thing a stand-in ledger cannot
 * prove. `welcome-email.service.spec.ts` runs the real dispatcher over a double
 * that refuses a repeated key; here the refusal is MongoDB's own unique index
 * (`uniq_notification_delivery_idempotency_key`, with its partial filter), the
 * same collection the API writes, and the keys the welcome really produces.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'WelcomeEmailService on a real MongoDB (#5726 slice 5.6)',
  () => {
    jest.setTimeout(60_000);
    const database = `welcome_email_${process.pid}_${Date.now()}`;
    const savedSwitch = process.env.WELCOME_EMAIL_ENABLED;
    let connection: Connection;
    let userModel: Model<User>;
    let deliveryModel: Model<NotificationDelivery>;
    let sendEmail: jest.Mock;
    let welcome: WelcomeEmailService;

    /** A member made now, with a verified email, as a registration leaves one. */
    async function member(overrides: Record<string, unknown> = {}) {
      const _id = new Types.ObjectId();
      await userModel.collection.insertOne({
        _id,
        email: `${_id.toHexString()}@example.com`,
        email_verified: true,
        locale: 'en',
        ...overrides,
      } as never);
      return _id.toHexString();
    }

    const rowsFor = (id: string) =>
      deliveryModel.find({ user_id: new Types.ObjectId(id) }).lean();

    beforeAll(async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      process.env.WELCOME_EMAIL_ENABLED = '1';
      // autoIndex off: only the delivery ledger's own indexes are built, below,
      // not the users collection's long list.
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          serverSelectionTimeoutMS: 10_000,
          autoIndex: false,
        })
        .asPromise();
      userModel = connection.model(
        User.name,
        UserSchema,
      ) as unknown as Model<User>;
      const preferenceModel = connection.model(
        NotificationPreference.name,
        NotificationPreferenceSchema,
      ) as unknown as Model<NotificationPreference>;
      deliveryModel = connection.model(
        NotificationDelivery.name,
        NotificationDeliverySchema,
      ) as unknown as Model<NotificationDelivery>;
      await deliveryModel.createIndexes();

      sendEmail = jest.fn().mockResolvedValue({ providerMessageId: 'msg-1' });
      const notifications = new NotificationService(
        new MongoNotificationMemberReadAdapter(userModel as never),
        new MongoNotificationPreferenceAdapter(preferenceModel),
        new MongoNotificationDeliveryAdapter(deliveryModel),
        { sendEmail } as never,
        new BrandedEmailRenderer({
          get: () => 'https://logo.test/gogocash-logo.png',
        } as never),
      );
      welcome = new WelcomeEmailService(
        new MongoUserReadAdapter(userModel as never),
        notifications,
      );
    });

    beforeEach(() => sendEmail.mockClear());

    afterAll(async () => {
      jest.restoreAllMocks();
      if (savedSwitch === undefined) delete process.env.WELCOME_EMAIL_ENABLED;
      else process.env.WELCOME_EMAIL_ENABLED = savedSwitch;
      await connection?.dropDatabase();
      await connection?.close();
    });

    it('has the unique key on idempotency_key that the once-per-account rule rests on', async () => {
      const indexes = await deliveryModel.collection.indexes();
      const unique = indexes.find(
        (index) => index.name === 'uniq_notification_delivery_idempotency_key',
      );
      expect(unique).toMatchObject({
        key: { idempotency_key: 1 },
        unique: true,
      });
    });

    it('given one account asked four ways at the same moment > then one email is sent and one ledger row is left', async () => {
      const id = await member({ locale: 'th' });

      await Promise.all([
        welcome.sendAfterEmailVerified(id),
        welcome.sendAfterEmailVerified(id),
        welcome.sendToFreshMember(id),
        welcome.sendToFreshMember(id),
      ]);

      expect(sendEmail).toHaveBeenCalledTimes(1);
      const rows = await rowsFor(id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        event_key: 'account.welcome',
        channel: 'email',
        status: 'sent',
        idempotency_key: `account.welcome:email:${id}`,
        provider_message_id: 'msg-1',
      });
    });

    it('given that account asked again later > then still no second email and still one row', async () => {
      const id = await member();
      await welcome.sendAfterEmailVerified(id);
      sendEmail.mockClear();

      await welcome.sendAfterEmailVerified(id);
      await welcome.sendToFreshMember(id);

      expect(sendEmail).not.toHaveBeenCalled();
      expect(await rowsFor(id)).toHaveLength(1);
    });

    it('given two accounts > then each is welcomed once, with a row of its own', async () => {
      const first = await member();
      const second = await member();

      await Promise.all([
        welcome.sendAfterEmailVerified(first),
        welcome.sendAfterEmailVerified(second),
        welcome.sendAfterEmailVerified(first),
      ]);

      expect(sendEmail).toHaveBeenCalledTimes(2);
      expect(await rowsFor(first)).toHaveLength(1);
      expect(await rowsFor(second)).toHaveLength(1);
    });

    it('given an account whose email is not verified > then nothing is sent and no row claims the welcome', async () => {
      const id = await member({ email_verified: false });

      await welcome.sendAfterEmailVerified(id);
      await welcome.sendToFreshMember(id);

      expect(sendEmail).not.toHaveBeenCalled();
      expect(await rowsFor(id)).toHaveLength(0);
    });

    it('given the email is verified later > then the account can still be welcomed once', async () => {
      const id = await member({ email_verified: false });
      await welcome.sendToFreshMember(id);
      expect(sendEmail).not.toHaveBeenCalled();

      await userModel.collection.updateOne(
        { _id: new Types.ObjectId(id) },
        { $set: { email_verified: true } },
      );
      await welcome.sendAfterEmailVerified(id);
      await welcome.sendAfterEmailVerified(id);

      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(await rowsFor(id)).toHaveLength(1);
    });

    it('given an account made long ago > then the language sync never welcomes it, and no row is written', async () => {
      // An ObjectId carries its creation second, so this account is 3 days old.
      const old = Types.ObjectId.createFromTime(
        Math.floor(Date.now() / 1000) - 3 * 24 * 60 * 60,
      );
      await userModel.collection.insertOne({
        _id: old,
        email: 'old-member@example.com',
        email_verified: true,
      } as never);

      await welcome.sendToFreshMember(old.toHexString());

      expect(sendEmail).not.toHaveBeenCalled();
      expect(await rowsFor(old.toHexString())).toHaveLength(0);
    });
  },
);
