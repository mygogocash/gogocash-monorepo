import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { PdpaModule } from 'src/pdpa/pdpa.module';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { SpendBankConnection } from 'src/spend-data/schemas/spend-bank-connection.schema';
import { SpendCategory } from 'src/spend-data/schemas/spend-category.schema';
import { SpendImportJob } from 'src/spend-data/schemas/spend-import-job.schema';
import { SpendTx } from 'src/spend-data/schemas/spend-tx.schema';
import { SpendWallet } from 'src/spend-data/schemas/spend-wallet.schema';

import { SaltEdgeCustomerClient } from './salt-edge-customer.client';
import {
  MongoSpendDataErasureAdapter,
  SPEND_DATA_ERASURE_PORT_PROVIDER,
} from './spend-data-erasure.mongo.adapter';
import { SpendDataErasurePort } from './spend-data-erasure.port';
import { PostgresSpendDataErasureAdapter } from './spend-data-erasure.postgres.adapter';
import { SpendDataErasureService } from './spend-data-erasure.service';
import { UserModule } from './user.module';

/**
 * #6834 step 2: the GoGoSpend module is gone, and with it the module that
 * used to supply account erasure's Spend purge. UserService takes the purge
 * @Optional() (the hand-built specs of the service do not provide it), so a
 * module graph that lost it would boot and then retry every due account
 * forever. Pin the wiring by metadata: compiling the real modules needs a
 * live MongoDB (the boot itself is shown by gogospend-removed.e2e-spec.ts).
 */
