import 'reflect-metadata';
import { ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Pool } from 'pg';

import { RateLimitGuard, RATE_LIMIT_KEY } from './rate-limit.guard';
import { RateLimitSharedModule } from './rate-limit-shared.module';
import {
  MongoRateLimitHitStore,
  RATE_LIMIT_HITS_COLLECTION,
} from './mongo-rate-limit.store';
import { PostgresRateLimitHitStore } from './postgres-rate-limit.store';
import {
  MemoryRateLimitHitStore,
  RateLimitHitStore,
  rateLimitStoreFor,
  setSharedRateLimitStore,
} from './rate-limit.store';

// Cloud / local `.env` often exports E2E_DISABLE_RATE_LIMIT=1 so browser e2e
// can hammer the API. That bypass makes the shared-store assertions below
// vacuously pass (both guards return true). Pin the flag off for this file
// the same way phone-change-proof.spec.ts does.
const savedE2eDisable = process.env.E2E_DISABLE_RATE_LIMIT;

beforeEach(() => {
  delete process.env.E2E_DISABLE_RATE_LIMIT;
});

afterEach(() => {
  setSharedRateLimitStore(undefined);
  if (savedE2eDisable === undefined) {
    delete process.env.E2E_DISABLE_RATE_LIMIT;
  } else {
    process.env.E2E_DISABLE_RATE_LIMIT = savedE2eDisable;
  }
});

const makeContext = (
  handler: (...args: unknown[]) => unknown,
  routePath: string,
  ip: string,
): ExecutionContext =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({
        ip,
        route: { path: routePath },
        headers: {},
      }),
    }),
    getHandler: () => handler,
    getClass: () => class {},
  }) as unknown as ExecutionContext;

describe('MemoryRateLimitHitStore', () => {
  it('shares one budget when two stores wrap the same Map', () => {
    const hits = new Map<string, number[]>();
    const replicaA = new MemoryRateLimitHitStore(hits);
    const replicaB = new MemoryRateLimitHitStore(hits);
    const now = 1_000_000;

    expect(replicaA.tryConsume('mint', now, 60_000, 1).allowed).toBe(true);
    expect(replicaB.tryConsume('mint', now + 1, 60_000, 1).allowed).toBe(false);
  });

  it('does not share when each replica has its own Map (the pre-#2068 defect)', () => {
    const replicaA = new MemoryRateLimitHitStore();
    const replicaB = new MemoryRateLimitHitStore();
    const now = 1_000_000;

    expect(replicaA.tryConsume('mint', now, 60_000, 1).allowed).toBe(true);
    expect(replicaB.tryConsume('mint', now + 1, 60_000, 1).allowed).toBe(true);
  });
});

describe('process-wide shared store', () => {
  it('two guards with different Reflectors share the process store after it is installed', () => {
    const shared = new MemoryRateLimitHitStore();
    const guardA = new RateLimitGuard(new Reflector());
    const guardB = new RateLimitGuard(new Reflector());
    const handler = () => undefined;
    Reflect.defineMetadata(
      RATE_LIMIT_KEY,
      { windowMs: 60_000, max: 1 },
      handler,
    );

    // Install AFTER construction — production boot order: Nest constructs
    // guards, then RateLimitSharedModule.onModuleInit sets the store.
    setSharedRateLimitStore(shared);

    expect(
      guardA.canActivate(makeContext(handler, '/admin/login', '1.2.3.4')),
    ).toBe(true);
    expect(() =>
      guardB.canActivate(makeContext(handler, '/admin/login', '1.2.3.4')),
    ).toThrow(HttpException);
  });

  it('async tryConsume still shares one budget across two guards', async () => {
    const inner = new MemoryRateLimitHitStore();
    const asyncStore: RateLimitHitStore = {
      tryConsume: (key, now, windowMs, max) =>
        Promise.resolve(inner.tryConsume(key, now, windowMs, max)),
    };
    setSharedRateLimitStore(asyncStore);
    const guardA = new RateLimitGuard(new Reflector());
    const guardB = new RateLimitGuard(new Reflector());
    const handler = () => undefined;
    Reflect.defineMetadata(
      RATE_LIMIT_KEY,
      { windowMs: 60_000, max: 1 },
      handler,
    );

    await expect(
      guardA.canActivate(makeContext(handler, '/admin/login', '1.2.3.4')),
    ).resolves.toBe(true);
    await expect(
      guardB.canActivate(makeContext(handler, '/admin/login', '1.2.3.4')),
    ).rejects.toBeInstanceOf(HttpException);
  });
});

