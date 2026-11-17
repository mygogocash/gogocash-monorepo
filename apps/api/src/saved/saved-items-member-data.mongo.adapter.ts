import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  SavedItemsMemberDataPort,
  type SavedExportRow,
} from './saved-items-member-data.port';
import { SavedItem } from './schemas/saved-item.schema';

/**
 * `SavedItemsMemberDataPort` on MongoDB (#6397 Part 2). The export query
 * stays the unprojected lean read, oldest first, so the recorded command
 * is unchanged. The port then returns only kind, ref and createdAt.
 * Erasure is deleteMany and the deleted count, or zero when the driver
 * omits it. A store error is rethrown so the account erasure retries.
 */
@Injectable()
export class MongoSavedItemsMemberDataAdapter extends SavedItemsMemberDataPort {
  constructor(
    @InjectModel(SavedItem.name)
    private readonly savedModel: Model<SavedItem>,
  ) {
    super();
  }

  async listForExport(userId: string): Promise<SavedExportRow[]> {
    const rows = await this.savedModel
      .find({ user_id: new Types.ObjectId(userId) })
      .sort({ createdAt: 1 })
      .lean();
    return rows.map((row) => ({
      kind: row.kind,
      ref: row.ref,
      createdAt: row.createdAt,
    }));
  }

  async purge(userId: string): Promise<number> {
    const result = await this.savedModel.deleteMany({
      user_id: new Types.ObjectId(userId),
    });
    return result.deletedCount ?? 0;
  }
}

/** The member-data port, on MongoDB, for the PDPA module's providers. */
export const SAVED_ITEMS_MEMBER_DATA_PORT_PROVIDER: Provider = {
  provide: SavedItemsMemberDataPort,
  useClass: MongoSavedItemsMemberDataAdapter,
};
