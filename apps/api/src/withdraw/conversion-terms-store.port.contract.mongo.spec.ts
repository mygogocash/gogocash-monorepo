import mongoose, {
  type Collection,
  type Connection,
  type Model,
} from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoConversionTermsStoreAdapter } from './conversion-terms-store.mongo.adapter';
import {
  describeConversionTermsStorePortContract,
  describeMongoConversionTermsStoreAdapter,
  type ConversionTermsStoreSeed,
  type SentCommand,
} from './conversion-terms-store.port.contract';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';

/**
 * #6405 Part 34a, PR B: the conversion terms store's shared contract on a
 * real replica set, through `npm run test:mongo`. The healthy store builds
 * every schema index of the conversions and offers before the cases run; the
 * broken store is a failing view over each collection (each read rejects
 * with code 2, each write with code 166). Each command the adapter hands a
 * collection is logged on its way to the driver, for the wire cases.
 */

type Row = Record<string, unknown>;

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

/** The options argument as the driver gets it: a copy, `{}` when there is none. */
function optionsSent(options: Row | undefined): Row {
  return { ...options };
}

/** Logs each findOne, find and updateOne a collection is handed, then sends it. */
function logSent(collection: Collection, sent: SentCommand[]) {
  const name = collection.collectionName;
  const findOne = collection.findOne.bind(collection);
  const find = collection.find.bind(collection);
  const updateOne = collection.updateOne.bind(collection);
  jest.spyOn(collection, 'findOne').mockImplementation(((
    filter: Row,
    options?: { projection?: Row },
  ) => {
    sent.push({
      collection: name,
      op: 'findOne',
      filter,
      ...(options?.projection ? { projection: options.projection } : {}),
      options: optionsSent(options),
    });
    return (findOne as (...a: unknown[]) => unknown)(filter, options);
  }) as never);
  jest.spyOn(collection, 'find').mockImplementation(((
    filter: Row,
    options?: { projection?: Row },
  ) => {
    sent.push({
      collection: name,
      op: 'find',
      filter,
      ...(options?.projection ? { projection: options.projection } : {}),
      options: optionsSent(options),
    });
    return (find as (...a: unknown[]) => unknown)(filter, options);
  }) as never);
  jest.spyOn(collection, 'updateOne').mockImplementation(((
    filter: Row,
    update: Row,
    options?: Row,
  ) => {
    sent.push({
      collection: name,
      op: 'updateOne',
      filter,
      update,
      options: optionsSent(options),
    });
    return (updateOne as (...a: unknown[]) => unknown)(filter, update, options);
  }) as never);
}

async function store(broken: boolean) {
  const connection: Connection = await mongoose
    .createConnection(
      localMongoDatabaseUri(
        uri!,
        `conversion_terms_store_${process.pid}_${Date.now()}_${broken ? 'broken' : 'clean'}`,
      ),
      { autoCreate: false, autoIndex: false },
    )
    .asPromise();
  const models = {
    conversion: connection.model(
      Conversion.name,
      ConversionSchema,
    ) as unknown as Model<Conversion>,
    feeRate: connection.model(
      FeeRate.name,
      FeeRateSchema,
    ) as unknown as Model<FeeRate>,
    offer: connection.model(Offer.name, OfferSchema) as unknown as Model<Offer>,
  };
  const collections = {
    conversions: models.conversion.collection,
    feerates: models.feeRate.collection,
    offers: models.offer.collection,
  };
  const sent: SentCommand[] = [];

  async function close() {
    try {
      await connection.dropDatabase();
    } finally {
      await connection.close();
    }
  }

  try {
    if (broken) {
      await connection.collection('refusal_source').insertOne({});
      for (const collection of Object.values(collections)) {
        await createFailingView(connection, 'refusal_source', collection.name);
      }
    } else {
      for (const collection of Object.values(collections)) {
        await connection.db!.createCollection(collection.name);
      }
      await models.conversion.createIndexes();
      await models.offer.createIndexes();
      for (const collection of Object.values(collections)) {
        logSent(collection, sent);
      }
    }
  } catch (error) {
    await close();
    throw error;
  }

  return {
    models,
    sent,
    close,
    async reset() {
      sent.length = 0;
      if (broken) return;
      for (const collection of Object.values(collections)) {
        await collection.deleteMany({});
      }
      sent.length = 0;
    },
    async seed(seed: ConversionTermsStoreSeed) {
      for (const key of Object.keys(collections) as Array<
        keyof typeof collections
      >) {
        const rows = seed[key] ?? [];
        if (rows.length) await collections[key].insertMany(rows);
      }
      sent.length = 0;
    },
    async storedConversions(): Promise<Row[]> {
      return connection.db!.collection('conversions').find({}).toArray();
    },
  };
}

(uri ? describe : describe.skip)(
  'conversion terms store on real MongoDB',
  () => {
    let clean: Awaited<ReturnType<typeof store>>;
    let broken: typeof clean;

    beforeAll(async () => {
      clean = await store(false);
      broken = await store(true);
    });

    afterAll(async () => {
      try {
        await clean?.close();
      } finally {
        await broken?.close();
      }
    });

    const adapter = (side: typeof clean, options: { feeRate?: boolean } = {}) =>
      new MongoConversionTermsStoreAdapter(
        side.models.conversion,
        side.models.offer,
        options.feeRate === false ? null : side.models.feeRate,
      );

    const harness = () => ({
      port: (options?: { feeRate?: boolean }) => adapter(clean, options),
      brokenPort: () => adapter(broken),
      // A failing view: a read fails its $divide by zero (BadValue, code 2);
      // a write is refused as the namespace is a view (code 166). Each is
      // the driver's own MongoServerError.
      storeError: (kind: 'read' | 'write') =>
        kind === 'read'
          ? { name: 'MongoServerError', code: 2, codeName: 'BadValue' }
          : {
              name: 'MongoServerError',
              code: 166,
              message: expect.stringContaining('is a view, not a collection'),
            },
      offerModel: () => clean.models.offer as never,
      reset: () => clean.reset(),
      seed: (rows: ConversionTermsStoreSeed) => clean.seed(rows),
      storedConversions: () => clean.storedConversions(),
      sent: () => [...clean.sent],
    });

    describeConversionTermsStorePortContract('MongoDB', harness);
    describeMongoConversionTermsStoreAdapter('MongoDB', harness);

    it('reads and writes the collections the stamps have always used', () => {
      expect([
        clean.models.conversion.collection.collectionName,
        clean.models.feeRate.collection.collectionName,
        clean.models.offer.collection.collectionName,
      ]).toStrictEqual(['conversions', 'feerates', 'offers']);
    });
  },
);
