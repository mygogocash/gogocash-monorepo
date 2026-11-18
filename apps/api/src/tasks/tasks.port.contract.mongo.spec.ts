import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { Offer } from 'src/offer/entities/offer.entity';
import { OfferSchema } from 'src/offer/schemas/offer.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from 'src/point/schemas/referral-payout.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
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
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { legacyQuestPayoutConfigChecksum } from './legacy-reward-manifest';
import {
  LegacyRewardManifestRecord,
  LegacyRewardManifestSchema,
} from './schemas/legacy-reward-manifest.schema';
import { MongoTasksAdapter } from './tasks.mongo.adapter';
import {
  describeTasksPortContract,
  type TasksContractHarness,
} from './tasks.port.contract';

/**
 * #6401 Parts 10a and 10b: the tasks port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * Every collection is made with its production indexes, so the unique keys a
 * seed must obey are the server's own.
 *
 * The broken port's models live in a second database, where each collection
 * the adapter reaches, the raw manifest collection on the quest model's
 * database included, is a view whose every read fails and which refuses
 * every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const FAILING_ROWS = 'tasks_failing_rows';
const MANIFESTS = 'legacyrewardmanifests';

/** The row with the listed hex text fields stored as ObjectIds. */
function stored(row: Row, idFields: readonly string[] = []): Row {
  const copy = structuredClone(row);
  for (const field of ['_id', ...idFields]) {
    if (typeof copy[field] === 'string') {
      copy[field] = new Types.ObjectId(copy[field]);
    }
  }
  return copy;
}

/** Every model the port's collections belong to, on one connection. */
function modelsOn(on: Connection) {
  return {
    conversion: on.model(Conversion.name, ConversionSchema),
    transition: on.model(
      QuestConversionTransition.name,
      QuestConversionTransitionSchema,
    ),
    offer: on.model(Offer.name, OfferSchema),
    quest: on.model(Quest.name, QuestSchema),
    user: on.model(User.name, UserSchema),
    feeRate: on.model(FeeRate.name, FeeRateSchema),
    referralPayout: on.model(ReferralPayout.name, ReferralPayoutSchema),
    manifest: on.model(
      LegacyRewardManifestRecord.name,
      LegacyRewardManifestSchema,
    ),
  };
}

