import mongoose, { type Connection } from 'mongoose';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  createSlowView,
} from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { MongoPointLedgerReadAdapter } from './point-ledger-read.mongo.adapter';
import {
  describePointLedgerReadPortContract,
  SLOW_MS_PER_ROW,
  SLOW_POINT_ROWS,
  type PointLedgerSeed,
} from './point-ledger-read.port.contract';
import { Point, PointSchema } from './schemas/point.schema';
import { Quest, QuestSchema } from './schemas/quest.schema';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from './schemas/referral-payout.schema';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

type Side = 'clean' | 'broken' | 'slow';

/** The collections the port reads; `conversion` is the monthly $lookup's. */
const NAMES = [
  'users',
  'points',
  'conversions',
  'conversion',
  'referralpayouts',
  'quests',
] as const;

async function store(side: Side) {
  const connection: Connection = await mongoose
    .createConnection(
      localMongoDatabaseUri(
        uri!,
        `point_ledger_read_${process.pid}_${Date.now()}_${side}`,
      ),
      { autoCreate: false, autoIndex: false },
    )
    .asPromise();
  const models = {
    user: connection.model(User.name, UserSchema),
    point: connection.model(Point.name, PointSchema),
    conversion: connection.model(Conversion.name, ConversionSchema),
    referralPayout: connection.model(ReferralPayout.name, ReferralPayoutSchema),
    quest: connection.model(Quest.name, QuestSchema),
  };

  async function close() {
    try {
      await connection.dropDatabase();
    } finally {
      await connection.close();
    }
  }

  try {
    if (side === 'broken') {
      // Every read of each view fails on the server (code 2).
      await connection.collection('refusal_source').insertOne({});
      for (const name of NAMES) {
        await createFailingView(connection, 'refusal_source', name);
      }
    } else if (side === 'slow') {
      await connection.collection('slow_source').insertMany(SLOW_POINT_ROWS);
      await createSlowView(
        connection,
        'slow_source',
        'points',
        SLOW_MS_PER_ROW,
      );
    } else {
      for (const name of NAMES) await connection.db!.createCollection(name);
      // The production indexes, so each read runs as it does there.
      await models.point.createIndexes();
      await models.referralPayout.createIndexes();
    }
  } catch (error) {
    await close();
    throw error;
  }

  return {
    models,
    close,
    async reset() {
      for (const name of NAMES) {
        await connection.collection(name).deleteMany({});
      }
    },
    async seed(seed: PointLedgerSeed) {
      for (const name of NAMES) {
        const rows = seed[name] ?? [];
        if (rows.length) {
          await connection
            .collection(name)
            .insertMany(rows.map((row) => ({ ...row })));
        }
      }
    },
  };
}

(uri ? describe : describe.skip)('Point ledger reads on real MongoDB', () => {
  let clean: Awaited<ReturnType<typeof store>>;
  let broken: typeof clean;
  let slow: typeof clean;
  beforeAll(async () => {
    clean = await store('clean');
    broken = await store('broken');
    slow = await store('slow');
  });

  afterAll(async () => {
    await clean?.close();
    await broken?.close();
    await slow?.close();
  });

  const adapter = (side: typeof clean) =>
    new MongoPointLedgerReadAdapter(
      side.models.user,
      side.models.point,
      side.models.conversion,
      side.models.referralPayout,
      side.models.quest,
    );
  describePointLedgerReadPortContract('MongoDB', () => ({
    reset: () => clean.reset(),
    seed: (rows) => clean.seed(rows),
    port: () => adapter(clean),
    brokenPort: () => adapter(broken),
    slowPort: () => adapter(slow),
  }));

  it('reads the collections the service has always read', () => {
    expect([
      clean.models.user.collection.name,
      clean.models.point.collection.name,
      clean.models.conversion.collection.name,
      clean.models.referralPayout.collection.name,
      clean.models.quest.collection.name,
    ]).toStrictEqual([
      'users',
      'points',
      'conversions',
      'referralpayouts',
      'quests',
    ]);
  });
});
