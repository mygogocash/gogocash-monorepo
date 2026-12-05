import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from 'src/point/schemas/referral-programme.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoReferralAdapter } from './referral.mongo.adapter';
import { describeReferralPortContract } from './referral.port.contract';
import {
  ReferralVisit,
  ReferralVisitSchema,
} from './schemas/referral-visit.schema';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;

describeMongo('MongoReferralAdapter on a real replica set', () => {
  let connection: Connection;
  let visits: Model<ReferralVisit>;
  let programmes: Model<ReferralProgramme>;
  let refusedVisits: Model<ReferralVisit>;
  let refusedProgrammes: Model<ReferralProgramme>;

  beforeAll(async () => {
    jest.setTimeout(60_000);
    connection = await mongoose
      .createConnection(
        localMongoDatabaseUri(
          uri!,
          `referral_port_${process.pid}_${Date.now()}`,
        ),
        { autoIndex: false, autoCreate: false, monitorCommands: true },
      )
      .asPromise();
    visits = connection.model(ReferralVisit.name, ReferralVisitSchema);
    programmes = connection.model(
      ReferralProgramme.name,
      ReferralProgrammeSchema,
    );
    for (const model of [visits, programmes] as Model<unknown>[]) {
      await model.createCollection();
      await model.createIndexes();
    }
    await createFailingView(
      connection,
      'referralvisits',
      'referralvisits_refused',
    );
    await createFailingView(
      connection,
      'referralprogrammes',
      'referralprogrammes_refused',
    );
    refusedVisits = connection.model(
      'RefusedReferralVisit',
      ReferralVisitSchema,
      'referralvisits_refused',
    );
    refusedProgrammes = connection.model(
      'RefusedReferralProgramme',
      ReferralProgrammeSchema,
      'referralprogrammes_refused',
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  describeReferralPortContract('mongo', {
    port: () => new MongoReferralAdapter(visits, programmes),
    brokenPort: () =>
      new MongoReferralAdapter(refusedVisits, refusedProgrammes),
    withoutProgramme: () => new MongoReferralAdapter(visits),
    reset: async () => {
      await visits.collection.deleteMany({});
      await programmes.collection.deleteMany({});
    },
    seedVisits: async (rows) => {
      await visits.collection.insertMany(rows);
    },
    seedProgrammes: async (rows) => {
      await programmes.collection.insertMany(rows);
    },
  });

  it('reads the collections the schemas name, with their unique fences', async () => {
    expect(visits.collection.name).toBe('referralvisits');
    expect(programmes.collection.name).toBe('referralprogrammes');
    const indexes = await visits.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'referral_visit_view_code',
          unique: true,
        }),
      ]),
    );
  });

  it('sends the commands the helpers and the service sent before the move', async () => {
    const member = new Types.ObjectId('646704a00000000000000100');
    const seen: Record<string, unknown>[] = [];
    const listen = (event: {
      commandName: string;
      command: Record<string, unknown>;
    }) => {
      if (['find', 'distinct'].includes(event.commandName)) {
        const { find, distinct, filter, key, query, projection, limit } =
          event.command;
        seen.push(
          Object.fromEntries(
            Object.entries({
              find,
              distinct,
              filter,
              key,
              query,
              projection,
              limit,
            }).filter(([, value]) => value !== undefined),
          ),
        );
      }
    };
    const port = new MongoReferralAdapter(visits, programmes);
    connection.on('commandStarted', listen);
    try {
      await port.findVisitsConvertedBy(member);
      await port.findAnonymousVisitsOfView('view-a');
      await port.listConvertedMemberIds();
      await port.readProgrammePayoutHold();
    } finally {
      connection.off('commandStarted', listen);
    }
    expect(seen).toStrictEqual([
      { find: 'referralvisits', filter: { converted_user_id: member } },
      {
        find: 'referralvisits',
        filter: { converted_user_id: { $exists: false }, view_id: 'view-a' },
      },
      {
        distinct: 'referralvisits',
        key: 'converted_user_id',
        query: { converted_user_id: { $exists: true } },
      },
      {
        find: 'referralprogrammes',
        filter: {},
        projection: { referral_bonus_paused: 1 },
        limit: 1,
      },
    ]);
  });
});