describe('GoGoSpend data wiring after the module removal (#6834)', () => {
  const metadata = (key: string, mod: object): unknown[] =>
    (Reflect.getMetadata(key, mod) as unknown[] | undefined) ?? [];

  /** The provider tokens of the dynamic modules a module imports. */
  const importedTokens = (mod: object): unknown[] =>
    metadata(MODULE_METADATA.IMPORTS, mod).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );

  it('UserModule provides the GoGoSpend erasure', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS, UserModule)).toContain(
      SpendDataErasureService,
    );
  });

  it.each([
    SpendImportJob.name,
    SpendTx.name,
    SpendWallet.name,
    SpendCategory.name,
    SpendBankConnection.name,
  ])('UserModule registers the %s model the erasure deletes from', (name) => {
    expect(importedTokens(UserModule)).toContain(getModelToken(name));
  });

  it.each([SpendWallet.name, SpendCategory.name, SpendTx.name])(
    'PdpaModule still registers the %s model the data export reads',
    (name) => {
      expect(importedTokens(PdpaModule)).toContain(getModelToken(name));
    },
  );

  /**
   * #6404 Part 7: the erasure reads and writes the five Spend collections
   * only through SpendDataErasurePort. A recording cannot tell the port from
   * a call that went back to a model (both send the same command), so this
   * builds the service with a recording port and five models that throw on
   * every call.
   */
  describe('the erasure goes through SpendDataErasurePort (#6404 Part 7)', () => {
    const SPEND_MODELS = [
      SpendImportJob.name,
      SpendWallet.name,
      SpendCategory.name,
      SpendTx.name,
      SpendBankConnection.name,
    ];

    it('UserModule provides the port via DATA_STORE factory, beside the service', async () => {
      const providers = metadata(MODULE_METADATA.PROVIDERS, UserModule);
      expect(providers).toContain(SPEND_DATA_ERASURE_PORT_PROVIDER);
      expect(providers).toContain(SpendDataErasureService);
      expect(SPEND_DATA_ERASURE_PORT_PROVIDER.provide).toBe(
        SpendDataErasurePort,
      );

      const savedDataStore = process.env.DATA_STORE;
      const savedPostgresUrl = process.env.POSTGRES_URL;
      try {
        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL =
          'postgresql://user:pass@localhost:5432/db?sslmode=require';
        const pgModule = await Test.createTestingModule({
          providers: [
            SPEND_DATA_ERASURE_PORT_PROVIDER,
            { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
          ],
        }).compile();
        expect(pgModule.get(SpendDataErasurePort)).toBeInstanceOf(
          PostgresSpendDataErasureAdapter,
        );

        await expect(
          Test.createTestingModule({
            providers: [
              SPEND_DATA_ERASURE_PORT_PROVIDER,
              { provide: POSTGRES_POOL, useValue: null },
            ],
          }).compile(),
        ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
      } finally {
        if (savedDataStore === undefined) delete process.env.DATA_STORE;
        else process.env.DATA_STORE = savedDataStore;
        if (savedPostgresUrl === undefined) delete process.env.POSTGRES_URL;
        else process.env.POSTGRES_URL = savedPostgresUrl;
      }
    });

    it('the service takes the port first, as a required argument, and no model', () => {
      expect(
        metadata(PARAMTYPES_METADATA, SpendDataErasureService),
      ).toStrictEqual([SpendDataErasurePort, SaltEdgeCustomerClient]);
      expect(metadata(OPTIONAL_DEPS_METADATA, SpendDataErasureService)).toEqual(
        [1],
      );
      expect(
        metadata(SELF_DECLARED_DEPS_METADATA, SpendDataErasureService),
      ).toEqual([]);
    });

    it('the adapter injects the five Spend models, each through its own token, in the order the service did', () => {
      expect(
        [...metadata(SELF_DECLARED_DEPS_METADATA, MongoSpendDataErasureAdapter)]
          .map((dep) => dep as { index: number; param: string })
          .sort((a, b) => a.index - b.index),
      ).toStrictEqual(
        SPEND_MODELS.map((name, index) => ({
          index,
          param: getModelToken(name),
        })),
      );
    });

    it("hands the port main's arguments in main's order and touches no model", async () => {
      const member = new Types.ObjectId('640407000000000000000020');
      const calls: unknown[][] = [];
      const port = {
        findSaltEdgeCustomerRefs: async (...args: unknown[]) => {
          calls.push(['findSaltEdgeCustomerRefs', ...args]);
          return [
            { _id: new Types.ObjectId(), saltedge_customer_id: 'fx-cus-01' },
            { _id: new Types.ObjectId(), saltedge_customer_id: '  ' },
          ];
        },
        failInFlightImportJobs: async (...args: unknown[]) => {
          calls.push(['failInFlightImportJobs', ...args]);
        },
        deleteAllForMember: async (...args: unknown[]) => {
          calls.push(['deleteAllForMember', ...args]);
        },
      };
      const touched: string[] = [];
      let revokedAt = Number.NaN;
      const throwingModel = (name: string) =>
        new Proxy(
          {},
          {
            // Nest reads a provider value's constructor while it scans the
            // module; every other property is a model use.
            get: (target, property) => {
              if (typeof property !== 'string' || property === 'constructor') {
                return Reflect.get(target, property);
              }
              touched.push(`${name}.${property}`);
              throw new Error(`model ${name} was used: ${property}`);
            },
          },
        );
      const saltEdge = {
        isConfigured: () => true,
        deleteCustomer: async (customerId: string) => {
          calls.push(['deleteCustomer', customerId]);
          // Let the clock move on, so a finish time read before the
          // revokes is earlier than `revokedAt`.
          await new Promise((resolve) => setTimeout(resolve, 5));
          revokedAt = Date.now();
          return true;
        },
      };
      const moduleRef = await Test.createTestingModule({
        providers: [
          SpendDataErasureService,
          { provide: SpendDataErasurePort, useValue: port },
          ...SPEND_MODELS.map((name) => ({
            provide: getModelToken(name),
            useValue: throwingModel(name),
          })),
          { provide: SaltEdgeCustomerClient, useValue: saltEdge },
        ],
      }).compile();

      const before = Date.now();
      await moduleRef.get(SpendDataErasureService).purgeForUser(member);
      const after = Date.now();

      expect(touched).toStrictEqual([]);
      expect(calls).toStrictEqual([
        ['findSaltEdgeCustomerRefs', member],
        ['deleteCustomer', 'fx-cus-01'],
        ['failInFlightImportJobs', member, expect.any(Date)],
        ['deleteAllForMember', member],
      ]);
      // `finished_at` is read after the revokes and before the update, as
      // main read it.
      const finishedAt = (calls[2][2] as Date).getTime();
      expect(before).toBeLessThan(revokedAt);
      expect(finishedAt).toBeGreaterThanOrEqual(revokedAt);
      expect(finishedAt).toBeLessThanOrEqual(after);
    });
  });
});
