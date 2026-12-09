import mongoose, { type Connection } from 'mongoose';
import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from 'src/point/schemas/referral-programme.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoQuestReferralProgrammeAdapter } from './quest-referral-programme.mongo.adapter';
import { describeQuestReferralProgrammePortContract } from './quest-referral-programme.port.contract';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

type Row = Record<string, unknown>;

async function store(broken: boolean) {
  const connection: Connection = await mongoose
    .createConnection(
      localMongoDatabaseUri(
        uri!,
        `quest_referral_programme_port_${process.pid}_${Date.now()}_${broken ? 'broken' : 'clean'}`,
      ),
      { autoCreate: false, autoIndex: false, monitorCommands: true },
    )
    .asPromise();
  const model = connection.model(
    ReferralProgramme.name,
    ReferralProgrammeSchema,
  );
  const collection = model.collection;

  async function close() {
    try {
      await connection.dropDatabase();
    } finally {
      await connection.close();
    }
  }

  try {
    if (broken) {
      // Every read of the view fails on the server (code 2).
      await createFailingView(connection, 'refusal_source', collection.name);
      await connection.collection('refusal_source').insertOne({});
    } else {
      await model.createCollection();
      // The schema's partial unique index on `singleton_key`, as served.
      await model.createIndexes();
    }
  } catch (error) {
    await close();
    throw error;
  }

  return {
    connection,
    model,
    close,
    async reset() {
      if (broken) return;
      await collection.deleteMany({});
    },
    async seed(rows: Row[]) {
      if (rows.length)
        await collection.insertMany(rows.map((row) => ({ ...row })));
    },
    async rows() {
      return (await collection.find({}).toArray()) as Row[];
    },
  };
}

(uri ? describe : describe.skip)(
  'quest referral programme read on real MongoDB',
  () => {
    let clean: Awaited<ReturnType<typeof store>>;
    let broken: typeof clean;
    beforeAll(async () => {
      clean = await store(false);
      broken = await store(true);
    });

    afterAll(async () => {
      await clean?.close();
      await broken?.close();
    });

    describeQuestReferralProgrammePortContract('MongoDB', () => ({
      reset: () => clean.reset(),
      seed: (rows) => clean.seed(rows),
      rows: () => clean.rows(),
      port: () => new MongoQuestReferralProgrammeAdapter(clean.model),
      brokenPort: () => new MongoQuestReferralProgrammeAdapter(broken.model),
    }));

    it('sends the one command the factories have always sent: find on referralprogrammes, empty filter, limit 1, no sort, no projection', async () => {
      const sent: Row[] = [];
      const client = clean.connection.getClient();
      const listen = (event: { commandName: string; command: Row }) => {
        if (event.commandName === 'find') sent.push(event.command);
      };
      client.on('commandStarted', listen);
      try {
        await new MongoQuestReferralProgrammeAdapter(
          clean.model,
        ).readProgramme();
      } finally {
        client.off('commandStarted', listen);
      }

      expect(sent).toHaveLength(1);
      expect({
        find: sent[0].find,
        filter: sent[0].filter,
        limit: sent[0].limit,
        sort: sent[0].sort ?? null,
        projection: sent[0].projection ?? null,
        txnNumber: sent[0].txnNumber ?? null,
      }).toStrictEqual({
        find: 'referralprogrammes',
        filter: {},
        limit: 1,
        sort: null,
        projection: null,
        txnNumber: null,
      });
    });
  },
);