describe('MongoRateLimitHitStore', () => {
  type HitDoc = { _id: string; hits: number[]; expiresAt: Date };
  type ConsumeFilter = {
    _id: string;
    $expr: { $lt: [{ $size: unknown }, number] };
  };
  type ConsumePipeline = Array<{
    $set: {
      hits: { $concatArrays: [unknown, [number]] };
      expiresAt: Date;
    };
  }>;

  const fakeConnection = () => {
    const docs = new Map<string, HitDoc>();
    const applyUpdate = (
      filter: ConsumeFilter,
      pipeline: ConsumePipeline,
    ): HitDoc | null => {
      const id = filter._id;
      const max = filter.$expr.$lt[1];
      const now = pipeline[0].$set.hits.$concatArrays[1][0];
      const expiresAt = pipeline[0].$set.expiresAt;
      const windowCutoff = (
        pipeline[0].$set.hits.$concatArrays[0] as {
          $filter: { cond: { $gt: [string, number] } };
        }
      ).$filter.cond.$gt[1];
      const existing = docs.get(id);
      if (!existing) return null;
      const recent = existing.hits.filter((ts) => ts > windowCutoff);
      if (recent.length >= max) return null;
      const next: HitDoc = {
        _id: id,
        hits: [...recent, now],
        expiresAt,
      };
      docs.set(id, next);
      return next;
    };
    const duplicateKey = () =>
      Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    const col = {
      findOne: async ({ _id }: { _id: string }) => docs.get(_id) ?? null,
      insertOne: async (doc: HitDoc) => {
        if (docs.has(doc._id)) throw duplicateKey();
        docs.set(doc._id, {
          _id: doc._id,
          hits: [...doc.hits],
          expiresAt: doc.expiresAt,
        });
        return { acknowledged: true };
      },
      findOneAndUpdate: async (
        filter: ConsumeFilter,
        pipeline: ConsumePipeline,
        options?: { upsert?: boolean },
      ) => {
        // Atlas / Mongo 8 — the production failure behind #2083.
        if (options?.upsert && filter.$expr) {
          throw Object.assign(
            new Error(
              '$expr is not allowed in the query predicate for an upsert',
            ),
            { name: 'MongoServerError' },
          );
        }
        return applyUpdate(filter, pipeline);
      },
      createIndex: async () => 'expiresAt_1',
    };
    return {
      docs,
      connection: { collection: () => col },
    };
  };

  it('shares one budget across two store instances on the same collection', async () => {
    const { connection } = fakeConnection();
    const replicaA = new MongoRateLimitHitStore(connection as never);
    const replicaB = new MongoRateLimitHitStore(connection as never);
    const now = 1_000_000;

    expect((await replicaA.tryConsume('mint', now, 60_000, 1)).allowed).toBe(
      true,
    );
    expect(
      (await replicaB.tryConsume('mint', now + 1, 60_000, 1)).allowed,
    ).toBe(false);
  });

  it('overlapping consume appends both hits instead of last-write-wins', async () => {
    const { connection, docs } = fakeConnection();
    const store = new MongoRateLimitHitStore(connection as never);
    const [a, b] = await Promise.all([
      store.tryConsume('mint', 1_000_000, 60_000, 5),
      store.tryConsume('mint', 1_000_001, 60_000, 5),
    ]);
    expect(a.allowed).toBe(true);
    expect(b.allowed).toBe(true);
    expect(docs.get('mint')?.hits).toEqual([1_000_000, 1_000_001]);
  });

  it('writes the documented collection name', async () => {
    const docs = new Map<string, HitDoc>();
    const connection = {
      collection: (name: string) => {
        expect(name).toBe(RATE_LIMIT_HITS_COLLECTION);
        return {
          findOne: async ({ _id }: { _id: string }) => docs.get(_id) ?? null,
          insertOne: async (doc: HitDoc) => {
            docs.set(doc._id, doc);
            return { acknowledged: true };
          },
          findOneAndUpdate: async (
            filter: ConsumeFilter,
            pipeline: ConsumePipeline,
            options?: { upsert?: boolean },
          ) => {
            if (options?.upsert && filter.$expr) {
              throw Object.assign(
                new Error(
                  '$expr is not allowed in the query predicate for an upsert',
                ),
                { name: 'MongoServerError' },
              );
            }
            const now = pipeline[0].$set.hits.$concatArrays[1][0];
            const next: HitDoc = {
              _id: filter._id,
              hits: [now],
              expiresAt: pipeline[0].$set.expiresAt,
            };
            docs.set(filter._id, next);
            return next;
          },
        };
      },
    };
    const store = new MongoRateLimitHitStore(connection as never);
    await store.tryConsume('k', 1, 60_000, 5);
    expect(docs.has('k')).toBe(true);
  });

  it('never upserts a $expr predicate (Atlas rejects that and 500s the route)', async () => {
    const { connection } = fakeConnection();
    const store = new MongoRateLimitHitStore(connection as never);
    await expect(
      store.tryConsume('consent', 1_000_000, 60_000, 20),
    ).resolves.toEqual({
      allowed: true,
      recent: [1_000_000],
    });
    await expect(
      store.tryConsume('consent', 1_000_001, 60_000, 20),
    ).resolves.toEqual({
      allowed: true,
      recent: [1_000_000, 1_000_001],
    });
  });
});

