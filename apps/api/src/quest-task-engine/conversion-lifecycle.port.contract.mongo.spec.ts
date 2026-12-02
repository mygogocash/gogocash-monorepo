import { randomUUID } from 'node:crypto';

import { createConnection, type Connection, type Model } from 'mongoose';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoConversionLifecycleAdapter } from './conversion-lifecycle.mongo.adapter';
import { describeConversionLifecyclePortContract } from './conversion-lifecycle.port.contract';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;

const BROKEN = 'broken_conversions';

describeMongo('ConversionLifecyclePort on real MongoDB', () => {
  let connection: Connection;
  let conversions: Model<Conversion>;
  let broken: Model<Conversion>;

  beforeAll(async () => {
    connection = await createConnection(uri!, {
      dbName: `cl_contract_${randomUUID()}`,
      autoCreate: false,
      autoIndex: false,
    }).asPromise();
    conversions = connection.model(Conversion.name, ConversionSchema);
    await conversions.createCollection();
    await conversions.createIndexes();
    // Production's `conversion_id_1` is unique; the schema declares it plain.
    await conversions.collection.dropIndex('conversion_id_1');
    await conversions.collection.createIndex(
      { conversion_id: 1 },
      { name: 'conversion_id_1', unique: true },
    );
    await createFailingView(connection, conversions.collection.name, BROKEN);
    broken = connection.model(BROKEN, ConversionSchema, BROKEN);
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

  describeConversionLifecyclePortContract(
    'MongoConversionLifecycleAdapter',
    () => ({
      port: () => new MongoConversionLifecycleAdapter(conversions as never),
      brokenPort: () => new MongoConversionLifecycleAdapter(broken as never),
      async reset() {
        await conversions.collection.deleteMany({});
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
    }),
  );
});
