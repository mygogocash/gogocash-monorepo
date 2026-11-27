import mongoose, { type Connection } from 'mongoose';

import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  ReferralClaim,
  ReferralClaimSchema,
} from 'src/user/schemas/referral-claim.schema';

import { MongoQuestTaskAwardsAdapter } from './quest-task-awards.mongo.adapter';
import {
  describeQuestTaskAwardsPortContract,
  type AwardTable,
  type QuestTaskAwardsContractHarness,
} from './quest-task-awards.port.contract';
import {
  QuestContribution,
  QuestContributionSchema,
} from './schemas/quest-contribution.schema';
import {
  QuestConversionState,
  QuestConversionStateSchema,
} from './schemas/quest-conversion-state.schema';
import {
  QuestEventIngestion,
  QuestEventIngestionSchema,
} from './schemas/quest-event-ingestion.schema';
import {
  QuestTaskProgress,
  QuestTaskProgressSchema,
} from './schemas/quest-task-progress.schema';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoQuestTaskAwardsAdapter on a real MongoDB (#6403 Part 9a)',
  () => {
    jest.setTimeout(120_000);
    const database = `quest_task_awards_p9_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let names: Record<AwardTable, string>;
    let port: MongoQuestTaskAwardsAdapter;
    let broken: MongoQuestTaskAwardsAdapter;
    let transactions: MongoTransactionAdapter;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const offers = connection.model(Offer.name, OfferSchema);
      const quests = connection.model(Quest.name, QuestSchema);
      const users = connection.model(User.name, UserSchema);
      const memberships = connection.model(Membership.name, MembershipSchema);
      const points = connection.model(Point.name, PointSchema);
      const ingestions = connection.model(
        QuestEventIngestion.name,
        QuestEventIngestionSchema,
      );
      const progress = connection.model(
        QuestTaskProgress.name,
        QuestTaskProgressSchema,
      );
      const contributions = connection.model(
        QuestContribution.name,
        QuestContributionSchema,
      );
      const conversions = connection.model(
        QuestConversionState.name,
        QuestConversionStateSchema,
      );
      const claims = connection.model(ReferralClaim.name, ReferralClaimSchema);
      const brands = connection.model(Brand.name, BrandSchema);
      const models = [
        quests,
        users,
        memberships,
        points,
        ingestions,
        progress,
        contributions,
        conversions,
        claims,
        brands,
        offers,
      ];
      for (const model of models) {
        await model.createCollection();
        await model.createIndexes();
      }
      names = {
        quests: quests.collection.collectionName,
        users: users.collection.collectionName,
        memberships: memberships.collection.collectionName,
        points: points.collection.collectionName,
        ingestions: ingestions.collection.collectionName,
        progress: progress.collection.collectionName,
        contributions: contributions.collection.collectionName,
        conversions: conversions.collection.collectionName,
        claims: claims.collection.collectionName,
        brands: brands.collection.collectionName,
        offers: offers.collection.collectionName,
      };
      await createFailingView(
        connection,
        ingestions.collection.collectionName,
        'awards_p9_failing',
      );
      const failing = (name: string, schema: mongoose.Schema) =>
        connection.model(`${name}P9Failing`, schema, 'awards_p9_failing');
      port = new MongoQuestTaskAwardsAdapter(
        quests as never,
        users as never,
        memberships as never,
        points as never,
        ingestions as never,
        progress as never,
        contributions as never,
        conversions as never,
        claims as never,
        brands as never,
      );
      broken = new MongoQuestTaskAwardsAdapter(
        failing(Quest.name, QuestSchema) as never,
        failing(User.name, UserSchema) as never,
        failing(Membership.name, MembershipSchema) as never,
        failing(Point.name, PointSchema) as never,
        failing(QuestEventIngestion.name, QuestEventIngestionSchema) as never,
        failing(QuestTaskProgress.name, QuestTaskProgressSchema) as never,
        failing(QuestContribution.name, QuestContributionSchema) as never,
        failing(QuestConversionState.name, QuestConversionStateSchema) as never,
        failing(ReferralClaim.name, ReferralClaimSchema) as never,
        failing(Brand.name, BrandSchema) as never,
      );
      transactions = new MongoTransactionAdapter(connection);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const harness = (): QuestTaskAwardsContractHarness => ({
      port: () => port,
      transactions: () => transactions,
      reset: async () => {
        await Promise.all(
          Object.values(names).map((name) =>
            connection.collection(name).deleteMany({}),
          ),
        );
      },
      seed: async (table, row) => {
        await connection.collection(names[table]).insertOne({ ...row });
      },
      stored: async (table) => {
        const rows = await connection
          .collection(names[table])
          .find({})
          .toArray();
        return rows.map((row) => {
          const copy = { ...row } as Record<string, unknown>;
          delete copy.__v;
          return copy;
        });
      },
      brokenPort: () => broken,
      refuse: async (table, run) => {
        await connection.db!.command({
          collMod: names[table],
          validator: {
            $jsonSchema: {
              bsonType: 'object',
              required: ['no_stored_row_has_this_field'],
            },
          },
          validationLevel: 'strict',
          validationAction: 'error',
        });
        try {
          await run();
        } finally {
          await connection.db!.command({
            collMod: names[table],
            validator: {},
            validationLevel: 'off',
          });
        }
      },
    });

    describeQuestTaskAwardsPortContract('mongodb', harness);
  },
);