describe('RateLimitSharedModule', () => {
  const originalEnv = process.env.NODE_ENV;
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;
  const originalProdEnabled = process.env.POSTGRES_PRODUCTION_ENABLED;

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
    if (originalProdEnabled === undefined) {
      delete process.env.POSTGRES_PRODUCTION_ENABLED;
    } else {
      process.env.POSTGRES_PRODUCTION_ENABLED = originalProdEnabled;
    }
    setSharedRateLimitStore(undefined);
  });

  it('does not install the process store when NODE_ENV=test', async () => {
    process.env.NODE_ENV = 'test';
    const ensureIndexes = jest.fn();
    const module = new RateLimitSharedModule({
      ensureIndexes,
    } as unknown as MongoRateLimitHitStore);
    await module.onModuleInit();
    expect(ensureIndexes).not.toHaveBeenCalled();

    const guardA = new RateLimitGuard(new Reflector());
    const guardB = new RateLimitGuard(new Reflector());
    const handler = () => undefined;
    Reflect.defineMetadata(
      RATE_LIMIT_KEY,
      { windowMs: 60_000, max: 1 },
      handler,
    );
    expect(
      guardA.canActivate(makeContext(handler, '/admin/login', '1.2.3.4')),
    ).toBe(true);
    // Distinct Reflectors stay isolated in test — this is the existing spec
    // contract, and installing Mongo here would flake every guard unit test.
    expect(
      guardB.canActivate(makeContext(handler, '/admin/login', '1.2.3.4')),
    ).toBe(true);
  });

  it('installs the process store outside test', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.DATA_STORE;
    const inner = new MemoryRateLimitHitStore();
    const ensureIndexes = jest.fn().mockResolvedValue(undefined);
    const module = new RateLimitSharedModule({
      ensureIndexes,
      tryConsume: inner.tryConsume.bind(inner),
    } as unknown as MongoRateLimitHitStore);
    await module.onModuleInit();
    expect(ensureIndexes).toHaveBeenCalled();

    const guardA = new RateLimitGuard(new Reflector());
    const guardB = new RateLimitGuard(new Reflector());
    const handler = () => undefined;
    Reflect.defineMetadata(
      RATE_LIMIT_KEY,
      { windowMs: 60_000, max: 1 },
      handler,
    );
    expect(
      guardA.canActivate(makeContext(handler, '/admin/login', '1.2.3.4')),
    ).toBe(true);
    expect(() =>
      guardB.canActivate(makeContext(handler, '/admin/login', '1.2.3.4')),
    ).toThrow(HttpException);

    module.onModuleDestroy();
  });

  it('installs PostgresRateLimitHitStore without calling Mongo when DATA_STORE=postgres', async () => {
    process.env.NODE_ENV = 'production';
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_PRODUCTION_ENABLED = '1';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full&channel_binding=require';
    const ensureIndexes = jest.fn();
    const pgPool = { connect: jest.fn() } as unknown as Pool;
    const module = new RateLimitSharedModule(
      { ensureIndexes } as unknown as MongoRateLimitHitStore,
      pgPool,
    );

    await module.onModuleInit();

    expect(ensureIndexes).not.toHaveBeenCalled();
    expect(rateLimitStoreFor(new Reflector())).toBeInstanceOf(
      PostgresRateLimitHitStore,
    );

    module.onModuleDestroy();
  });

  it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', async () => {
    process.env.NODE_ENV = 'production';
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_PRODUCTION_ENABLED = '1';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full&channel_binding=require';
    const ensureIndexes = jest.fn();
    const module = new RateLimitSharedModule(
      { ensureIndexes } as unknown as MongoRateLimitHitStore,
      null,
    );

    await expect(module.onModuleInit()).rejects.toThrow(
      'PostgresRateLimitHitStore requires POSTGRES_POOL when DATA_STORE=postgres',
    );
    expect(ensureIndexes).not.toHaveBeenCalled();
  });
});
