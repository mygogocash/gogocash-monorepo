import { Global, Module } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { GoogleDriveService } from 'src/google-drive/google-drive.service';

import { MediaOriginalArchiveService } from './media-original-archive.service';
import { MediaModule } from './media.module';
import { MongoMediaAdapter } from './media.mongo.adapter';
import { MediaPort } from './media.port';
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
});
