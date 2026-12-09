import { randomUUID } from 'node:crypto';

import { createConnection, type Connection, type Model } from 'mongoose';
import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoConversionLifecycleAdapter } from './conversion-lifecycle.mongo.adapter';
import {
  describeConversionLifecyclePortContract,
  type JournalCollection,
} from './conversion-lifecycle.port.contract';
import { MERCHANT_ORDER_CLAIMS_COLLECTION } from './merchant-order-claim';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineSchema,
} from './schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from './schemas/quest-conversion-transition.schema';
import { QuestOutbox, QuestOutboxSchema } from './schemas/quest-outbox.schema';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;

const BROKEN = 'broken_conversions';

describeMongo('ConversionLifecyclePort on real MongoDB', () => {
  let connection: Connection;
  let conversions: Model<Conversion>;
  let transitions: Model<QuestConversionTransition>;
  let quarantines: Model<QuestConversionQuarantine>;
  let outbox: Model<QuestOutbox>;
  let broken: Record<'conversions' | JournalCollection, Model<never>>;
  let brokenConnection: Connection;

  function collectionOf(name: JournalCollection) {
    return name === 'claims'
      ? connection.collection(MERCHANT_ORDER_CLAIMS_COLLECTION)
      : { transitions, outbox, quarantines }[name].collection;
  }

  beforeAll(async () => {
    connection = await createConnection(uri!, {
      dbName: `cl_contract_${randomUUID()}`,
      autoCreate: false,
      autoIndex: false,
    }).asPromise();
    conversions = connection.model(Conversion.name, ConversionSchema);
    transitions = connection.model(
      QuestConversionTransition.name,
      QuestConversionTransitionSchema,
    );
    quarantines = connection.model(
      QuestConversionQuarantine.name,
      QuestConversionQuarantineSchema,
    );
    outbox = connection.model(QuestOutbox.name, QuestOutboxSchema);
    for (const model of [conversions, transitions, quarantines, outbox]) {
      await model.createCollection();
      await model.createIndexes();
    }
    await connection.createCollection(MERCHANT_ORDER_CLAIMS_COLLECTION);
    // Production's `conversion_id_1` is unique; the schema declares it plain.
    await conversions.collection.dropIndex('conversion_id_1');
    await conversions.collection.createIndex(
      { conversion_id: 1 },
      { name: 'conversion_id_1', unique: true },
    );
    const schemas = {
      conversions: ConversionSchema,
      transitions: QuestConversionTransitionSchema,
      quarantines: QuestConversionQuarantineSchema,
      outbox: QuestOutboxSchema,
    };
    const sources = {
      conversions: conversions.collection.name,
      transitions: transitions.collection.name,
      quarantines: quarantines.collection.name,
      outbox: outbox.collection.name,
      claims: MERCHANT_ORDER_CLAIMS_COLLECTION,
    };
    broken = {} as typeof broken;
    for (const [name, source] of Object.entries(sources)) {
      const view = name === 'conversions' ? BROKEN : `broken_${name}`;
      await createFailingView(connection, source, view);
      if (name !== 'claims') {
        broken[name as keyof typeof schemas] = connection.model(
          view,
          schemas[name as keyof typeof schemas],
          view,
        ) as unknown as Model<never>;
      }
    }
    // The broken adapter's raw claim collection is the failing view.
    brokenConnection = {
      collection: () => connection.collection('broken_claims'),
    } as unknown as Connection;
  });

  afterAll(async () => {
    if (!connection) return;
    try {
      await connection.dropDatabase();
    } finally {
      await connection.close();
    }
  });

  it('reads and writes the conversions collection, whose provider identity and conversion id are unique', async () => {
    expect(conversions.collection.name).toBe('conversions');
    const indexes = await conversions.collection.indexes();
    expect(
      indexes.find(
        (index) => index.name === 'uniq_conversion_provider_identity',
      ),
    ).toMatchObject({
      key: { source: 1, provider_account: 1, provider_conversion_id: 1 },
      unique: true,
    });
    expect(
      indexes.find((index) => index.name === 'conversion_id_1'),
    ).toMatchObject({ key: { conversion_id: 1 }, unique: true });
  });

  it('writes the journal, quarantine and claim collections, each under its unique key', async () => {
    expect(transitions.collection.name).toBe('quest_conversion_transitions');
    expect(outbox.collection.name).toBe('quest_outbox');
    expect(quarantines.collection.name).toBe('quest_conversion_quarantine');
    expect(MERCHANT_ORDER_CLAIMS_COLLECTION).toBe(
      'conversion_merchant_order_claims',
    );
    const unique = async (model: Model<never>) =>
      (await model.collection.indexes())
        .filter((index) => index.unique)
        .map((index) => [index.name, index.key]);
    expect(await unique(transitions as never)).toEqual([
      [
        'uniq_quest_conversion_transition',
        {
          source: 1,
          provider_account: 1,
          provider_conversion_id: 1,
          transition_version: 1,
        },
      ],
      ['uniq_quest_conversion_transition_id', { transition_id: 1 }],
    ]);
    expect(await unique(outbox as never)).toEqual([
      [
        'uniq_quest_outbox_source_event',
        { source_type: 1, source_event_id: 1 },
      ],
    ]);
    expect(await unique(quarantines as never)).toEqual([
      ['uniq_quest_conversion_quarantine', { ambiguity_key: 1 }],
    ]);
  });

  describeConversionLifecyclePortContract(
    'MongoConversionLifecycleAdapter',
    () => ({
      port: () =>
        new MongoConversionLifecycleAdapter(
          conversions as never,
          transitions as never,
          quarantines as never,
          outbox as never,
          connection,
        ),
      brokenPort: () =>
        new MongoConversionLifecycleAdapter(
          broken.conversions as never,
          broken.transitions as never,
          broken.quarantines as never,
          broken.outbox as never,
          brokenConnection,
        ),
      async reset() {
        await conversions.collection.deleteMany({});
        for (const name of [
          'transitions',
          'outbox',
          'quarantines',
          'claims',
        ] as const) {
          await collectionOf(name).deleteMany({});
        }
      },
      async store(...rows) {
        await conversions.collection.insertMany(rows as never);
      },
      async stored() {
        return (await conversions.collection
          .find({})
          .sort({ _id: 1 })
          .toArray()) as Array<Record<string, unknown>>;
      },
      async run(fn) {
        const session = await connection.startSession();
        try {
          let result: Awaited<ReturnType<typeof fn>> | undefined;
          await session.withTransaction(async () => {
            result = await fn(mongoTokenFor(session));
          });
          return result as Awaited<ReturnType<typeof fn>>;
        } finally {
          await session.endSession();
        }
      },
      async storeIn(name, ...rows) {
        await collectionOf(name).insertMany(rows as never);
      },
      async storedIn(name) {
        return (await collectionOf(name)
          .find({})
          .sort({ _id: 1 })
          .toArray()) as Array<Record<string, unknown>>;
      },
    }),
  );
});
