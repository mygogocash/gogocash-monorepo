import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import type { FactoryProvider, Provider } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  MongoTransactionAdapter,
  POSTGRES_POOL_MISSING_MESSAGE,
  TRANSACTION_PORT_PROVIDER,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';

import { AdminActivityService } from '../activity/admin-activity.service';
import {
  MongoPartnerListsAdapter,
  PARTNER_LISTS_PORT_PROVIDER,
} from './partner-lists.mongo.adapter';
import { PartnerListsModule } from './partner-lists.module';
import { PartnerListsPort } from './partner-lists.port';
import { PostgresPartnerListsAdapter } from './partner-lists.postgres.adapter';
import { PartnerListsService } from './partner-lists.service';

/**
 * #6402 Part 31: the partner-lists port is wired as production wires it.
 * `PartnerListsModule` lists the port's provider and the transaction port's,
 * and imports the data access module the transaction port reads its pool
 * from; `PartnerListsService` takes the port, the activity service (still
 * parameter 1) and the transaction port, none optional, and injects no model
 * and no connection; the adapter gets the baseline model by its own token,
 * and nothing else.
 */
const declaredOf = (target: object) =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  )
    .slice()
    .sort((a, b) => a.index - b.index);

const VALID_POSTGRES_URL =
  'postgresql://user:pass@localhost:5432/gogocash_test?sslmode=require';

function findFactoryProvider<T>(
  providers: Provider[],
  token: abstract new (...args: never[]) => T,
): FactoryProvider<T> {
  const found = providers.find(
    (entry): entry is FactoryProvider<T> =>
      typeof entry === 'object' &&
      entry !== null &&
      'provide' in entry &&
      entry.provide === token &&
      'useFactory' in entry,
  );
  if (!found) {
    throw new Error(`FactoryProvider for ${token.name} not found`);
  }
  return found;
}

describe("the partner-lists port's wiring (#6402 Part 31)", () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('lists the service, the store-switched port provider and the transaction port in PartnerListsModule, and imports the data access module', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      PartnerListsModule,
    ) as Provider[];
    expect(providers).toContain(PartnerListsService);
    expect(providers).toContain(MongoPartnerListsAdapter);
    expect(findFactoryProvider(providers, PartnerListsPort)).toBeDefined();
    expect(providers).toContain(TRANSACTION_PORT_PROVIDER);
    expect(
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, PartnerListsModule),
    ).toContain(DataAccessModule);
  });

  it('switches PartnerListsPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      PartnerListsModule,
    ) as Provider[];
    const model = { find: jest.fn() };
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const buildModule = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          {
            provide: getConnectionToken(),
            useValue: { startSession: jest.fn() },
          },
          { provide: getModelToken(PartnerFeedBaseline.name), useValue: model },
          MongoPartnerListsAdapter,
          findFactoryProvider(providers, PartnerListsPort),
          TRANSACTION_PORT_PROVIDER,
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await buildModule(null);
    expect(mongoRef.get(PartnerListsPort)).toBeInstanceOf(
      MongoPartnerListsAdapter,
    );
    expect(mongoRef.get(TransactionPort)).toBeInstanceOf(
      MongoTransactionAdapter,
    );

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await buildModule(fakePool);
    expect(pgRef.get(PartnerListsPort)).toBeInstanceOf(
      PostgresPartnerListsAdapter,
    );
    expect(pgRef.get(TransactionPort)).toBeInstanceOf(
      PostgresTransactionAdapter,
    );

    await expect(buildModule(null)).rejects.toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
  });

  it('gives PartnerListsService the port, the activity service and the transaction port, none optional, and no model or connection', () => {
    expect(
      Reflect.getMetadata(PARAMTYPES_METADATA, PartnerListsService),
    ).toEqual([PartnerListsPort, AdminActivityService, TransactionPort]);
    expect(declaredOf(PartnerListsService)).toEqual([]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, PartnerListsService),
    ).toBeUndefined();
  });

  it("injects the adapter's one model by its own token, not as optional", () => {
    expect(declaredOf(MongoPartnerListsAdapter).map((d) => d.param)).toEqual([
      getModelToken(PartnerFeedBaseline.name),
    ]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, MongoPartnerListsAdapter),
    ).toBeUndefined();
  });

  it('provides the port by its MongoDB adapter, on the baseline model', async () => {
    const model = { find: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        PARTNER_LISTS_PORT_PROVIDER,
        { provide: getModelToken(PartnerFeedBaseline.name), useValue: model },
      ],
    }).compile();
    const port = moduleRef.get(PartnerListsPort);
    expect(port).toBeInstanceOf(MongoPartnerListsAdapter);
    model.find.mockReturnValue({
      lean: () => ({ exec: async () => [{ _id: 'involve' }] }),
    });
    expect(await port.listBaselines(['involve'])).toEqual([{ _id: 'involve' }]);
    expect(model.find).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the port', PartnerListsPort, /PartnerListsPort/],
    ['the transaction port', TransactionPort, /TransactionPort/],
  ])(
    'refuses to build PartnerListsService in a module without %s, naming it',
    async (_name, missing, named) => {
      await expect(
        Test.createTestingModule({ providers: [PartnerListsService] })
          .useMocker((token) => (token === missing ? undefined : {}))
          .compile(),
      ).rejects.toThrow(named);
    },
  );

  /**
   * The folder is on the data-access layer's lint list, so a model injected
   * outside the adapter again fails `lint:ci`, and the activity row's session
   * is its one named exception. Read as the stage-1 audit reads the list
   * (`audit/stage-1-modules.ts`).
   */
  it("lists admin/partner-lists on the data-access layer's lint list, with one named exception", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('admin/partner-lists');
    const exceptions = [
      ...lint.matchAll(
        /file: 'admin\/partner-lists\/[^']+',\s*call: '([^']+)'/g,
      ),
    ].map((match) => match[1]);
    expect(exceptions).toEqual(['mongoSessionOf(tx)']);
  });
});
