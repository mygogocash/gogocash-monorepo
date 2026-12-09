import 'reflect-metadata';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  TRANSACTION_PORT_PROVIDER,
  mongoSessionOf,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { Category } from 'src/offer/schemas/category.schema';
import { Offer } from 'src/offer/schemas/offer.schema';

import { CategoryIntegrityModule } from './category-integrity.module';
import {
  CATEGORY_INTEGRITY_CALLER_SESSION_PROVIDER,
  MongoCategoryIntegrityAdapter,
} from './category-integrity.mongo.adapter';
import { CategoryIntegrityPort } from './category-integrity.port';
import { CategoryIntegrityService } from './category-integrity.service';
import { CategoryIntegrityCallerSession } from './category-integrity.session';
import { PolicyIntegrityFenceService } from './policy-integrity-fence.service';
import { PolicyMediaAssetRegistryService } from './policy-media-asset-registry.service';
import { PolicyMediaCleanupService } from './policy-media-cleanup.service';
import { PolicyCategorySource } from './schemas/policy-category-source.schema';
import { PolicyIntegrityState } from './schemas/policy-integrity-state.schema';
import { PolicyLifecycleCommand } from './schemas/policy-lifecycle-command.schema';
import { Policy } from './schemas/policy.schema';

/**
 * #6462 Part 8. The adapter's model tokens, the module's wiring, the
 * service's constructor, and the query chain of each method, which CI sees
 * without a replica set. Every other spec builds the adapter by hand, so a
 * token exchanged would pass them all. Each query is pinned with its keys in
 * main's order (`JSON.stringify` keeps the order; `toEqual` does not). #6462
 * Part 10 adds the policy and lifecycle command models and the lifecycle
 * run's queries, and the service asks Nest for no model at all.
 */

/** The tokens a class asks for with an `@Inject*` decorator, in parameter order. */
const injectedTokensOf = (cls: unknown): unknown[] =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, cls) ?? []) as {
      index: number;
      param: unknown;
    }[]
  )
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((dep) => dep.param);

type Call = { method: string; args: unknown[] };

/**
 * A model stand-in that records each query it builds, and every link of the
 * chain the adapter calls on it. A query answers `answer`, or rejects with
 * `failure`; `create` answers documents with `toObject`.
 */
function recordingModel(
  answer: unknown = null,
  failure?: unknown,
): { model: Record<string, unknown>; calls: Call[] } {
  const calls: Call[] = [];
  const settle = () =>
    failure === undefined ? Promise.resolve(answer) : Promise.reject(failure);
  const chained = (method: string, args: unknown[]) => {
    calls.push({ method, args });
    const query: Record<string, unknown> = {};
    for (const link of ['read', 'session', 'lean']) {
      query[link] = (...linkArgs: unknown[]) => {
        calls.push({ method: `.${link}`, args: linkArgs });
        return query;
      };
    }
    query.exec = () => {
      calls.push({ method: '.exec', args: [] });
      return settle();
    };
    query.then = (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => settle().then(onFulfilled, onRejected);
    return query;
  };
  const document = (row: unknown) => ({
    toObject: () => ({ ...(row as object) }),
  });
  const model = {
    findOne: (...args: unknown[]) => chained('findOne', args),
    findOneAndUpdate: (...args: unknown[]) => chained('findOneAndUpdate', args),
    updateMany: (...args: unknown[]) => chained('updateMany', args),
    distinct: (...args: unknown[]) => chained('distinct', args),
    deleteOne: (...args: unknown[]) => chained('deleteOne', args),
    deleteMany: (...args: unknown[]) => chained('deleteMany', args),
    create: async (...args: unknown[]) => {
      calls.push({ method: 'create', args });
      if (failure !== undefined) throw failure;
      return Array.isArray(args[0]) ? args[0].map(document) : document(args[0]);
    },
  };
  return { model, calls };
}

/** A session stand-in, and a token for an open transaction on it. */
function openRun() {
  const session = { name: 'the run session' };
  Object.defineProperty(session, 'transaction', { value: { isActive: true } });
  return { session, tx: mongoTokenFor(session as never) };
}

/** The calls with their arguments as JSON, so key order is part of the pin. */
const asJson = (calls: Call[]) =>
  calls.map((call) => `${call.method} ${JSON.stringify(call.args)}`);

function adapterOn(models: {
  categories?: Record<string, unknown>;
  offers?: Record<string, unknown>;
  sources?: Record<string, unknown>;
  states?: Record<string, unknown>;
  policies?: Record<string, unknown>;
  commands?: Record<string, unknown>;
}) {
  return new MongoCategoryIntegrityAdapter(
    (models.categories ?? {}) as never,
    (models.offers ?? {}) as never,
    (models.sources ?? {}) as never,
    (models.states ?? {}) as never,
    (models.policies ?? {}) as never,
    (models.commands ?? {}) as never,
  );
}

const CATEGORY_ID = new Types.ObjectId('646280000000000000090011');

describe('MongoCategoryIntegrityAdapter wiring (#6462 Part 8)', () => {
  it('asks for the category, offer, category source, integrity state, policy and lifecycle command models, in that order, and nothing else', () => {
    expect(injectedTokensOf(MongoCategoryIntegrityAdapter)).toEqual([
      getModelToken(Category.name),
      getModelToken(Offer.name),
      getModelToken(PolicyCategorySource.name),
      getModelToken(PolicyIntegrityState.name),
      getModelToken(Policy.name),
      getModelToken(PolicyLifecycleCommand.name),
    ]);
  });

  it('the category integrity module provides the adapter, the port, the caller session and the transaction port', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      CategoryIntegrityModule,
    ) as unknown[];
    expect(providers).toEqual(
      expect.arrayContaining([
        MongoCategoryIntegrityAdapter,
        expect.objectContaining({ provide: CategoryIntegrityPort }),
        CATEGORY_INTEGRITY_CALLER_SESSION_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
      ]),
    );
  });

  it('Nest gives the adapter each of its six models, behind the port and the caller session', async () => {
    // One stand-in per model name, so a field holding another model can be
    // told apart.
    const names = [
      Category.name,
      Offer.name,
      PolicyCategorySource.name,
      PolicyIntegrityState.name,
      Policy.name,
      PolicyLifecycleCommand.name,
    ];
    const moduleRef = await Test.createTestingModule({
      providers: [
        MongoCategoryIntegrityAdapter,
        {
          provide: CategoryIntegrityPort,
          useExisting: MongoCategoryIntegrityAdapter,
        },
        CATEGORY_INTEGRITY_CALLER_SESSION_PROVIDER,
        ...names.map((name) => ({
          provide: getModelToken(name),
          useValue: { __model: name },
        })),
      ],
    }).compile();
    const port = moduleRef.get(CategoryIntegrityPort);
    expect(port).toBeInstanceOf(MongoCategoryIntegrityAdapter);
    expect(port).toBe(moduleRef.get(MongoCategoryIntegrityAdapter));
    expect(moduleRef.get(CategoryIntegrityCallerSession)).toBe(port);
    const fields = port as unknown as Record<string, unknown>;
    expect({
      categoryModel: fields.categoryModel,
      offerModel: fields.offerModel,
      sourceModel: fields.sourceModel,
      stateModel: fields.stateModel,
      policyModel: fields.policyModel,
      commandModel: fields.commandModel,
    }).toEqual({
      categoryModel: { __model: Category.name },
      offerModel: { __model: Offer.name },
      sourceModel: { __model: PolicyCategorySource.name },
      stateModel: { __model: PolicyIntegrityState.name },
      policyModel: { __model: Policy.name },
      commandModel: { __model: PolicyLifecycleCommand.name },
    });
  });
});

