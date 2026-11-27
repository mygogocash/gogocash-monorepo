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

import { MongoPolicyAdapter } from './policy.mongo.adapter';
import { describePolicyPortContract } from './policy.port.contract';
import { Policy, PolicySchema } from './schemas/policy.schema';

/**
 * #6462 Part 11. The policy port on a real replica set. A failing view is
 * the store failure: this server has no fail points. The unique keys are
 * the server's own (`createIndexes`); the contract's held terms template is
 * one more unique index, dropped by `reset`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const HELD_TEMPLATE_INDEX = 'contract_held_terms_template';

describeLocalMongo(
  'MongoPolicyAdapter on a real MongoDB (#6462 Part 11)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_policy_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let categories: Model<Category>;
    let policies: Model<Policy>;
    let broken: MongoPolicyAdapter;
    let brokenPolicies: MongoPolicyAdapter;

    async function failing<T>(
      model: Model<T>,
      name: string,
      schema: mongoose.Schema<T>,
    ): Promise<Model<T>> {
      const view = `${model.collection.name}_failing`;
      await createFailingView(connection, model.collection.name, view);
      return connection.model<T>(name, schema, view);
    }

    async function reset(): Promise<void> {
      await categories.collection.deleteMany({});
      await policies.collection.deleteMany({});
      if (await policies.collection.indexExists(HELD_TEMPLATE_INDEX)) {
        await policies.collection.dropIndex(HELD_TEMPLATE_INDEX);
      }
    }

    async function store<T>(model: Model<T>, rows: Row[]): Promise<void> {
      if (rows.length > 0) await model.collection.insertMany(rows);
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
      await categories.createCollection();
      await categories.createIndexes();
      await policies.createCollection();
      await policies.createIndexes();
      const failingCategories = await failing(
        categories,
        'CategoryFailing',
        CategorySchema,
      );
      const failingPolicies = await failing(
        policies,
        'PolicyFailing',
        PolicySchema,
      );
      broken = new MongoPolicyAdapter(failingPolicies, failingCategories);
      brokenPolicies = new MongoPolicyAdapter(failingPolicies, categories);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describePolicyPortContract('mongo', () => ({
      port: () => new MongoPolicyAdapter(policies, categories),
      transactions: () => new MongoTransactionAdapter(connection),
      brokenPort: () => broken,
      brokenPoliciesPort: () => brokenPolicies,
      reset,
      newId: () => new Types.ObjectId(),
      idText: (id) => String(id),
      storeCategories: (rows) => store(categories, rows),
      storePolicies: (rows) => store(policies, rows),
      storeCategoryIn: async (tx, row) => {
        await categories.collection.insertOne(row, {
          session: mongoSessionOf(tx),
        });
      },
      policyRows: () =>
        policies.collection.find({}, { sort: { _id: 1 } }).toArray(),
      holdTermsTemplate: async (templateId) => {
        await policies.collection.createIndex(
          { 'terms.template_id': 1 },
          {
            name: HELD_TEMPLATE_INDEX,
            unique: true,
            partialFilterExpression: { 'terms.template_id': { $exists: true } },
          },
        );
        await policies.collection.insertOne({
          _id: new Types.ObjectId(),
          category_id: new Types.ObjectId(),
          terms: {
            primary_locale: 'en',
            translations: { en: 'held' },
            template_id: templateId,
          },
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      },
    }));

    describe('on MongoDB only', () => {
      beforeEach(reset);

      it('pins the collections and the unique keys the contract and the fake rely on', async () => {
        expect([categories.collection.name, policies.collection.name]).toEqual([
          'categories',
          'policies',
        ]);
        const unique = async <T>(model: Model<T>) =>
          (await model.collection.indexes())
            .filter((index) => index.unique)
            .map((index) => ({
              key: index.key,
              partial: index.partialFilterExpression,
            }));
        expect(await unique(policies)).toEqual([
          { key: { category_id: 1 }, partial: undefined },
        ]);
        expect(await unique(categories)).toEqual(
          expect.arrayContaining([{ key: { name: 1 }, partial: undefined }]),
        );
      });
    });
  },
);
