import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoCategoryIntegrityAdapter } from './category-integrity.mongo.adapter';
import { describeCategoryIntegrityPortContract } from './category-integrity.port.contract';
import {
  PolicyCategorySource,
  PolicyCategorySourceSchema,
} from './schemas/policy-category-source.schema';
import {
  PolicyIntegrityState,
  PolicyIntegrityStateSchema,
} from './schemas/policy-integrity-state.schema';

/**
 * #6462 Part 8. The category integrity port on a real replica set. A failing
 * view is the store failure: this server has no fail points.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

function withoutBookkeeping(row: Row): Row {
  const copy = { ...row };
  delete copy.createdAt;
  delete copy.updatedAt;
  delete copy.__v;
  return copy;
}

describeLocalMongo(
  'MongoCategoryIntegrityAdapter on a real MongoDB (#6462 Part 8)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_category_integrity_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let categories: Model<Category>;
    let offers: Model<Offer>;
    let sources: Model<PolicyCategorySource>;
    let states: Model<PolicyIntegrityState>;
    let broken: MongoCategoryIntegrityAdapter;

    const adapter = () =>
      new MongoCategoryIntegrityAdapter(categories, offers, sources, states);

    async function reset(): Promise<void> {
      await Promise.all(
        [categories, offers, sources, states].map((model) =>
          model.collection.deleteMany({}),
        ),
      );
    }

    async function rowsOf(model: Model<any>): Promise<Row[]> {
      const rows = await model.collection
        .find({}, { sort: { _id: 1 } })
        .toArray();
      return rows.map((row) => withoutBookkeeping(row));
    }

    async function store(model: Model<any>, rows: Row[]): Promise<void> {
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
      offers = connection.model(Offer.name, OfferSchema);
      sources = connection.model(
        PolicyCategorySource.name,
        PolicyCategorySourceSchema,
      );
      states = connection.model(
        PolicyIntegrityState.name,
        PolicyIntegrityStateSchema,
      );
      // The unique keys are the server's own. Offers are only read here.
      for (const model of [categories, sources, states]) {
        await model.createCollection();
        await model.createIndexes();
      }
      await offers.createCollection();
      const failing = async (
        model: Model<any>,
        name: string,
        schema: mongoose.Schema,
      ) => {
        const view = `${model.collection.name}_failing`;
        await createFailingView(connection, model.collection.name, view);
        return connection.model(name, schema, view);
      };
      broken = new MongoCategoryIntegrityAdapter(
        (await failing(categories, 'CategoryFailing', CategorySchema)) as never,
        (await failing(offers, 'OfferFailing', OfferSchema)) as never,
        (await failing(
          sources,
          'PolicyCategorySourceFailing',
          PolicyCategorySourceSchema,
        )) as never,
        (await failing(
          states,
          'PolicyIntegrityStateFailing',
          PolicyIntegrityStateSchema,
        )) as never,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeCategoryIntegrityPortContract('mongo', () => ({
      port: adapter,
      transactions: () => new MongoTransactionAdapter(connection),
      brokenPort: () => broken,
      reset,
      newId: () => new Types.ObjectId(),
      sameId: (left, right) =>
        left instanceof Types.ObjectId &&
        right instanceof Types.ObjectId &&
        left.equals(right),
      idText: (id) => (id as Types.ObjectId).toHexString(),
      storeLatches: (rows) => store(states, rows),
      storeCategories: (rows) => store(categories, rows),
      storeAliases: (rows) => store(sources, rows),
      storeOffers: (rows) => store(offers, rows),
      categoryRows: () => rowsOf(categories),
      aliasRows: () => rowsOf(sources),
      withoutBookkeeping,
    }));

    describe('on MongoDB only', () => {
      beforeEach(reset);

      it('pins the collections and the unique keys the contract relies on', async () => {
        expect([
          categories.collection.name,
          offers.collection.name,
          sources.collection.name,
          states.collection.name,
        ]).toEqual([
          'categories',
          'offers',
          'policy_category_sources',
          'policy_integrity_states',
        ]);
        const unique = async (model: Model<any>) =>
          (await model.collection.indexes())
            .filter((index) => index.unique)
            .map((index) => ({
              key: index.key,
              partialFilterExpression: index.partialFilterExpression,
            }));
        expect(await unique(categories)).toEqual(
          expect.arrayContaining([
            { key: { name: 1 }, partialFilterExpression: undefined },
            {
              key: { name_normalized: 1 },
              partialFilterExpression: { name_normalized: { $type: 'string' } },
            },
          ]),
        );
        expect(await unique(sources)).toEqual([
          {
            key: { source: 1, source_key: 1 },
            partialFilterExpression: undefined,
          },
        ]);
        expect(await unique(states)).toEqual([
          { key: { key: 1 }, partialFilterExpression: undefined },
        ]);
      });

      it('reads the latch from the primary, where a plain read of a model that reads from a secondary finds no server', async () => {
        await store(states, [
          {
            _id: new Types.ObjectId(),
            key: 'category-integrity',
            status: 'ready',
          },
        ]);
        const secondary = await mongoose
          .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 1_500,
          })
          .asPromise();
        try {
          // The model's own default read preference is a secondary; only a
          // query that asks for the primary overrides it.
          const schema = PolicyIntegrityStateSchema.clone();
          schema.set('read', 'secondary');
          const model = secondary.model(
            PolicyIntegrityState.name,
            schema,
          ) as unknown as Model<PolicyIntegrityState>;
          const onSecondary = new MongoCategoryIntegrityAdapter(
            categories,
            offers,
            sources,
            model,
          );

          await expect(onSecondary.activationLatch()).resolves.toMatchObject({
            status: 'ready',
          });
          // The control: this one-member replica set has no secondary, so a
          // read that does not ask for the primary finds no server.
          await expect(
            model.findOne({ key: 'category-integrity' }).lean(),
          ).rejects.toThrow(/selection|secondary|No server/i);
        } finally {
          await secondary.close();
        }
      });

      it('reads inside a run see its uncommitted writes, and reads without the token do not', async () => {
        const id = new Types.ObjectId();
        const seen = await new MongoTransactionAdapter(connection).run(
          async (tx) => {
            await adapter().insertCategory(
              {
                _id: id,
                name: 'Fresh Finds',
                name_normalized: 'fresh finds',
                lifecycle_status: 'active',
                revision: 1,
              },
              tx,
            );
            await adapter().reserveLegacyAlias(
              { category_id: id, source_key: 'fresh finds', request_key: 'r' },
              tx,
            );
            return {
              inside: {
                names: await adapter().categoryNames(id, tx),
                keys: await adapter().aliasKeys(id, tx),
              },
              outside: {
                names: await adapter().categoryNames(id),
                keys: await adapter().aliasKeys(id),
              },
            };
          },
        );

        expect(seen).toEqual({
          inside: {
            names: {
              _id: id,
              name: 'Fresh Finds',
              name_normalized: 'fresh finds',
            },
            keys: ['fresh finds'],
          },
          outside: { names: null, keys: [] },
        });
      });

      it("the caller-session reads answer the port's reads, inside the caller's own transaction", async () => {
        const id = new Types.ObjectId();
        const text = id.toHexString();
        const offerIds = [new Types.ObjectId(), new Types.ObjectId()];
        await store(offers, [
          { _id: offerIds[0], policy_category_id: text },
          { _id: offerIds[1], categories_normalized: ['fresh finds'] },
        ]);
        const session = await connection.startSession();
        try {
          let seen: unknown;
          await session.withTransaction(async () => {
            await categories.create(
              [
                {
                  _id: id,
                  name: 'Fresh Finds',
                  name_normalized: 'fresh finds',
                },
              ],
              { session },
            );
            await sources.create(
              [
                {
                  category_id: id,
                  source: 'legacy',
                  source_key: 'fresh finds',
                  request_key: 'caller',
                },
              ],
              { session },
            );
            seen = {
              names: await adapter().categoryNamesInSession(id, session),
              keys: await adapter().aliasKeysInSession(id, session),
              direct: await adapter().offerIdsByPolicyCategoryInSession(
                text,
                session,
              ),
              normalized: await adapter().offerIdsByNormalizedCategoryInSession(
                ['fresh finds'],
                session,
              ),
              portOutside: await adapter().categoryNames(id),
            };
          });
          expect(seen).toEqual({
            names: {
              _id: id,
              name: 'Fresh Finds',
              name_normalized: 'fresh finds',
            },
            keys: ['fresh finds'],
            direct: [offerIds[0]],
            normalized: [offerIds[1]],
            portOutside: null,
          });
        } finally {
          await session.endSession();
        }
      });

      it('the caller-session reads throw for a broken store', async () => {
        const session = await connection.startSession();
        try {
          for (const read of [
            () => broken.categoryNamesInSession(new Types.ObjectId(), session),
            () => broken.aliasKeysInSession(new Types.ObjectId(), session),
            () => broken.offerIdsByPolicyCategoryInSession('text', session),
            () => broken.offerIdsByNormalizedCategoryInSession(['k'], session),
          ]) {
            await expect(read()).rejects.toMatchObject({
              code: expect.any(Number),
            });
          }
        } finally {
          await session.endSession();
        }
      });

      it("a duplicate keeps the store's own E11000 as its cause", async () => {
        await store(categories, [
          {
            _id: new Types.ObjectId(),
            name: 'Other',
            name_normalized: 'taken',
          },
        ]);

        const caught = await new MongoTransactionAdapter(connection)
          .run((tx) =>
            adapter().insertCategory(
              {
                _id: new Types.ObjectId(),
                name: 'Taken',
                name_normalized: 'taken',
                lifecycle_status: 'active',
                revision: 1,
              },
              tx,
            ),
          )
          .catch((error: unknown) => error);

        expect(caught).toBeInstanceOf(DuplicateKeyError);
        expect((caught as DuplicateKeyError).cause).toMatchObject({
          code: 11000,
          keyPattern: { name_normalized: 1 },
        });
      });

      it("the legacy create's duplicate is the store's E11000 on the name, answered as duplicate", async () => {
        await store(categories, [{ _id: new Types.ObjectId(), name: 'Taken' }]);
        const create = jest.spyOn(categories, 'create');

        await expect(adapter().createLegacyCategory('Taken')).resolves.toEqual({
          outcome: 'duplicate',
        });

        expect(create).toHaveBeenCalledTimes(1);
        expect(create).toHaveBeenCalledWith({ name: 'Taken' });
        create.mockRestore();
      });
    });
  },
);