describe('CategoryIntegrityService wiring (#6462 Parts 8 and 10)', () => {
  it('asks Nest for no connection and no model since #6462 Part 10', () => {
    expect(injectedTokensOf(CategoryIntegrityService)).toEqual([]);
    expect(injectedTokensOf(CategoryIntegrityService)).not.toContain(
      getConnectionToken(),
    );
  });

  it('only the three policy services, the port, the caller session and the transaction port', () => {
    const types = Reflect.getMetadata(
      'design:paramtypes',
      CategoryIntegrityService,
    ) as unknown[];
    expect(types).toEqual([
      PolicyMediaCleanupService,
      PolicyMediaAssetRegistryService,
      PolicyIntegrityFenceService,
      CategoryIntegrityPort,
      CategoryIntegrityCallerSession,
      TransactionPort,
    ]);
  });
});

describe('MongoCategoryIntegrityAdapter queries (#6462 Part 8)', () => {
  it('the latch read asks the primary for the state key, lean, with no session', async () => {
    const { model, calls } = recordingModel({ key: 'category-integrity' });

    await adapterOn({ states: model }).activationLatch();

    expect(asJson(calls)).toEqual([
      'findOne [{"key":"category-integrity"}]',
      '.read ["primary"]',
      '.lean []',
    ]);
  });

  it('the reference counts read the names with the projection, then distinct keys and offer ids, with no session', async () => {
    const categories = recordingModel();
    const sources = recordingModel([]);
    const offers = recordingModel([]);
    const adapter = adapterOn({
      categories: categories.model,
      sources: sources.model,
      offers: offers.model,
    });

    await adapter.categoryNames(CATEGORY_ID);
    await adapter.aliasKeys(CATEGORY_ID);
    await adapter.offerIdsByPolicyCategory(CATEGORY_ID.toHexString());
    await adapter.offerIdsByNormalizedCategory(['travel deals', 'trips']);

    expect(asJson(categories.calls)).toEqual([
      `findOne [{"_id":"${CATEGORY_ID.toHexString()}"},{"name_normalized":1,"name":1}]`,
      '.lean []',
    ]);
    expect(asJson(sources.calls)).toEqual([
      `distinct ["source_key",{"category_id":"${CATEGORY_ID.toHexString()}"}]`,
      '.exec []',
    ]);
    expect(asJson(offers.calls)).toEqual([
      `distinct ["_id",{"policy_category_id":"${CATEGORY_ID.toHexString()}"}]`,
      '.exec []',
      'distinct ["_id",{"categories_normalized":{"$in":["travel deals","trips"]}}]',
      '.exec []',
    ]);
  });

  it("each reference-count read with a token reads in the run's session", async () => {
    const { session, tx } = openRun();
    const categories = recordingModel();
    const sources = recordingModel([]);
    const offers = recordingModel([]);
    const adapter = adapterOn({
      categories: categories.model,
      sources: sources.model,
      offers: offers.model,
    });

    await adapter.categoryNames(CATEGORY_ID, tx);
    await adapter.aliasKeys(CATEGORY_ID, tx);
    await adapter.offerIdsByPolicyCategory('text', tx);
    await adapter.offerIdsByNormalizedCategory(['k'], tx);

    const sessions = [...categories.calls, ...sources.calls, ...offers.calls]
      .filter((call) => call.method === '.session')
      .map((call) => call.args[0]);
    expect(sessions).toEqual([session, session, session, session]);
  });

  it('the four reference-count caller-session twins are gone (#6462 Part 10)', () => {
    const adapter = adapterOn({}) as unknown as Record<string, unknown>;
    for (const twin of [
      'categoryNamesInSession',
      'aliasKeysInSession',
      'offerIdsByPolicyCategoryInSession',
      'offerIdsByNormalizedCategoryInSession',
    ]) {
      expect(adapter[twin]).toBeUndefined();
    }
  });

  it('the legacy create sends the name only, with no session, and answers a plain row', async () => {
    const { model, calls } = recordingModel();

    const answer = await adapterOn({ categories: model }).createLegacyCategory(
      'Travel Deals',
    );

    expect(asJson(calls)).toEqual(['create [{"name":"Travel Deals"}]']);
    expect(answer).toEqual({
      outcome: 'created',
      category: { name: 'Travel Deals' },
    });
    expect(
      Object.getPrototypeOf((answer as { category: object }).category),
    ).toBe(Object.prototype);
  });

  it('the legacy create answers duplicate only for a top-level 11000, as the service read it', async () => {
    const coded = (code: unknown) =>
      Object.assign(new Error(`store error ${String(code)}`), { code });
    const bulk = Object.assign(new Error('bulk'), {
      writeErrors: [{ code: 11000 }],
    });
    for (const failure of [coded(11001), bulk, coded(121), coded('11000')]) {
      const { model } = recordingModel(null, failure);
      await expect(
        adapterOn({ categories: model }).createLegacyCategory('Taken'),
      ).rejects.toBe(failure);
    }
    const { model } = recordingModel(null, coded(11000));
    await expect(
      adapterOn({ categories: model }).createLegacyCategory('Taken'),
    ).resolves.toEqual({ outcome: 'duplicate' });
  });

  it("the enforced create's reads and writes send main's queries in the run's session, in main order", async () => {
    const { session, tx } = openRun();
    const categories = recordingModel();
    const sources = recordingModel();
    const adapter = adapterOn({
      categories: categories.model,
      sources: sources.model,
    });

    await adapter.categoryByNormalizedName('fresh finds', tx);
    await adapter.aliasByKey('fresh finds', tx);
    const created = await adapter.insertCategory(
      {
        _id: CATEGORY_ID,
        name: 'Fresh Finds',
        name_normalized: 'fresh finds',
        lifecycle_status: 'active',
        revision: 1,
      },
      tx,
    );
    await adapter.reserveLegacyAlias(
      {
        category_id: CATEGORY_ID,
        source_key: 'fresh finds',
        request_key: 'legacy-category:r1',
      },
      tx,
    );

    const id = CATEGORY_ID.toHexString();
    const sessionJson = JSON.stringify(session);
    expect(asJson(categories.calls)).toEqual([
      'findOne [{"name_normalized":"fresh finds"}]',
      `.session [${sessionJson}]`,
      '.lean []',
      `create [[{"_id":"${id}","name":"Fresh Finds","name_normalized":"fresh finds","lifecycle_status":"active","revision":1}],{"session":${sessionJson}}]`,
    ]);
    expect(categories.calls[3].args[1]).toEqual({ session });
    expect(asJson(sources.calls)).toEqual([
      'findOne [{"source_key":"fresh finds"}]',
      `.session [${sessionJson}]`,
      '.lean []',
      `findOneAndUpdate [{"source":"legacy","source_key":"fresh finds"},{"$setOnInsert":{"category_id":"${id}","source":"legacy","source_key":"fresh finds","request_key":"legacy-category:r1","active":true,"tombstoned":false,"revision":1}},{"upsert":true,"returnDocument":"after","session":${sessionJson}}]`,
    ]);
    expect(created).toEqual({
      _id: CATEGORY_ID,
      name: 'Fresh Finds',
      name_normalized: 'fresh finds',
      lifecycle_status: 'active',
      revision: 1,
    });
  });

  it("the metadata update's reads and its compare-and-set send main's queries in the run's session, in main order", async () => {
    const { session, tx } = openRun();
    const categories = recordingModel();
    const sources = recordingModel();
    const adapter = adapterOn({
      categories: categories.model,
      sources: sources.model,
    });
    const id = CATEGORY_ID.toHexString();
    const sessionJson = JSON.stringify(session);

    await adapter.activeCategory(CATEGORY_ID, tx);
    await adapter.otherCategoryByNormalizedName(CATEGORY_ID, 'trips', tx);
    await adapter.tombstonedAlias('trips', tx);
    await adapter.inactiveAlias('trips', tx);
    await adapter.aliasOfAnotherCategory('trips', CATEGORY_ID, tx);
    await adapter.updateCategoryMetadata(
      CATEGORY_ID,
      3,
      {
        set: { name: 'Trips', name_normalized: 'trips', image: 'new' },
        unset: { image_asset: 1 },
      },
      tx,
    );
    await adapter.updateCategoryMetadata(
      CATEGORY_ID,
      4,
      { set: {}, unset: {} },
      tx,
    );

    expect(asJson(categories.calls)).toEqual([
      `findOne [{"_id":"${id}","lifecycle_status":"active"}]`,
      `.session [${sessionJson}]`,
      '.lean []',
      `findOne [{"_id":{"$ne":"${id}"},"name_normalized":"trips"}]`,
      `.session [${sessionJson}]`,
      '.lean []',
      `findOneAndUpdate [{"_id":"${id}","lifecycle_status":"active","revision":3},{"$set":{"name":"Trips","name_normalized":"trips","image":"new"},"$unset":{"image_asset":1},"$inc":{"revision":1}},{"returnDocument":"after","session":${sessionJson}}]`,
      '.lean []',
      `findOneAndUpdate [{"_id":"${id}","lifecycle_status":"active","revision":4},{"$set":{},"$inc":{"revision":1}},{"returnDocument":"after","session":${sessionJson}}]`,
      '.lean []',
    ]);
    expect(asJson(sources.calls)).toEqual([
      'findOne [{"source_key":"trips","tombstoned":true}]',
      `.session [${sessionJson}]`,
      '.lean []',
      'findOne [{"source_key":"trips","active":false}]',
      `.session [${sessionJson}]`,
      '.lean []',
      `findOne [{"source_key":"trips","category_id":{"$ne":"${id}"}}]`,
      `.session [${sessionJson}]`,
      '.lean []',
    ]);
  });

  it('a duplicate from a write inside a run ends it with DuplicateKeyError, keeping the store error as its cause', async () => {
    const duplicates = [
      Object.assign(new Error('E11000'), { code: 11000 }),
      Object.assign(new Error('E11001'), { code: 11001 }),
      Object.assign(new Error('bulk'), { writeErrors: [{ code: 11000 }] }),
    ];
    const writes = [
      (adapter: MongoCategoryIntegrityAdapter, tx: never) =>
        adapter.insertCategory(
          {
            _id: CATEGORY_ID,
            name: 'Taken',
            name_normalized: 'taken',
            lifecycle_status: 'active',
            revision: 1,
          },
          tx,
        ),
      (adapter: MongoCategoryIntegrityAdapter, tx: never) =>
        adapter.reserveLegacyAlias(
          { category_id: CATEGORY_ID, source_key: 'taken', request_key: 'r' },
          tx,
        ),
      (adapter: MongoCategoryIntegrityAdapter, tx: never) =>
        adapter.updateCategoryMetadata(
          CATEGORY_ID,
          3,
          { set: { name: 'Taken' }, unset: {} },
          tx,
        ),
    ];
    for (const duplicate of duplicates) {
      for (const write of writes) {
        const { tx } = openRun();
        const { model } = recordingModel(null, duplicate);
        const adapter = adapterOn({ categories: model, sources: model });
        const caught = await write(adapter, tx as never).catch(
          (error: unknown) => error,
        );
        expect(caught).toBeInstanceOf(DuplicateKeyError);
        expect((caught as DuplicateKeyError).cause).toBe(duplicate);
        // The token is spent: any further use throws the same duplicate.
        expect(() => mongoSessionOf(tx)).toThrow(caught as Error);
      }
    }
  });

  it('any other store error from a write inside a run leaves as the store threw it', async () => {
    const refused = Object.assign(new Error('Document failed validation'), {
      code: 121,
    });
    const { tx } = openRun();
    const { model } = recordingModel(null, refused);
    const adapter = adapterOn({ categories: model, sources: model });

    await expect(
      adapter.updateCategoryMetadata(
        CATEGORY_ID,
        3,
        { set: {}, unset: {} },
        tx,
      ),
    ).rejects.toBe(refused);
    expect(mongoSessionOf(tx)).toEqual({ name: 'the run session' });
  });
});

