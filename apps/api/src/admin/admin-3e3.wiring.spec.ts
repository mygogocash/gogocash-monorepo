import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import {
  ADMIN_CONVERSION_PORT_PROVIDER,
  MongoAdminConversionAdapter,
} from './admin-conversion.mongo.adapter';
import { AdminConversionPort } from './admin-conversion.port';
import { PostgresAdminConversionAdapter } from './admin-conversion.postgres.adapter';
import {
  ADMIN_WITHDRAW_PORT_PROVIDER,
  MongoAdminWithdrawAdapter,
} from './admin-withdraw.mongo.adapter';
import { AdminWithdrawPort } from './admin-withdraw.port';
import { PostgresAdminWithdrawAdapter } from './admin-withdraw.postgres.adapter';
import { AdminModule } from './admin.module';

const DUMMY_POOL = {} as Pool;
const DUMMY_MODEL = {} as Record<string, unknown>;

describe('Admin Wave 3E-3 Postgres DI wiring', () => {
  const prevDataStore = process.env.DATA_STORE;
  const prevPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevDataStore;
    if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPostgresUrl;
  });

  it('registers DataAccessModule and both 3E-3 factory providers in AdminModule', () => {
    const imports =
      (Reflect.getMetadata('imports', AdminModule) as unknown[]) ?? [];
    const providers =
      (Reflect.getMetadata('providers', AdminModule) as unknown[]) ?? [];

    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(ADMIN_CONVERSION_PORT_PROVIDER);
    expect(providers).toContain(ADMIN_WITHDRAW_PORT_PROVIDER);
  });

  const CASES = [
    {
      name: 'AdminConversionPort',
      token: AdminConversionPort,
      provider: ADMIN_CONVERSION_PORT_PROVIDER,
      mongoClass: MongoAdminConversionAdapter,
      postgresClass: PostgresAdminConversionAdapter,
      modelNames: [Conversion.name, User.name, Offer.name],
    },
    {
      name: 'AdminWithdrawPort',
      token: AdminWithdrawPort,
      provider: ADMIN_WITHDRAW_PORT_PROVIDER,
      mongoClass: MongoAdminWithdrawAdapter,
      postgresClass: PostgresAdminWithdrawAdapter,
      modelNames: [Withdraw.name, User.name],
    },
  ] as const;

  describe.each(CASES)(
    '$name',
    ({ token, provider, mongoClass, postgresClass, modelNames }) => {
      it('defaults to the Mongo adapter when DATA_STORE is unset', async () => {
        delete process.env.DATA_STORE;
        const mod = await Test.createTestingModule({
          providers: [
            provider,
            ...modelNames.map((m) => ({
              provide: getModelToken(m),
              useValue: DUMMY_MODEL,
            })),
          ],
        }).compile();

        expect(mod.get(token as never)).toBeInstanceOf(mongoClass);
        await mod.close();
      });

      it('wires the Postgres adapter without Mongoose models when DATA_STORE=postgres', async () => {
        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL =
          'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
        const mod = await Test.createTestingModule({
          providers: [
            provider,
            { provide: POSTGRES_POOL, useValue: DUMMY_POOL },
          ],
        }).compile();

        expect(mod.get(token as never)).toBeInstanceOf(postgresClass);
        await mod.close();
      });

      it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', async () => {
        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL =
          'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
        await expect(
          Test.createTestingModule({
            providers: [provider],
          }).compile(),
        ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
      });

      it('fails closed when DATA_STORE=mongo omits a required Mongoose model', async () => {
        process.env.DATA_STORE = 'mongo';
        for (const omitted of modelNames) {
          await expect(
            Test.createTestingModule({
              providers: [
                provider,
                ...modelNames
                  .filter((m) => m !== omitted)
                  .map((m) => ({
                    provide: getModelToken(m),
                    useValue: DUMMY_MODEL,
                  })),
              ],
            }).compile(),
          ).rejects.toThrow();
        }
      });
    },
  );
});
