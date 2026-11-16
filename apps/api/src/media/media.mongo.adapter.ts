import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { MediaPort, type MediaOriginalRecord } from './media.port';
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

/** The archive port, on MongoDB, for the media module's providers. */
export const MEDIA_PORT_PROVIDER: Provider = {
  provide: MediaPort,
  useClass: MongoMediaAdapter,
};
