import { Global, Module } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AdminActivityEvent } from '../admin/activity/schemas/admin-activity-event.schema';
import { AdminRegion } from '../admin/scope/admin-region.schema';
import { UserAdmin } from '../admin/user-admin/schemas/user-admin.schema';
import { POSTGRES_POOL } from '../data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from '../data-access/transaction.mongo.adapter';
import { PostgresTransactionAdapter } from '../data-access/postgres/transaction.postgres.adapter';
import { MongoTransactionAdapter } from '../data-access/transaction.mongo.adapter';
import { TransactionPort } from '../data-access/transaction.port';
import { AuthProviderAvailabilityModule } from './auth-provider-availability.module';
import { MongoAuthProviderAvailabilityAdapter } from './auth-provider-availability.mongo.adapter';
import { AuthProviderAvailabilityPort } from './auth-provider-availability.port';
import { PostgresAuthProviderAvailabilityAdapter } from './auth-provider-availability.postgres.adapter';
import { AuthProviderAvailabilityService } from './auth-provider-availability.service';
import { AuthProviderAvailabilityEntry } from './schemas/auth-provider-availability.schema';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

@Global()
@Module({
  providers: [{ provide: getConnectionToken(), useValue: {} }],
  exports: [getConnectionToken()],
})
class FakeConnectionModule {}

describe('AuthProviderAvailabilityModule DI', () => {
  it('resolves the port to the Mongo adapter and the service', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        FakeConnectionModule,
        AdminGuardAccountsModule,
        AuthProviderAvailabilityModule,
      ],
    })
      .overrideProvider(getModelToken(AuthProviderAvailabilityEntry.name))
      .useValue({})
      .overrideProvider(getModelToken(AdminActivityEvent.name))
      .useValue({})
      .overrideProvider(getModelToken(AdminRegion.name))
      .useValue({})
      .overrideProvider(getModelToken(UserAdmin.name))
      .useValue({})
      .compile();

    try {
      expect(moduleRef.get(AuthProviderAvailabilityPort)).toBeInstanceOf(
        MongoAuthProviderAvailabilityAdapter,
      );
      expect(moduleRef.get(TransactionPort)).toBeInstanceOf(
        MongoTransactionAdapter,
      );
      expect(moduleRef.get(AuthProviderAvailabilityService)).toBeInstanceOf(
        AuthProviderAvailabilityService,
      );
    } finally {
      await moduleRef.close();
    }
  });

  describe('DATA_STORE=postgres', () => {
    const prevDataStore = process.env.DATA_STORE;
    const prevPostgresUrl = process.env.POSTGRES_URL;

    beforeEach(() => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = [
        'postgresql://test_user',
        ':test_password',
        '@db.example.test:5432/gogocash?sslmode=verify-full',
      ].join('');
    });

    afterEach(() => {
      if (prevDataStore === undefined) {
        delete process.env.DATA_STORE;
      } else {
        process.env.DATA_STORE = prevDataStore;
      }
      if (prevPostgresUrl === undefined) {
        delete process.env.POSTGRES_URL;
      } else {
        process.env.POSTGRES_URL = prevPostgresUrl;
      }
    });

    it('resolves the port to PostgresAuthProviderAvailabilityAdapter when POSTGRES_POOL is provided', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          FakeConnectionModule,
          AdminGuardAccountsModule,
          AuthProviderAvailabilityModule,
        ],
      })
        .overrideProvider(POSTGRES_POOL)
        .useValue({ query: jest.fn(), connect: jest.fn(), end: jest.fn() })
        .overrideProvider(getModelToken(AuthProviderAvailabilityEntry.name))
        .useValue({})
        .overrideProvider(getModelToken(AdminActivityEvent.name))
        .useValue({})
        .overrideProvider(getModelToken(AdminRegion.name))
        .useValue({})
        .overrideProvider(getModelToken(UserAdmin.name))
        .useValue({})
        .compile();

      try {
        expect(moduleRef.get(AuthProviderAvailabilityPort)).toBeInstanceOf(
          PostgresAuthProviderAvailabilityAdapter,
        );
        expect(moduleRef.get(TransactionPort)).toBeInstanceOf(
          PostgresTransactionAdapter,
        );
      } finally {
        await moduleRef.close();
      }
    });

    it('fails closed when POSTGRES_POOL is missing', async () => {
      await expect(
        Test.createTestingModule({
          imports: [
            FakeConnectionModule,
            AdminGuardAccountsModule,
            AuthProviderAvailabilityModule,
          ],
        })
          .overrideProvider(POSTGRES_POOL)
          .useValue(null)
          .overrideProvider(getModelToken(AuthProviderAvailabilityEntry.name))
          .useValue({})
          .overrideProvider(getModelToken(AdminActivityEvent.name))
          .useValue({})
          .overrideProvider(getModelToken(AdminRegion.name))
          .useValue({})
          .overrideProvider(getModelToken(UserAdmin.name))
          .useValue({})
          .compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    });
  });
});