describe('MongoCategoryIntegrityAdapter queries (#6462 Part 9)', () => {
  const id = CATEGORY_ID.toHexString();
  const retiredAt = new Date('2026-11-20T05:00:00.000Z');

  it("the assignment's touches and alias read, and the content mutation's compare-and-set, send main's queries in the run's session", async () => {
    const { session, tx } = openRun();
    const categories = recordingModel();
    const sources = recordingModel();
    const adapter = adapterOn({
      categories: categories.model,
      sources: sources.model,
    });
    const sessionJson = JSON.stringify(session);

    await adapter.touchActiveCategory(CATEGORY_ID, tx);
    await adapter.touchActiveCategoryByName('food', tx);
    await adapter.bumpCategoryRevision(CATEGORY_ID, 3, tx);
    await adapter.retainedAlias('old travel', tx);

    expect(asJson(categories.calls)).toEqual([
      `findOneAndUpdate [{"_id":"${id}","lifecycle_status":"active","revision":{"$gte":1}},{"$inc":{"revision":1}},{"returnDocument":"after","session":${sessionJson}}]`,
      '.lean []',
      `findOneAndUpdate [{"name_normalized":"food","lifecycle_status":"active","revision":{"$gte":1}},{"$inc":{"revision":1}},{"returnDocument":"after","session":${sessionJson}}]`,
      '.lean []',
      `findOneAndUpdate [{"_id":"${id}","lifecycle_status":"active","revision":3},{"$inc":{"revision":1}},{"returnDocument":"after","session":${sessionJson}}]`,
      '.lean []',
    ]);
    expect(asJson(sources.calls)).toEqual([
      'findOne [{"source_key":"old travel","active":true,"tombstoned":false}]',
      `.session [${sessionJson}]`,
      '.lean []',
    ]);
  });

  it("the content mutation's revision read sends the active read with no session, outside any run", async () => {
    const categories = recordingModel();
    const adapter = adapterOn({ categories: categories.model });

    await adapter.activeCategory(CATEGORY_ID);

    expect(asJson(categories.calls)).toEqual([
      `findOne [{"_id":"${id}","lifecycle_status":"active"}]`,
      '.lean []',
    ]);
  });

  it("the Involve writes send main's alias tombstones, alias and tombstone in the run's session", async () => {
    const { session, tx } = openRun();
    const sources = recordingModel();
    const adapter = adapterOn({ sources: sources.model });
    const sessionJson = JSON.stringify(session);

    await adapter.retireCategoryAliases(CATEGORY_ID, retiredAt, tx);
    await adapter.reserveInvolveAlias(
      {
        category_id: CATEGORY_ID,
        source_key: 'gadgets',
        request_key: 'involve:gadgets',
      },
      tx,
    );
    await adapter.reserveInvolveTombstone(
      {
        category_id: CATEGORY_ID,
        source_key: 'toys',
        request_key: 'involve-tombstone:toys',
        retired_at: retiredAt,
      },
      tx,
    );

    expect(asJson(sources.calls)).toEqual([
      `updateMany [{"category_id":"${id}"},{"$set":{"active":false,"tombstoned":true,"retired_at":"2026-11-20T05:00:00.000Z"},"$inc":{"revision":1}},{"session":${sessionJson}}]`,
      `findOneAndUpdate [{"source":"involve","source_key":"gadgets"},{"$setOnInsert":{"category_id":"${id}","source":"involve","source_key":"gadgets","request_key":"involve:gadgets","active":true,"tombstoned":false,"revision":1}},{"upsert":true,"returnDocument":"after","session":${sessionJson}}]`,
      `findOneAndUpdate [{"source":"involve","source_key":"toys"},{"$setOnInsert":{"category_id":"${id}","source":"involve","source_key":"toys","request_key":"involve-tombstone:toys","active":false,"tombstoned":true,"revision":1,"retired_at":"2026-11-20T05:00:00.000Z"}},{"upsert":true,"returnDocument":"after","session":${sessionJson}}]`,
    ]);
  });

  it("each caller-session twin sends its port method's very query, in the caller's session", async () => {
    const { session: runSession, tx } = openRun();
    const callerSession = { name: 'the caller session' };
    const reservation = {
      category_id: CATEGORY_ID,
      source_key: 'trips',
      request_key: 'legacy-category-rename:r',
    };
    const pairs: Array<
      [
        string,
        (adapter: MongoCategoryIntegrityAdapter) => Promise<unknown>,
        (adapter: MongoCategoryIntegrityAdapter) => Promise<unknown>,
      ]
    > = [
      [
        'otherCategoryByNormalizedName',
        (a) => a.otherCategoryByNormalizedName(CATEGORY_ID, 'trips', tx),
        (a) =>
          a.otherCategoryByNormalizedNameInSession(
            CATEGORY_ID,
            'trips',
            callerSession as never,
          ),
      ],
      [
        'tombstonedAlias',
        (a) => a.tombstonedAlias('trips', tx),
        (a) => a.tombstonedAliasInSession('trips', callerSession as never),
      ],
      [
        'inactiveAlias',
        (a) => a.inactiveAlias('trips', tx),
        (a) => a.inactiveAliasInSession('trips', callerSession as never),
      ],
      [
        'aliasOfAnotherCategory',
        (a) => a.aliasOfAnotherCategory('trips', CATEGORY_ID, tx),
        (a) =>
          a.aliasOfAnotherCategoryInSession(
            'trips',
            CATEGORY_ID,
            callerSession as never,
          ),
      ],
      [
        'reserveLegacyAlias',
        (a) => a.reserveLegacyAlias(reservation, tx),
        (a) =>
          a.reserveLegacyAliasInSession(reservation, callerSession as never),
      ],
      [
        'touchActiveCategory',
        (a) => a.touchActiveCategory(CATEGORY_ID, tx),
        (a) =>
          a.touchActiveCategoryInSession(CATEGORY_ID, callerSession as never),
      ],
      [
        'touchActiveCategoryByName',
        (a) => a.touchActiveCategoryByName('food', tx),
        (a) =>
          a.touchActiveCategoryByNameInSession('food', callerSession as never),
      ],
      [
        'retainedAlias',
        (a) => a.retainedAlias('old travel', tx),
        (a) => a.retainedAliasInSession('old travel', callerSession as never),
      ],
    ];
    for (const [name, viaToken, viaSession] of pairs) {
      const token = recordingModel();
      await viaToken(
        adapterOn({ categories: token.model, sources: token.model }),
      );
      const twin = recordingModel();
      await viaSession(
        adapterOn({ categories: twin.model, sources: twin.model }),
      );
      const sessionless = (calls: Call[], session: unknown) =>
        asJson(calls).map((line) =>
          line.split(JSON.stringify(session)).join('<session>'),
        );
      expect([name, sessionless(twin.calls, callerSession)]).toEqual([
        name,
        sessionless(token.calls, runSession),
      ]);
      expect(asJson(twin.calls).join('\n')).toContain(
        JSON.stringify(callerSession),
      );
    }
  });

  it('a duplicate from a Part 9 write inside a run ends it with DuplicateKeyError, keeping the store error as its cause', async () => {
    const duplicate = Object.assign(new Error('E11000'), { code: 11000 });
    const writes = [
      (a: MongoCategoryIntegrityAdapter, tx: never) =>
        a.touchActiveCategory(CATEGORY_ID, tx),
      (a: MongoCategoryIntegrityAdapter, tx: never) =>
        a.touchActiveCategoryByName('food', tx),
      (a: MongoCategoryIntegrityAdapter, tx: never) =>
        a.bumpCategoryRevision(CATEGORY_ID, 3, tx),
      (a: MongoCategoryIntegrityAdapter, tx: never) =>
        a.retireCategoryAliases(CATEGORY_ID, retiredAt, tx),
      (a: MongoCategoryIntegrityAdapter, tx: never) =>
        a.reserveInvolveAlias(
          { category_id: CATEGORY_ID, source_key: 'k', request_key: 'r' },
          tx,
        ),
      (a: MongoCategoryIntegrityAdapter, tx: never) =>
        a.reserveInvolveTombstone(
          {
            category_id: CATEGORY_ID,
            source_key: 'k',
            request_key: 'r',
            retired_at: retiredAt,
          },
          tx,
        ),
    ];
    for (const write of writes) {
      const { tx } = openRun();
      const { model } = recordingModel(null, duplicate);
      const caught = await write(
        adapterOn({ categories: model, sources: model }),
        tx as never,
      ).catch((error: unknown) => error);
      expect(caught).toBeInstanceOf(DuplicateKeyError);
      expect((caught as DuplicateKeyError).cause).toBe(duplicate);
      expect(() => mongoSessionOf(tx)).toThrow(caught as Error);
    }
  });

  it('a caller-session write lets a duplicate leave as the store threw it', async () => {
    const duplicate = Object.assign(new Error('E11000'), { code: 11000 });
    const callerSession = { name: 'the caller session' } as never;
    const writes = [
      (a: MongoCategoryIntegrityAdapter) =>
        a.reserveLegacyAliasInSession(
          { category_id: CATEGORY_ID, source_key: 'k', request_key: 'r' },
          callerSession,
        ),
      (a: MongoCategoryIntegrityAdapter) =>
        a.touchActiveCategoryInSession(CATEGORY_ID, callerSession),
      (a: MongoCategoryIntegrityAdapter) =>
        a.touchActiveCategoryByNameInSession('food', callerSession),
    ];
    for (const write of writes) {
      const { model } = recordingModel(null, duplicate);
      await expect(
        write(adapterOn({ categories: model, sources: model })),
      ).rejects.toBe(duplicate);
    }
  });
});

