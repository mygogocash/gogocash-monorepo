import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoPolicyAggregateAdapter } from './policy-aggregate.mongo.adapter';
import {
  describePolicyAggregatePortContract,
  type PolicyAggregateCollection,
} from './policy-aggregate.port.contract';
import {
  PolicyCategorySource,
  PolicyCategorySourceSchema,
} from './schemas/policy-category-source.schema';
import {
  PolicyLifecycleCommand,
  PolicyLifecycleCommandSchema,
} from './schemas/policy-lifecycle-command.schema';
import { Policy, PolicySchema } from './schemas/policy.schema';

/**
 * #6462 Part 12. The policy aggregate port on a real replica set. A failing
 * view is the store failure (this server has no fail points), and the broken
 * port's capability probe runs on a connection that was closed. The unique
 * keys are the server's own (`createIndexes`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

describeLocalMongo(
  'MongoPolicyAggregateAdapter on a real MongoDB (#6462 Part 12)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_policy_aggregate_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let closed: Connection;
    let categories: Model<Category>;
    let policies: Model<Policy>;
    let commands: Model<PolicyLifecycleCommand>;
    let sources: Model<PolicyCategorySource>;
    let broken: MongoPolicyAggregateAdapter;

    async function failing<T>(
      model: Model<T>,
      name: string,
      schema: mongoose.Schema<T>,
    ): Promise<Model<T>> {
      const view = `${model.collection.name}_failing`;
      await createFailingView(connection, model.collection.name, view);
      return connection.model<T>(name, schema, view);
    }

    const models = (): Record<PolicyAggregateCollection, Model<unknown>> => ({
      commands: commands as Model<unknown>,
      categories: categories as Model<unknown>,
      policies: policies as Model<unknown>,
      sources: sources as Model<unknown>,
    });

    async function reset(): Promise<void> {
      for (const model of Object.values(models())) {
        await model.collection.deleteMany({});
      }
    }

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      categories = connection.model(Category.name, CategorySchema);
      policies = connection.model(Policy.name, PolicySchema);
      commands = connection.model(
        PolicyLifecycleCommand.name,
        PolicyLifecycleCommandSchema,
      );
      sources = connection.model(
        PolicyCategorySource.name,
        PolicyCategorySourceSchema,
      );
      for (const model of Object.values(models())) {
        await model.createCollection();
        await model.createIndexes();
      }
      closed = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          serverSelectionTimeoutMS: 2_000,
        })
        .asPromise();
      await closed.close();
      broken = new MongoPolicyAggregateAdapter(
        closed,
        await failing(categories, 'CategoryFailing', CategorySchema),
        await failing(policies, 'PolicyFailing', PolicySchema),
        await failing(
          commands,
          'PolicyLifecycleCommandFailing',
          PolicyLifecycleCommandSchema,
        ),
        await failing(
          sources,
          'PolicyCategorySourceFailing',
          PolicyCategorySourceSchema,
        ),
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describePolicyAggregatePortContract('mongo', () => ({
      port: () =>
        new MongoPolicyAggregateAdapter(
          connection,
          categories,
          policies,
          commands,
          sources,
        ),
      transactions: () => new MongoTransactionAdapter(connection),
      brokenPort: () => broken,
      reset,
      newId: () => new Types.ObjectId(),
      idText: (id) => String(id),
      store: async (collection, rows: Row[], tx) => {
        const target = models()[collection].collection;
        for (const row of rows) {
          await target.insertOne(
            row,
            tx ? { session: mongoSessionOf(tx) } : undefined,
          );
        }
      },
      rows: (collection) =>
        models()
          [collection].collection.find({}, { sort: { _id: 1 } })
          .toArray(),
    }));

    describe('on MongoDB only', () => {
      beforeEach(reset);

      it('pins the collections and the unique keys the contract and the fake rely on', async () => {
        expect(
          Object.values(models()).map((model) => model.collection.name),
        ).toEqual([
          'policy_lifecycle_commands',
          'categories',
          'policies',
          'policy_category_sources',
        ]);
        const unique = async (model: Model<unknown>) =>
          (await model.collection.indexes())
            .filter((index) => index.unique)
            .map((index) => ({
              key: index.key,
              partial: index.partialFilterExpression,
            }));
        expect(await unique(models().commands)).toEqual([
          { key: { request_key: 1 }, partial: undefined },
        ]);
        expect(await unique(models().policies)).toEqual([
          { key: { category_id: 1 }, partial: undefined },
        ]);
        expect(await unique(models().sources)).toEqual([
          { key: { source: 1, source_key: 1 }, partial: undefined },
        ]);
        expect(await unique(models().categories)).toEqual(
          expect.arrayContaining([
            { key: { name: 1 }, partial: undefined },
            {
              key: { name_normalized: 1 },
              partial: { name_normalized: { $type: 'string' } },
            },
          ]),
        );
      });
    });
  },
);
