import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel, getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { MediaPort, type MediaOriginalRecord } from './media.port';
import { PostgresMediaAdapter } from './media.postgres.adapter';
import {
  MediaOriginalArchive,
  type MediaOriginalArchiveDocument,
} from './schemas/media-original-archive.schema';

/**
 * `MediaPort` on MongoDB, the `media_original_archive` collection (#6396
 * Part 1). The update is the one `MediaOriginalArchiveService` sent itself
 * before the move: an upsert keyed by `object_key`, awaited without `.exec()`.
 */
@Injectable()
export class MongoMediaAdapter extends MediaPort {
  constructor(
    @InjectModel(MediaOriginalArchive.name)
    private readonly archiveModel: Model<MediaOriginalArchiveDocument>,
  ) {
    super();
  }

  async upsertOriginal(record: MediaOriginalRecord): Promise<void> {
    await this.archiveModel.updateOne(
      { object_key: record.object_key },
      {
        $set: {
          object_key: record.object_key,
          served_url: record.served_url,
          folder: record.folder,
          drive_file_id: record.drive_file_id,
          drive_url: record.drive_url,
          content_type: record.content_type,
          sha256: record.sha256,
        },
      },
      { upsert: true },
    );
  }
}

/** The archive port, routed by `DATA_STORE` (`mongo` default, `postgres` fail-closed). */
export const MEDIA_PORT_PROVIDER: Provider = {
  provide: MediaPort,
  useFactory: (
    pool: Pool | null | undefined,
    archiveModel: Model<MediaOriginalArchiveDocument> | undefined,
  ): MediaPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresMediaAdapter(pool);
    }
    if (!archiveModel) {
      throw new Error(
        'MongoMediaAdapter requires MediaOriginalArchive model when DATA_STORE is mongo.',
      );
    }
    return new MongoMediaAdapter(archiveModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(MediaOriginalArchive.name), optional: true },
  ],
};
