import mongoose, { type Connection, type Model, type Schema } from 'mongoose';

import { AFFILIATE_MINT_RESERVATION_COLLECTION } from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import {
  ADMIN_NOTIFICATION_READ_NEW_INDEX,
  ADMIN_NOTIFICATION_READ_OLD_INDEX,
} from './admin-notification-read-index';
import { MongoAdminNotificationAdapter } from './admin-notification.mongo.adapter';
import {
  describeAdminNotificationPortContract,
  type StoreKind,
} from './admin-notification.port.contract';
import {
  AdminNotificationRead,
  AdminNotificationReadSchema,
} from './schemas/admin-notification-read.schema';

/**
 * #6402 Part 9: the admin notification port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The broken port runs on a second database in which every collection the
 * adapter reaches, under its real name, is a view that fails every read and
 * refuses every write: the reservations are reached through the Deeplink
 * model's own database, so a broken model on a renamed collection would still
 * read the real one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  withdraw: Model<Withdraw>;
  offer: Model<Offer>;
  user: Model<User>;
  reads: Model<AdminNotificationRead>;
  deeplink: Model<Deeplink>;
  conversion: Model<Conversion>;
  missingOrder: Model<MissionOrder>;
};

const SCHEMAS: Array<[keyof Models, string, Schema]> = [
  ['withdraw', Withdraw.name, WithdrawSchema],
  ['offer', Offer.name, OfferSchema],
  ['user', User.name, UserSchema],
  ['reads', AdminNotificationRead.name, AdminNotificationReadSchema],
  ['deeplink', Deeplink.name, DeeplinkSchema],
  ['conversion', Conversion.name, ConversionSchema],
  ['missingOrder', MissionOrder.name, MissionOrderSchema],
];

function modelsOn(connection: Connection): Models {
  return Object.fromEntries(
    SCHEMAS.map(([field, name, schema]) => [
      field,
      connection.model(name, schema),
    ]),
  ) as unknown as Models;
}

const adapterOn = (models: Models) =>
  new MongoAdminNotificationAdapter(
    models.withdraw,
    models.offer,
    models.user,
    models.reads,
    models.deeplink,
    models.conversion,
    models.missingOrder,
  );

describeLocalMongo(
  'MongoAdminNotificationAdapter on a real MongoDB (#6402 Part 9)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_notifications_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: StoreKind): string => {
      switch (kind) {
        case 'withdrawals':
          return models.withdraw.collection.collectionName;
        case 'offers':
          return models.offer.collection.collectionName;
        case 'reservations':
          return AFFILIATE_MINT_RESERVATION_COLLECTION;
        case 'conversions':
          return models.conversion.collection.collectionName;
        case 'claims':
          return models.missingOrder.collection.collectionName;
        case 'members':
          return models.user.collection.collectionName;
        case 'reads':
          return models.reads.collection.collectionName;
      }
    };
    const KINDS: StoreKind[] = [
      'withdrawals',
      'offers',
      'reservations',
      'conversions',
      'claims',
      'members',
      'reads',
    ];
    const readRows = () => connection.collection(collectionOf('reads'));
    const indexNames = async () =>
      (await readRows().indexes()).map((index) => index.name).sort();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = modelsOn(connection);
      for (const [field] of SCHEMAS) await models[field].createCollection();
      await connection.db!.createCollection(
        AFFILIATE_MINT_RESERVATION_COLLECTION,
      );
      // The read marks' one unique index, as the schema declares it.
      await models.reads.createIndexes();

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenModels = modelsOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      for (const kind of KINDS) {
        await createFailingView(
          brokenConnection,
          'failing_source',
          collectionOf(kind),
        );
      }
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeAdminNotificationPortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      reset: async () => {
        for (const kind of KINDS) {
          await connection.collection(collectionOf(kind)).deleteMany({});
        }
        await readRows().dropIndexes();
        await models.reads.createIndexes();
      },
      store: async (kind, ...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection(collectionOf(kind))
          .insertMany(rows.map((row) => ({ ...row })) as never);
      },
      storedReads: async () =>
        readRows()
          .find(
            {},
            {
              projection: {
                _id: 0,
                item_key: 1,
                read_by_admin_id: 1,
                read_at: 1,
              },
            },
          )
          .toArray() as never,
      brokenPort: () => adapterOn(brokenModels),
    }));

    it('keeps the collection names the service always used', () => {
      expect(KINDS.map(collectionOf)).toEqual([
        'withdraws',
        'offers',
        'affiliate_mint_reservations',
        'conversions',
        'missionorders',
        'users',
        'admin_notification_reads',
      ]);
    });

    describe('what only the real store checks: the legacy unique index', () => {
      const KEY_1 = 'w:6402a1000000000000000001';
      const KEY_2 = 'o:6402b2000000000000000002';
      const T0 = new Date('2026-11-14T00:00:00.000Z');
      const T1 = new Date('2026-11-15T05:00:00.000Z');
      const mark = (itemKey: string, admin: string, readAt: Date) => ({
        item_key: itemKey,
        read_by_admin_id: admin,
        read_at: readAt,
      });
      /** Marks in one order, by key then admin, so two lists compare whole. */
      const inOrder = (marks: Array<Record<string, unknown>>) =>
        [...marks].sort((a, b) =>
          `${String(a.item_key)}|${String(a.read_by_admin_id)}`.localeCompare(
            `${String(b.item_key)}|${String(b.read_by_admin_id)}`,
          ),
        );
      const storedMarks = async () =>
        inOrder(
          await readRows()
            .find(
              {},
              {
                projection: {
                  _id: 0,
                  item_key: 1,
                  read_by_admin_id: 1,
                  read_at: 1,
                },
              },
            )
            .toArray(),
        );
      const addLegacyIndex = () =>
        readRows().createIndex(
          { item_key: 1 },
          { name: ADMIN_NOTIFICATION_READ_OLD_INDEX, unique: true },
        );

      beforeEach(async () => {
        await readRows().deleteMany({});
        await readRows().dropIndexes();
        await models.reads.createIndexes();
      });
      afterEach(async () => {
        jest.restoreAllMocks();
        await connection.db!.command({
          collMod: collectionOf('reads'),
          validator: {},
          validationLevel: 'off',
        });
      });

      it('answers ready when only the per-admin index is there', async () => {
        await expect(adapterOn(models).ensureReadIndex()).resolves.toBe(
          'ready',
        );
        expect(await indexNames()).toEqual(
          ['_id_', ADMIN_NOTIFICATION_READ_NEW_INDEX].sort(),
        );
      });

      it('drops the legacy item-only index and answers dropped_old', async () => {
        await addLegacyIndex();
        await expect(adapterOn(models).ensureReadIndex()).resolves.toBe(
          'dropped_old',
        );
        expect(await indexNames()).toEqual(
          ['_id_', ADMIN_NOTIFICATION_READ_NEW_INDEX].sort(),
        );
      });

      it('builds the per-admin index first, then drops the legacy one, and answers migrated', async () => {
        await readRows().dropIndexes();
        await addLegacyIndex();
        await expect(adapterOn(models).ensureReadIndex()).resolves.toBe(
          'migrated',
        );
        expect(await indexNames()).toEqual(
          ['_id_', ADMIN_NOTIFICATION_READ_NEW_INDEX].sort(),
        );
      });

      it('builds the per-admin index when there is none, and answers created_new', async () => {
        await readRows().dropIndexes();
        await expect(adapterOn(models).ensureReadIndex()).resolves.toBe(
          'created_new',
        );
        expect(await indexNames()).toEqual(
          ['_id_', ADMIN_NOTIFICATION_READ_NEW_INDEX].sort(),
        );
      });

      it("marks a key another admin read under the legacy index: repairs the index, writes again, and counts both writes' marks", async () => {
        await readRows().insertOne(mark(KEY_1, 'admin-other', T0));
        await addLegacyIndex();
        await expect(
          adapterOn(models).markRead([KEY_1, KEY_2], 'admin-me', T1),
        ).resolves.toEqual({ outcome: 'marked', inserted: 2 });
        expect(await indexNames()).toEqual(
          ['_id_', ADMIN_NOTIFICATION_READ_NEW_INDEX].sort(),
        );
        expect(await storedMarks()).toEqual(
          inOrder([
            mark(KEY_1, 'admin-me', T1),
            mark(KEY_1, 'admin-other', T0),
            mark(KEY_2, 'admin-me', T1),
          ]),
        );
      });

      it('answers index_repair_failed with the repair failure itself, counts the marks written before it, and writes no more', async () => {
        await readRows().insertOne(mark(KEY_1, 'admin-other', T0));
        await addLegacyIndex();
        const repairFailure = new Error('index list down');
        jest
          .spyOn(models.reads.collection, 'indexes')
          .mockRejectedValueOnce(repairFailure);
        const result = await adapterOn(models).markRead(
          [KEY_1, KEY_2],
          'admin-me',
          T1,
        );
        expect(result).toEqual({
          outcome: 'index_repair_failed',
          inserted: 1,
          failure: repairFailure,
        });
        expect(result.outcome === 'index_repair_failed' && result.failure).toBe(
          repairFailure,
        );
        expect(await indexNames()).toEqual(
          [
            '_id_',
            ADMIN_NOTIFICATION_READ_NEW_INDEX,
            ADMIN_NOTIFICATION_READ_OLD_INDEX,
          ].sort(),
        );
        expect(await storedMarks()).toEqual(
          inOrder([
            mark(KEY_1, 'admin-other', T0),
            mark(KEY_2, 'admin-me', T1),
          ]),
        );
      });

      it('counts a duplicate on the write after the repair as no new mark, not as a failure', async () => {
        await readRows().insertOne(mark(KEY_1, 'admin-other', T0));
        // A unique index on the item alone that the repair does not know.
        await readRows().createIndex(
          { item_key: 1 },
          { name: 'uniq_unrelated_item_key', unique: true },
        );
        await expect(
          adapterOn(models).markRead([KEY_1, KEY_2], 'admin-me', T1),
        ).resolves.toEqual({ outcome: 'marked', inserted: 1 });
        expect(await storedMarks()).toEqual(
          inOrder([
            mark(KEY_1, 'admin-other', T0),
            mark(KEY_2, 'admin-me', T1),
          ]),
        );
      });

      it('throws a refusal that is not a duplicate key as the store raised it, and repairs nothing', async () => {
        await connection.db!.command({
          collMod: collectionOf('reads'),
          validator: { read_by_admin_id: { $ne: 'admin-me' } },
          validationLevel: 'strict',
          validationAction: 'error',
        });
        const indexes = jest.spyOn(models.reads.collection, 'indexes');
        await expect(
          adapterOn(models).markRead([KEY_1], 'admin-me', T1),
        ).rejects.toMatchObject({ code: 121 });
        expect(indexes).not.toHaveBeenCalled();
        expect(await storedMarks()).toEqual([]);
      });
    });
  },
);
