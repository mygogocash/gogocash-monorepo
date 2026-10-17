import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { SavedItem, type SavedItemDocument } from './schemas/saved-item.schema';

export type SavedItemsMemberExport = {
  savedItems: Record<string, unknown>[];
};

type Row = Record<string, unknown>;

/**
 * The member's saved shops and saved products, for the two PDPA duties that
 * are hand-maintained lists elsewhere: the export (PdpaGatherService) and the
 * erasure (UserService.purgeDueAccountDeletions). Same pattern as
 * DailyCheckinMemberDataService.
 *
 * Export is allowlisted: what was saved (kind and ref) and when. The row id,
 * member id and version key are internal.
 *
 * Erasure deletes every saved row: a list of hearts has no retention duty.
 */
@Injectable()
export class SavedItemsMemberDataService {
  constructor(
    @InjectModel(SavedItem.name)
    private readonly savedModel: Model<SavedItemDocument>,
  ) {}

  async gatherForUser(userId: string): Promise<SavedItemsMemberExport> {
    if (!Types.ObjectId.isValid(userId)) return { savedItems: [] };
    const oid = new Types.ObjectId(userId);
    const rows = await this.savedModel
      .find({ user_id: oid })
      .sort({ createdAt: 1 })
      .lean();
    return {
      savedItems: (rows as unknown as Row[]).map((row) => ({
        kind: row.kind,
        ref: row.ref,
        savedAt: row.createdAt,
      })),
    };
  }

  /**
   * Erasure. Store errors propagate on purpose: the caller skips the
   * anonymizing write and retries the whole account on the next run, rather
   * than marking it erased while these rows survive.
   */
  async purgeForUser(userId: Types.ObjectId): Promise<{ items: number }> {
    const result = await this.savedModel.deleteMany({ user_id: userId });
    return { items: result.deletedCount ?? 0 };
  }
}
