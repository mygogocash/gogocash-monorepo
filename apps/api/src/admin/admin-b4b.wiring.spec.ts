import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { MyCashbackClaimOtp } from 'src/user/schemas/mycashback-claim-otp.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';

import { AdminModule } from './admin.module';
import {
  ADMIN_MYCASHBACK_CLAIM_PORT_PROVIDER,
  MongoAdminMyCashbackClaimAdapter,
} from './mycashback-claim/admin-mycashback-claim.mongo.adapter';
import { AdminMyCashbackClaimPort } from './mycashback-claim/admin-mycashback-claim.port';
import { PostgresAdminMyCashbackClaimAdapter } from './mycashback-claim/admin-mycashback-claim.postgres.adapter';
import { AdminMyCashbackClaimService } from './mycashback-claim/admin-mycashback-claim.service';

describe('Wave 3C-8b admin port wiring (AdminMyCashbackClaimPort)', () => {
  it('registers ADMIN_MYCASHBACK_CLAIM_PORT_PROVIDER and imports DataAccessModule on AdminModule', () => {
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AdminModule)).toEqual(
      expect.arrayContaining([DataAccessModule]),
    );
    expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AdminModule)).toEqual(
      expect.arrayContaining([ADMIN_MYCASHBACK_CLAIM_PORT_PROVIDER]),
    );

    const paramTypes = (Reflect.getMetadata(
      'design:paramtypes',
      AdminMyCashbackClaimService,
    ) ?? []) as unknown[];
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      AdminMyCashbackClaimService,
    ) ?? []) as Array<{ index: number; param: unknown }>;
    const injectedTokens = [
      ...paramTypes,
      ...declared.map((entry) => entry.param),
    ];
    expect(injectedTokens).toContain(AdminMyCashbackClaimPort);
  });

  it('switches AdminMyCashbackClaimPort on DATA_STORE and fails closed cleanly', async () => {
    const originalDataStore = process.env.DATA_STORE;
    const originalPostgresUrl = process.env.POSTGRES_URL;
    try {
      delete process.env.DATA_STORE;
      delete process.env.POSTGRES_URL;

      const mongoRef = await Test.createTestingModule({
        providers: [
          {
            provide: getModelToken(MyCashbackClaimOtp.name),
            useValue: { name: MyCashbackClaimOtp.name },
          },
          {
            provide: getModelToken(User.name),
            useValue: { name: User.name },
          },
          {
            provide: getModelToken(UserMyCashback.name),
            useValue: { name: UserMyCashback.name },
          },
          ADMIN_MYCASHBACK_CLAIM_PORT_PROVIDER,
        ],
      }).compile();
      expect(mongoRef.get(AdminMyCashbackClaimPort)).toBeInstanceOf(
        MongoAdminMyCashbackClaimAdapter,
      );

      await expect(
        Test.createTestingModule({
          providers: [ADMIN_MYCASHBACK_CLAIM_PORT_PROVIDER],
        }).compile(),
      ).rejects.toThrow(/Mongoose models are required/i);

      const fakePool = {
        query: jest.fn(),
        connect: jest.fn(),
        end: jest.fn(),
      } as unknown as Pool;
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/gogocash_test?sslmode=require';

      const pgRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: fakePool },
          ADMIN_MYCASHBACK_CLAIM_PORT_PROVIDER,
        ],
      }).compile();
      expect(pgRef.get(AdminMyCashbackClaimPort)).toBeInstanceOf(
        PostgresAdminMyCashbackClaimAdapter,
      );

      await expect(
        Test.createTestingModule({
          providers: [
            { provide: POSTGRES_POOL, useValue: null },
            ADMIN_MYCASHBACK_CLAIM_PORT_PROVIDER,
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (originalDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = originalDataStore;
      if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = originalPostgresUrl;
    }
  });
});