describe('MongoCategoryIntegrityAdapter queries (#6462 Part 10)', () => {
  const id = CATEGORY_ID.toHexString();
  const at = new Date('2026-11-21T05:00:00.000Z');
  const later = new Date('2026-12-21T05:00:00.000Z');
  const hash = 'b'.repeat(64);

  it("the command read sends main's query with no session outside a run, and in the run's session inside one", async () => {
    const { session, tx } = openRun();
    const commands = recordingModel();
    const adapter = adapterOn({ commands: commands.model });

    await adapter.lifecycleCommand('the-key');
    await adapter.lifecycleCommand('the-key', tx);

    expect(asJson(commands.calls)).toEqual([
      'findOne [{"request_key":{"$eq":"the-key"}}]',
      '.lean []',
      'findOne [{"request_key":{"$eq":"the-key"}}]',
      `.session [${JSON.stringify(session)}]`,
      '.lean []',
    ]);
  });

  it("the run's category reads, command insert and commit send main's queries in the run's session, in main order", async () => {
    const { session, tx } = openRun();
    const categories = recordingModel();
    const commands = recordingModel({ _id: 'committed' });
    const adapter = adapterOn({
      categories: categories.model,
      commands: commands.model,
    });
    const sessionJson = JSON.stringify(session);

    await adapter.categoryAtRevision(CATEGORY_ID, 'active', 3, tx);
    await adapter.categoryAtRevision(CATEGORY_ID, 'retired', 4, tx);
    await adapter.categoryById(CATEGORY_ID, tx);
    await adapter.insertLifecycleCommand(
      {
        request_key: 'the-key',
        payload_hash: hash,
        category_id: CATEGORY_ID,
        operation: 'retire',
        status: 'processing',
        attempt_token: 'the-attempt',
        attempts: 1,
      },
      tx,
    );
    const committed = await adapter.commitLifecycleCommand(
      {
        request_key: 'the-key',
        payload_hash: hash,
        operation: 'retire',
        attempt_token: 'the-attempt',
      },
      { request_key: 'the-key', operation: 'retire' },
      tx,
    );

    expect(asJson(categories.calls)).toEqual([
      `findOne [{"_id":{"$eq":"${id}"},"lifecycle_status":"active","revision":{"$eq":3}}]`,
      `.session [${sessionJson}]`,
      '.lean []',
      `findOne [{"_id":{"$eq":"${id}"},"lifecycle_status":"retired","revision":{"$eq":4}}]`,
      `.session [${sessionJson}]`,
      '.lean []',
      `findOne [{"_id":{"$eq":"${id}"}}]`,
      `.session [${sessionJson}]`,
      '.lean []',
    ]);
    expect(asJson(commands.calls)).toEqual([
      `create [[{"request_key":"the-key","payload_hash":"${hash}","category_id":"${id}","operation":"retire","status":"processing","attempt_token":"the-attempt","attempts":1}],{"session":${sessionJson}}]`,
      `findOneAndUpdate [{"request_key":{"$eq":"the-key"},"payload_hash":{"$eq":"${hash}"},"operation":"retire","status":"processing","attempt_token":"the-attempt"},{"$set":{"status":"committed","response":{"request_key":"the-key","operation":"retire"}}},{"returnDocument":"after","session":${sessionJson}}]`,
      '.lean []',
    ]);
    expect(commands.calls[0].args[1]).toEqual({ session });
    expect(committed).toEqual({ _id: 'committed' });
  });

  it("the content delete's, the retire's and the purge's writes send main's queries in the run's session, in main order", async () => {
    const { session, tx } = openRun();
    const categories = recordingModel(null);
    const policies = recordingModel({ deletedCount: 1 });
    const sources = recordingModel({ matchedCount: 2 });
    const adapter = adapterOn({
      categories: categories.model,
      policies: policies.model,
      sources: sources.model,
    });
    const sessionJson = JSON.stringify(session);

    await adapter.clearCategoryContent(CATEGORY_ID, 3, tx);
    await expect(adapter.deleteCategoryPolicy(CATEGORY_ID, tx)).resolves.toBe(
      1,
    );
    await adapter.retireCategory(
      CATEGORY_ID,
      3,
      { retired_at: at, purge_after: later },
      tx,
    );
    await adapter.retireCategoryAliases(CATEGORY_ID, at, tx);
    await adapter.deleteCategoryPolicies(CATEGORY_ID, tx);
    await adapter.purgeCategoryAliases(CATEGORY_ID, at, tx);

    expect(asJson(categories.calls)).toEqual([
      `findOneAndUpdate [{"_id":{"$eq":"${id}"},"lifecycle_status":"active","revision":{"$eq":3}},{"$unset":{"banner":1,"banner_asset":1},"$inc":{"revision":1}},{"returnDocument":"after","session":${sessionJson}}]`,
      '.lean []',
      `findOneAndUpdate [{"_id":{"$eq":"${id}"},"lifecycle_status":"active","revision":{"$eq":3}},{"$set":{"lifecycle_status":"retired","retired_at":"${at.toISOString()}","purge_after":"${later.toISOString()}"},"$inc":{"revision":1}},{"returnDocument":"after","session":${sessionJson}}]`,
      '.lean []',
    ]);
    expect(asJson(policies.calls)).toEqual([
      `deleteOne [{"category_id":"${id}"},{"session":${sessionJson}}]`,
      `deleteMany [{"category_id":"${id}"},{"session":${sessionJson}}]`,
    ]);
    expect(asJson(sources.calls)).toEqual([
      `updateMany [{"category_id":"${id}"},{"$set":{"active":false,"tombstoned":true,"retired_at":"${at.toISOString()}"},"$inc":{"revision":1}},{"session":${sessionJson}}]`,
      `updateMany [{"category_id":"${id}"},{"$set":{"active":false,"tombstoned":true,"purged_at":"${at.toISOString()}"},"$inc":{"revision":1}},{"session":${sessionJson}}]`,
    ]);
  });

  it("the purge's category delete sends main's filter with the retention bound, and answers the count", async () => {
    const { session, tx } = openRun();
    const categories = recordingModel({ deletedCount: 0 });
    const adapter = adapterOn({ categories: categories.model });

    await expect(
      adapter.purgeRetiredCategory(CATEGORY_ID, 4, at, tx),
    ).resolves.toBe(0);

    expect(asJson(categories.calls)).toEqual([
      `deleteOne [{"_id":{"$eq":"${id}"},"lifecycle_status":"retired","revision":{"$eq":4},"purge_after":{"$lte":"${at.toISOString()}"}},{"session":${JSON.stringify(session)}}]`,
    ]);
  });

  const writes: Array<
    [string, (a: MongoCategoryIntegrityAdapter, tx: never) => Promise<unknown>]
  > = [
    [
      'insertLifecycleCommand',
      (a, tx) =>
        a.insertLifecycleCommand(
          {
            request_key: 'the-key',
            payload_hash: hash,
            category_id: CATEGORY_ID,
            operation: 'purge',
            status: 'processing',
            attempt_token: 'the-attempt',
            attempts: 1,
          },
          tx,
        ),
    ],
    [
      'commitLifecycleCommand',
      (a, tx) =>
        a.commitLifecycleCommand(
          {
            request_key: 'the-key',
            payload_hash: hash,
            operation: 'purge',
            attempt_token: 'the-attempt',
          },
          {},
          tx,
        ),
    ],
    [
      'clearCategoryContent',
      (a, tx) => a.clearCategoryContent(CATEGORY_ID, 3, tx),
    ],
    [
      'deleteCategoryPolicy',
      (a, tx) => a.deleteCategoryPolicy(CATEGORY_ID, tx),
    ],
    [
      'retireCategory',
      (a, tx) =>
        a.retireCategory(
          CATEGORY_ID,
          3,
          { retired_at: at, purge_after: later },
          tx,
        ),
    ],
    [
      'deleteCategoryPolicies',
      (a, tx) => a.deleteCategoryPolicies(CATEGORY_ID, tx),
    ],
    [
      'purgeRetiredCategory',
      (a, tx) => a.purgeRetiredCategory(CATEGORY_ID, 4, at, tx),
    ],
    [
      'purgeCategoryAliases',
      (a, tx) => a.purgeCategoryAliases(CATEGORY_ID, at, tx),
    ],
  ];

  const onEveryModel = (model: Record<string, unknown>) =>
    adapterOn({
      categories: model,
      sources: model,
      policies: model,
      commands: model,
    });

  it.each(writes)(
    '%s: a duplicate inside a run ends it with DuplicateKeyError, keeping the store error as its cause',
    async (_name, write) => {
      for (const duplicate of [
        Object.assign(new Error('E11000'), { code: 11000 }),
        Object.assign(new Error('E11001'), { code: 11001 }),
        Object.assign(new Error('bulk'), { writeErrors: [{ code: 11000 }] }),
      ]) {
        const { tx } = openRun();
        const { model } = recordingModel(null, duplicate);
        const caught = await write(onEveryModel(model), tx as never).catch(
          (error: unknown) => error,
        );
        expect(caught).toBeInstanceOf(DuplicateKeyError);
        expect((caught as DuplicateKeyError).cause).toBe(duplicate);
        // The token is spent: any further use throws the same duplicate.
        expect(() => mongoSessionOf(tx)).toThrow(caught as Error);
      }
    },
  );

  it.each(writes)(
    '%s: any other store error leaves as the store threw it, and the token lives on',
    async (_name, write) => {
      const refused = Object.assign(new Error('Document failed validation'), {
        code: 121,
      });
      const { tx } = openRun();
      const { model } = recordingModel(null, refused);

      await expect(write(onEveryModel(model), tx as never)).rejects.toBe(
        refused,
      );
      expect(mongoSessionOf(tx)).toEqual({ name: 'the run session' });
    },
  );

  it('the reads let any store error, a duplicate code included, leave as the store threw it', async () => {
    const { tx } = openRun();
    for (const failure of [
      Object.assign(new Error('E11000'), { code: 11000 }),
      Object.assign(new Error('down'), { code: 91 }),
    ]) {
      const { model } = recordingModel(null, failure);
      const adapter = onEveryModel(model);
      for (const read of [
        () => adapter.lifecycleCommand('the-key'),
        () => adapter.lifecycleCommand('the-key', tx),
        () => adapter.categoryAtRevision(CATEGORY_ID, 'active', 3, tx),
        () => adapter.categoryById(CATEGORY_ID, tx),
      ]) {
        await expect(read()).rejects.toBe(failure);
      }
    }
    expect(mongoSessionOf(tx)).toEqual({ name: 'the run session' });
  });
});
