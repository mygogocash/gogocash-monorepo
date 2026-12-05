import mongoose, { type Connection, type Model } from 'mongoose';

import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from 'src/notification/schemas/notification-delivery.schema';
import {
  OpsAlertDelivery,
  OpsAlertDeliverySchema,
} from 'src/ops-alert/schemas/ops-alert-delivery.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';

import { MongoResendWebhookAdapter } from './resend-webhook.mongo.adapter';
import {
  describeResendWebhookLedgerContract,
  describeResendWebhookMemberAddressContract,
  describeResendWebhookPortContract,
  type ContractIndex,
  type ContractLedger,
} from './resend-webhook.port.contract';
import {
  ResendWebhookEvent,
  ResendWebhookEventSchema,
} from './schemas/resend-webhook-event.schema';

/**
 * #6400 Parts 3, 25a and 25b: the Resend webhook port on a REAL MongoDB
 * replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * The models are built with `autoIndex: false, autoCreate: false`, as in the
 * app, so every index here is one the adapter's `ensureStorage` made.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoResendWebhookAdapter on a real MongoDB (#6400)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_resend_webhook_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let inbox: Model<ResendWebhookEvent>;
    let notifications: Model<NotificationDelivery>;
    let opsAlerts: Model<OpsAlertDelivery>;
    let users: Model<User>;
    let brokenInbox: Model<ResendWebhookEvent>;
    let brokenNotifications: Model<NotificationDelivery>;
    let brokenOpsAlerts: Model<OpsAlertDelivery>;
    let brokenUsers: Model<User>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      inbox = connection.model(
        ResendWebhookEvent.name,
        ResendWebhookEventSchema,
      ) as never;
      notifications = connection.model(
        NotificationDelivery.name,
        NotificationDeliverySchema,
      ) as never;
      opsAlerts = connection.model(
        OpsAlertDelivery.name,
        OpsAlertDeliverySchema,
      ) as never;
      users = connection.model(User.name, UserSchema) as never;
      for (const model of [inbox, notifications, opsAlerts, users]) {
        await (model as Model<never>).createCollection();
      }
      const failing = async (model: Model<never>, suffix: string) => {
        await createFailingView(
          connection,
          model.collection.name,
          `${model.collection.name}_${suffix}`,
        );
        return `${model.collection.name}_${suffix}`;
      };
      brokenInbox = connection.model(
        `${ResendWebhookEvent.name}Failing`,
        ResendWebhookEventSchema,
        await failing(inbox as never, 'failing'),
      ) as never;
      brokenNotifications = connection.model(
        `${NotificationDelivery.name}Failing`,
        NotificationDeliverySchema,
        await failing(notifications as never, 'failing'),
      ) as never;
      brokenOpsAlerts = connection.model(
        `${OpsAlertDelivery.name}Failing`,
        OpsAlertDeliverySchema,
        await failing(opsAlerts as never, 'failing'),
      ) as never;
      brokenUsers = connection.model(
        `${User.name}Failing`,
        UserSchema,
        await failing(users as never, 'failing'),
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const listed = async (model: Model<never>): Promise<ContractIndex[]> =>
      (await model.collection.indexes()).map((index) => ({
        name: index.name!,
        key: index.key as Record<string, number>,
        ...(index.unique ? { unique: true } : {}),
        ...(index.sparse ? { sparse: true } : {}),
        ...(index.expireAfterSeconds !== undefined
          ? { ttlSeconds: index.expireAfterSeconds }
          : {}),
      }));

    describeResendWebhookPortContract('MongoDB', () => ({
      port: () =>
        new MongoResendWebhookAdapter(inbox, notifications, opsAlerts, users),
      reset: async () => {
        await inbox.deleteMany({});
        for (const model of [inbox, notifications, opsAlerts]) {
          await model.collection.dropIndexes();
        }
      },
      storedEvents: () => storedRows(connection, inbox.collection.name),
      storeRaw: async (row) => {
        await inbox.collection.insertOne({ ...row });
      },
      indexes: async () => ({
        inbox: await listed(inbox as never),
        notificationLedger: await listed(notifications as never),
        opsAlertLedger: await listed(opsAlerts as never),
      }),
      brokenPort: () =>
        new MongoResendWebhookAdapter(
          brokenInbox,
          brokenNotifications,
          brokenOpsAlerts,
          brokenUsers,
        ),
    }));

    const ledgerOf = (ledger: ContractLedger) =>
      ledger === 'notification' ? notifications : opsAlerts;

    describeResendWebhookLedgerContract('MongoDB', () => ({
      port: () =>
        new MongoResendWebhookAdapter(inbox, notifications, opsAlerts, users),
      reset: async () => {
        await notifications.collection.deleteMany({});
        await opsAlerts.collection.deleteMany({});
      },
      storeLedgerRow: async (ledger, row) => {
        await ledgerOf(ledger).collection.insertOne({ ...row });
      },
      ledgerRows: (ledger) =>
        ledgerOf(ledger)
          .collection.find({})
          .sort({ _id: 1 })
          .toArray() as Promise<Array<Record<string, unknown>>>,
      brokenPort: () =>
        new MongoResendWebhookAdapter(
          brokenInbox,
          brokenNotifications,
          brokenOpsAlerts,
          brokenUsers,
        ),
    }));

    describeResendWebhookMemberAddressContract('MongoDB', () => ({
      port: () =>
        new MongoResendWebhookAdapter(inbox, notifications, opsAlerts, users),
      reset: async () => {
        await users.collection.deleteMany({});
      },
      storeMember: async (row) => {
        await users.collection.insertOne({ ...row });
      },
      members: () =>
        users.collection.find({}).sort({ _id: 1 }).toArray() as Promise<
          Array<Record<string, unknown>>
        >,
      brokenPort: () =>
        new MongoResendWebhookAdapter(
          brokenInbox,
          brokenNotifications,
          brokenOpsAlerts,
          brokenUsers,
        ),
    }));

    it('keeps the collection names the route always wrote to', () => {
      expect(inbox.collection.name).toBe('resend_webhook_events');
      expect(notifications.collection.name).toBe('notificationdeliveries');
      expect(opsAlerts.collection.name).toBe('opsalertdeliveries');
      expect(users.collection.name).toBe('users');
    });
  },
);