describeLocalMongo('MongoTasksAdapter on a real MongoDB (#6401)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_tasks_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let brokenConnection: Connection;
  let adapter: MongoTasksAdapter;
  let brokenAdapter: MongoTasksAdapter;
  let models: ReturnType<typeof modelsOn>;

  const collection = (name: string) => connection.collection(name);
  const COLLECTIONS = [
    'conversions',
    'quest_conversion_transitions',
    'offers',
    'quests',
    'users',
    'feerates',
    'referralpayouts',
    MANIFESTS,
  ];

  /** The seven models, in the adapter's constructor order. */
  const adapterOver = (on: Connection) =>
    new MongoTasksAdapter(
      on.model(Conversion.name, ConversionSchema) as never,
      on.model(
        QuestConversionTransition.name,
        QuestConversionTransitionSchema,
      ) as never,
      on.model(Offer.name, OfferSchema) as never,
      on.model(Quest.name, QuestSchema) as never,
      on.model(User.name, UserSchema) as never,
      on.model(FeeRate.name, FeeRateSchema) as never,
      on.model(ReferralPayout.name, ReferralPayoutSchema) as never,
    );

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    models = modelsOn(connection);
    for (const model of Object.values(models) as unknown as Model<unknown>[]) {
      await model.createCollection();
      await model.createIndexes();
    }
    adapter = adapterOver(connection);

    brokenConnection = await mongoose
      .createConnection(
        localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
        { autoIndex: false, autoCreate: false },
      )
      .asPromise();
    await brokenConnection
      .collection(FAILING_ROWS)
      .insertOne({ _id: 'seed' } as never);
    for (const name of COLLECTIONS) {
      await createFailingView(brokenConnection, FAILING_ROWS, name);
    }
    brokenAdapter = adapterOver(brokenConnection);
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
    await brokenConnection?.dropDatabase().catch(() => undefined);
    await brokenConnection?.close();
  });

  const insert = async (name: string, rows: Row[]) => {
    if (rows.length > 0) await collection(name).insertMany(rows as never);
  };

  const harness = (): TasksContractHarness => ({
    port: () => adapter,
    reset: async () => {
      for (const name of COLLECTIONS) await collection(name).deleteMany({});
    },
    storeConversions: (rows) =>
      insert(
        'conversions',
        rows.map((row) => stored(row, ['user_id'])),
      ),
    storeTransitions: (rows) =>
      insert(
        'quest_conversion_transitions',
        rows.map((row) => stored(row)),
      ),
    storedConversion: async (hexId) =>
      (await collection('conversions').findOne({
        _id: new Types.ObjectId(hexId),
      })) as Row | null,
    storedConversions: async () =>
      (await collection('conversions').find({}).toArray()) as Row[],
    changeConversion: async (hexId, fields) => {
      await collection('conversions').updateOne(
        { _id: new Types.ObjectId(hexId) },
        { $set: fields },
      );
    },
    storeQuests: (rows) =>
      insert(
        'quests',
        rows.map((row) => stored(row)),
      ),
    storedQuest: async (hexId) =>
      (await collection('quests').findOne({
        _id: new Types.ObjectId(hexId),
      })) as Row | null,
    questRecord: async (hexId) =>
      ((await models.quest.findById(new Types.ObjectId(hexId)))?.toObject() ??
        null) as unknown as Row | null,
    storeManifests: (rows) =>
      insert(
        MANIFESTS,
        rows.map((row) => {
          const copy = stored(row, ['quest_id']);
          copy.recipients = ((copy.recipients as Row[] | undefined) ?? []).map(
            (recipient) => stored(recipient, ['user_id']),
          );
          return copy;
        }),
      ),
    storedManifest: async (manifestKey) =>
      (await collection(MANIFESTS).findOne({
        manifest_key: manifestKey,
      })) as Row | null,
    storeMembers: (rows) =>
      insert(
        'users',
        rows.map((row) => ({
          // The members' sign-in id is unique; the contract's members have none.
          id_firebase: `fb-${String(row._id)}`,
          ...stored(row),
        })),
      ),
    storeOffers: (rows) =>
      insert(
        'offers',
        rows.map((row) => stored(row)),
      ),
    storeFeeRates: (rows) =>
      insert(
        'feerates',
        rows.map((row) => stored(row)),
      ),
    storedReferralPayouts: async () =>
      (await collection('referralpayouts').find({}).toArray()) as Row[],
    idOf: (hexId) => new Types.ObjectId(hexId),
    updateStampField: 'updatedAt',
    questUpdateStampField: 'updatedAt',
    brokenPort: () => brokenAdapter,
  });

  describeTasksPortContract('MongoDB', harness);

  describe('what only MongoDB can show', () => {
    const oid = (n: number) =>
      new Types.ObjectId(`6561b${String(n).padStart(19, '0')}`);

    beforeEach(async () => {
      for (const name of COLLECTIONS) await collection(name).deleteMany({});
    });

    // #6776 review F2: the names come from the models the adapter is built
    // with, so a schema that moved its collection would fail here.
    it('reads and writes the collections the service always used', () => {
      expect(
        Object.fromEntries(
          Object.entries(models).map(([name, model]) => [
            name,
            model.collection.collectionName,
          ]),
        ),
      ).toEqual({
        conversion: 'conversions',
        transition: 'quest_conversion_transitions',
        offer: 'offers',
        quest: 'quests',
        user: 'users',
        feeRate: 'feerates',
        referralPayout: 'referralpayouts',
        manifest: MANIFESTS,
      });
    });

    it("stamps the row's updatedAt with the word, as the schema's timestamps did", async () => {
      const earlier = new Date('2026-10-20T05:00:00.000Z');
      await collection('conversions').insertOne({
        _id: oid(1),
        conversion_id: 1,
        conversion_status: 'paid',
        updatedAt: earlier,
      } as never);

      await expect(
        adapter.keepPartnerPaidWord(oid(1), 'paid', {
          partner_status: 'paid',
        }),
      ).resolves.toBeUndefined();

      const row = await collection('conversions').findOne({ _id: oid(1) });
      expect(row?.partner_status).toBe('paid');
      const stamp = row?.updatedAt as Date | undefined;
      expect(stamp).toBeInstanceOf(Date);
      expect(stamp!.getTime()).toBeGreaterThan(earlier.getTime());
    });

    it("stamps the quest's updatedAt with its paid stamp, as the schema's timestamps did", async () => {
      const earlier = new Date('2026-10-20T05:00:00.000Z');
      await collection('quests').insertOne({
        _id: oid(2),
        legacy_payout_reconciliation_status: 'ready',
        legacy_payout_reconciliation_version: 1,
        legacy_payout_config_checksum: 'a'.repeat(64),
        updatedAt: earlier,
      } as never);
      const paidAt = new Date('2026-12-15T05:00:00.000Z');

      await expect(
        adapter.markSpecialPointsPaid(oid(2), 'a'.repeat(64), paidAt),
      ).resolves.toBeUndefined();

      const row = await collection('quests').findOne({ _id: oid(2) });
      expect(row?.legacy_special_point_completed_at).toEqual(paidAt);
      const stamp = row?.updatedAt as Date | undefined;
      expect(stamp).toBeInstanceOf(Date);
      expect(stamp!.getTime()).toBeGreaterThan(earlier.getTime());
    });

    // The Plan's contract item: the checksum is taken over the document's
    // toObject(), so it sees the schema's casts. A lean read would not.
    it("hands back the quest the checksum was always taken over: the hydrated document's toObject(), with the schema's casts", async () => {
      const quest: Row = {
        _id: oid(3),
        status: 'close',
        legacy_payout_reconciliation_status: 'ready',
        legacy_payout_reconciliation_version: 1,
        quest_type: 'ggq',
        reward_model: 'legacy_v1',
        reward_distribution_mode: 'campaign_end',
        // Stored as text: the schema casts it to false, a lean read keeps it.
        tasks: [{ task_key: 'buy', enabled: 'false' }],
        start_date: '2026-11-01T00:00:00.000Z',
        end_date: new Date('2026-11-30T23:59:59.000Z'),
      };
      await collection('quests').insertOne(quest as never);
      const record = (await models.quest.findById(
        oid(3),
      ))!.toObject() as unknown as Row;
      const lean = (await models.quest
        .findById(oid(3))
        .lean()) as unknown as Row;
      await collection('quests').updateOne(
        { _id: oid(3) },
        {
          $set: {
            legacy_payout_config_checksum: legacyQuestPayoutConfigChecksum(
              record as never,
            ),
          },
        },
      );

      const pending = adapter.dueSpecialPointQuest(
        new Date('2026-12-15T05:00:00.000Z'),
      );
      await expect(pending).resolves.not.toBeNull();
      const found = await pending;

      expect(legacyQuestPayoutConfigChecksum(found as never)).toBe(
        found?.legacy_payout_config_checksum,
      );
      expect(legacyQuestPayoutConfigChecksum(lean as never)).not.toBe(
        found?.legacy_payout_config_checksum,
      );
      const tasks = (found?.tasks ?? []) as Row[];
      expect(tasks[0]).toMatchObject({ enabled: false });
    });
  });
});
