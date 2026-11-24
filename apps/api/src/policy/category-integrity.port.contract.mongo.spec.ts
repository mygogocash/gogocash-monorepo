import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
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
import {
  PolicyLifecycleCommand,
  PolicyLifecycleCommandSchema,
} from './schemas/policy-lifecycle-command.schema';
import { Policy, PolicySchema } from './schemas/policy.schema';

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
    let policies: Model<Policy>;
    let commands: Model<PolicyLifecycleCommand>;
    let broken: MongoCategoryIntegrityAdapter;

    const adapter = () =>
      new MongoCategoryIntegrityAdapter(
        categories,
        offers,
        sources,
        states,
        policies,
        commands,
      );

    async function reset(): Promise<void> {
      await Promise.all(
        [categories, offers, sources, states, policies, commands].map((model) =>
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
      policies = connection.model(Policy.name, PolicySchema);
      commands = connection.model(
        PolicyLifecycleCommand.name,
        PolicyLifecycleCommandSchema,
      );
      // The unique keys are the server's own. Offers are only read here.
      for (const model of [categories, sources, states, policies, commands]) {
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
        (await failing(policies, 'PolicyFailing', PolicySchema)) as never,
        (await failing(
          commands,
          'PolicyLifecycleCommandFailing',
          PolicyLifecycleCommandSchema,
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
      storePolicies: (rows) => store(policies, rows),
      storeCommands: (rows) => store(commands, rows),
      categoryRows: () => rowsOf(categories),
      aliasRows: () => rowsOf(sources),
      policyRows: () => rowsOf(policies),
      commandRows: () => rowsOf(commands),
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
          policies.collection.name,
          commands.collection.name,
        ]).toEqual([
          'categories',
          'offers',
          'policy_category_sources',
          'policy_integrity_states',
          'policies',
          'policy_lifecycle_commands',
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
        expect(await unique(policies)).toEqual([
          { key: { category_id: 1 }, partialFilterExpression: undefined },
        ]);
        expect(await unique(commands)).toEqual([
          { key: { request_key: 1 }, partialFilterExpression: undefined },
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
            policies,
            commands,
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

      it("the reference-count reads with a token of the caller's own transaction read inside it (#6462 Part 10)", async () => {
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
            const tx = mongoTokenFor(session);
            seen = {
              names: await adapter().categoryNames(id, tx),
              keys: await adapter().aliasKeys(id, tx),
              direct: await adapter().offerIdsByPolicyCategory(text, tx),
              normalized: await adapter().offerIdsByNormalizedCategory(
                ['fresh finds'],
                tx,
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

      // #6462 Part 9: the rename reservation's and the assignment's twins.

      it("the Part 9 caller-session reads answer the port's reads, inside the caller's own transaction", async () => {
        const travel = new Types.ObjectId();
        const food = new Types.ObjectId();
        await store(categories, [
          {
            _id: travel,
            name: 'Travel Deals',
            name_normalized: 'travel deals',
            lifecycle_status: 'active',
            revision: 3,
          },
        ]);
        await store(sources, [
          {
            _id: new Types.ObjectId(),
            category_id: food,
            source: 'legacy',
            source_key: 'old deals',
            request_key: 'seeded-1',
            active: false,
            tombstoned: true,
            revision: 1,
          },
          {
            _id: new Types.ObjectId(),
            category_id: food,
            source: 'policy-admin',
            source_key: 'paused',
            request_key: 'seeded-2',
            active: false,
            tombstoned: false,
            revision: 1,
          },
        ]);
        const session = await connection.startSession();
        try {
          let seen: unknown;
          await session.withTransaction(async () => {
            // The caller's own uncommitted rows: only its session sees them.
            await categories.create(
              [
                {
                  _id: food,
                  name: 'Food',
                  name_normalized: 'food',
                  lifecycle_status: 'active',
                  revision: 2,
                },
              ],
              { session },
            );
            await sources.create(
              [
                {
                  category_id: food,
                  source: 'involve',
                  source_key: 'snacks',
                  request_key: 'caller',
                },
              ],
              { session },
            );
            seen = {
              other: await adapter().otherCategoryByNormalizedNameInSession(
                travel,
                'food',
                session,
              ),
              tombstoned: await adapter().tombstonedAliasInSession(
                'old deals',
                session,
              ),
              inactive: await adapter().inactiveAliasInSession(
                'paused',
                session,
              ),
              otherAlias: await adapter().aliasOfAnotherCategoryInSession(
                'snacks',
                travel,
                session,
              ),
              retained: await adapter().retainedAliasInSession(
                'snacks',
                session,
              ),
              outside: await adapter().otherCategoryByNormalizedNameInSession(
                travel,
                'food',
                undefined as never,
              ),
            };
          });
          expect(seen).toEqual({
            other: expect.objectContaining({ _id: food, revision: 2 }),
            tombstoned: expect.objectContaining({ source_key: 'old deals' }),
            inactive: expect.objectContaining({ source_key: 'paused' }),
            otherAlias: expect.objectContaining({ source_key: 'snacks' }),
            retained: expect.objectContaining({ source_key: 'snacks' }),
            outside: null,
          });
        } finally {
          await session.endSession();
        }
      });

      it("the Part 9 caller-session writes commit and roll back with the caller's own transaction", async () => {
        const travel = new Types.ObjectId();
        await store(categories, [
          {
            _id: travel,
            name: 'Travel Deals',
            name_normalized: 'travel deals',
            lifecycle_status: 'active',
            revision: 3,
          },
        ]);
        const writeAll = (session: mongoose.ClientSession) =>
          Promise.all([]).then(async () => {
            await adapter().touchActiveCategoryInSession(travel, session);
            await adapter().touchActiveCategoryByNameInSession(
              'travel deals',
              session,
            );
            await adapter().reserveLegacyAliasInSession(
              {
                category_id: travel,
                source_key: 'trips',
                request_key: 'legacy-category-rename:r',
              },
              session,
            );
          });
        const before = { categories: await rowsOf(categories), sources: [] };

        const lost = await connection.startSession();
        try {
          await expect(
            lost.withTransaction(async () => {
              await writeAll(lost);
              throw new Error('the caller loses its own write');
            }),
          ).rejects.toThrow('the caller loses its own write');
        } finally {
          await lost.endSession();
        }
        expect({
          categories: await rowsOf(categories),
          sources: await rowsOf(sources),
        }).toEqual(before);

        const kept = await connection.startSession();
        try {
          await kept.withTransaction(() => writeAll(kept));
        } finally {
          await kept.endSession();
        }
        expect(await rowsOf(categories)).toEqual([
          expect.objectContaining({ _id: travel, revision: 5 }),
        ]);
        expect(await rowsOf(sources)).toEqual([
          expect.objectContaining({
            category_id: travel,
            source: 'legacy',
            source_key: 'trips',
            request_key: 'legacy-category-rename:r',
            active: true,
            tombstoned: false,
            revision: 1,
          }),
        ]);
      });

      it('the Part 9 caller-session methods read and write at once with a session that holds no transaction, as the service did', async () => {
        const travel = new Types.ObjectId();
        await store(categories, [
          {
            _id: travel,
            name: 'Travel Deals',
            name_normalized: 'travel deals',
            lifecycle_status: 'active',
            revision: 3,
          },
        ]);
        const session = await connection.startSession();
        try {
          await expect(
            adapter().touchActiveCategoryInSession(travel, session),
          ).resolves.toMatchObject({ revision: 4 });
          await adapter().reserveLegacyAliasInSession(
            { category_id: travel, source_key: 'trips', request_key: 'r' },
            session,
          );
        } finally {
          await session.endSession();
        }
        expect(await rowsOf(categories)).toEqual([
          expect.objectContaining({ revision: 4 }),
        ]);
        expect(await rowsOf(sources)).toEqual([
          expect.objectContaining({ source_key: 'trips' }),
        ]);
      });

      it('the Part 9 caller-session methods throw for a broken store, and a refused write leaves as the store threw it', async () => {
        const session = await connection.startSession();
        try {
          for (const call of [
            () =>
              broken.otherCategoryByNormalizedNameInSession(
                new Types.ObjectId(),
                'k',
                session,
              ),
            () => broken.tombstonedAliasInSession('k', session),
            () => broken.inactiveAliasInSession('k', session),
            () =>
              broken.aliasOfAnotherCategoryInSession(
                'k',
                new Types.ObjectId(),
                session,
              ),
            () => broken.retainedAliasInSession('k', session),
            () =>
              broken.touchActiveCategoryInSession(
                new Types.ObjectId(),
                session,
              ),
            () => broken.touchActiveCategoryByNameInSession('k', session),
            () =>
              broken.reserveLegacyAliasInSession(
                {
                  category_id: new Types.ObjectId(),
                  source_key: 'k',
                  request_key: 'r',
                },
                session,
              ),
          ]) {
            await expect(call()).rejects.toMatchObject({
              code: expect.any(Number),
            });
          }
        } finally {
          await session.endSession();
        }
        await connection.db!.command({
          collMod: sources.collection.name,
          validator: { source_key: { $ne: 'refused' } },
          validationLevel: 'strict',
          validationAction: 'error',
        });
        try {
          const caught = await adapter()
            .reserveLegacyAliasInSession(
              {
                category_id: new Types.ObjectId(),
                source_key: 'refused',
                request_key: 'r',
              },
              undefined as never,
            )
            .catch((error: unknown) => error);
          expect(caught).not.toBeInstanceOf(DuplicateKeyError);
          expect(caught).toMatchObject({ code: 121, name: 'MongoServerError' });
        } finally {
          await connection.db!.command({
            collMod: sources.collection.name,
            validator: {},
          });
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
