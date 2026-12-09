import { Global, Module } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { GoogleDriveService } from 'src/google-drive/google-drive.service';
import type { Pool } from 'pg';

import { MediaOriginalArchiveService } from './media-original-archive.service';
import { MediaModule } from './media.module';
import { MongoMediaAdapter } from './media.mongo.adapter';
import { MediaPort } from './media.port';
import { PostgresMediaAdapter } from './media.postgres.adapter';
import { MediaOriginalArchive } from './schemas/media-original-archive.schema';
import { StoredMediaService } from './stored-media.service';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

@Global()
@Module({
  providers: [{ provide: getConnectionToken(), useValue: {} }],
  exports: [getConnectionToken()],
})
class FakeConnectionModule {}

describe('MediaModule DI compilation', () => {
  it('resolves MediaPort to MongoMediaAdapter and MediaOriginalArchiveService without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [FakeConnectionModule, AdminGuardAccountsModule, MediaModule],
    })
      .overrideProvider(getModelToken(MediaOriginalArchive.name))
      .useValue({})
      .overrideProvider(GoogleDriveService)
      .useValue({ uploadFile: jest.fn() })
      .compile();

    try {
      expect(moduleRef.get(MediaPort)).toBeInstanceOf(MongoMediaAdapter);
      expect(moduleRef.get(MediaOriginalArchiveService)).toBeInstanceOf(
        MediaOriginalArchiveService,
      );
      expect(moduleRef.get(StoredMediaService)).toBeInstanceOf(
        StoredMediaService,
      );
    } finally {
      await moduleRef.close();
    }
  });

  describe('when DATA_STORE=postgres', () => {
    const savedStore = process.env.DATA_STORE;
    const savedPgUrl = process.env.POSTGRES_URL;

    beforeEach(() => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = [
        'postgresql://test_user',
        ':test_password',
        '@db.example.test:5432/gogocash?sslmode=verify-full',
      ].join('');
    });

    afterEach(() => {
      if (savedStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = savedStore;
      if (savedPgUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = savedPgUrl;
    });

    it('resolves MediaPort to PostgresMediaAdapter without Mongo models', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [FakeConnectionModule, AdminGuardAccountsModule, MediaModule],
      })
        .overrideProvider(POSTGRES_POOL)
        .useValue({
          query: jest.fn(),
          connect: jest.fn(),
          end: jest.fn().mockResolvedValue(undefined),
        } as unknown as Pool)
        .overrideProvider(getModelToken(MediaOriginalArchive.name))
        .useValue({})
        .overrideProvider(GoogleDriveService)
        .useValue({ uploadFile: jest.fn() })
        .compile();

      try {
        expect(moduleRef.get(MediaPort)).toBeInstanceOf(PostgresMediaAdapter);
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
            MediaModule,
          ],
        })
          .overrideProvider(POSTGRES_POOL)
          .useValue(null)
          .overrideProvider(getModelToken(MediaOriginalArchive.name))
          .useValue({})
          .overrideProvider(GoogleDriveService)
          .useValue({ uploadFile: jest.fn() })
          .compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    });
  });
});
