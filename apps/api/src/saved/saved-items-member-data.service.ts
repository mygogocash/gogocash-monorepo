import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import { SavedItemsMemberDataPort } from './saved-items-member-data.port';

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
  constructor(private readonly port: SavedItemsMemberDataPort) {}

  async gatherForUser(userId: string): Promise<SavedItemsMemberExport> {
    if (!Types.ObjectId.isValid(userId)) return { savedItems: [] };
    const rows = await this.port.listForExport(userId);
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
    const items = await this.port.purge(userId.toHexString());
    return { items };
  }
}
