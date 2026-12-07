import mongoose, { type Connection } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { PAYOUT_RECORDS_COLLECTION } from './payout-record';
import {
  describePayoutRecordPortContract,
  type PayoutRecordIndex,
  type PayoutRecordSeed,
} from './payout-record.port.contract';
import { MongoPayoutRecordAdapter } from './payout-record.mongo.adapter';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

const NAMES = [PAYOUT_RECORDS_COLLECTION, 'conversions', 'walletadjustments'];

function codeOf(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

async function store(broken: boolean) {
  const connection: Connection = await mongoose
    .createConnection(
      localMongoDatabaseUri(
        uri!,
        `payout_record_port_${process.pid}_${Date.now()}_${broken ? 'broken' : 'clean'}`,
      ),
      { autoCreate: false, autoIndex: false },
    )
    .asPromise();
  const db = connection.db!;

  async function close() {
    try {
      await connection.dropDatabase();
    } finally {
      await connection.close();
    }
  }

  try {
    if (broken) {
      for (const name of NAMES) {
        // Every read of the view fails on the server (code 2); every write,
        // index read and index build is refused (code 166).
        await createFailingView(connection, 'refusal_source', name);
      }
      await db.collection('refusal_source').insertOne({});
    }
  } catch (error) {
    await close();
    throw error;
  }

  return {
    connection,
    db,
    close,
    async reset() {
      if (broken) return;
      await db
        .collection(PAYOUT_RECORDS_COLLECTION)
        .drop()
        .catch((error: unknown) => {
          if (codeOf(error) !== 26) throw error;
        });
      for (const name of ['conversions', 'walletadjustments']) {
        await db.collection(name).deleteMany({});
      }
    },
    async seed(rows: PayoutRecordSeed) {
      for (const name of NAMES as Array<keyof PayoutRecordSeed>) {
        const list = rows[name] ?? [];
        if (list.length) await db.collection(name).insertMany(list);
      }
    },
    async stored(name: keyof PayoutRecordSeed) {
      return db.collection(name).find({}).sort({ _id: 1 }).toArray();
    },
    async indexes(): Promise<PayoutRecordIndex[]> {
      const listed = await db
        .collection(PAYOUT_RECORDS_COLLECTION)
        .listIndexes()
        .toArray()
        .catch((error: unknown) => {
          if (codeOf(error) === 26) return [];
          throw error;
        });
      return listed
        .filter((index) => index.name !== '_id_')
        .map((index) => ({
          name: index.name as string,
          key: { ...(index.key as Record<string, number>) },
          ...(index.unique === true ? { unique: true as const } : {}),
        }));
    },
    async buildIndex(
      key: Record<string, number>,
      options: { name: string; unique?: boolean },
    ) {
      await db.collection(PAYOUT_RECORDS_COLLECTION).createIndex(key, options);
    },
    async recordsCollectionExists() {
      const found = await db
        .listCollections({ name: PAYOUT_RECORDS_COLLECTION })
        .toArray();
      return found.length > 0;
    },
  };
}

(uri ? describe : describe.skip)('payout record port on real MongoDB', () => {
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

  describePayoutRecordPortContract('MongoDB', () => ({
    port: () => new MongoPayoutRecordAdapter(clean.db as never),
    brokenPort: () => new MongoPayoutRecordAdapter(broken.db as never),
    transactions: () => new MongoTransactionAdapter(clean.connection),
    db: () => clean.db as never,
    startSession: () => clean.connection.startSession(),
    reset: () => clean.reset(),
    seed: (rows) => clean.seed(rows),
    stored: (name) => clean.stored(name),
    indexes: () => clean.indexes(),
    buildIndex: (key, options) => clean.buildIndex(key, options),
    recordsCollectionExists: () => clean.recordsCollectionExists(),
    stageSource: async (session, name, row) => {
      await clean.db.collection(name).insertOne(row, { session });
    },
    isRefusal: (error) => codeOf(error) === 2 || codeOf(error) === 166,
    isIndexConflict: (error) => codeOf(error) === 85 || codeOf(error) === 86,
  }));
});
