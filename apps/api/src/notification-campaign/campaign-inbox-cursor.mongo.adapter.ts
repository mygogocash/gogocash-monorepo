import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  CampaignInboxCursorPort,
  type CampaignInboxCursorExportRow,
  type CampaignInboxReadThroughRow,
} from './campaign-inbox-cursor.port';
import {
  CampaignInboxCursor,
  type CampaignInboxCursorDocument,
} from './schemas/campaign-inbox-cursor.schema';

/**
 * `CampaignInboxCursorPort` on MongoDB, the `campaign_inbox_cursors`
 * collection. The queries are the ones `CampaignInboxMemberDataService` sent
 * itself before the move. For the member data: a lean `findOne` projecting
 * `read_through_at` and `updatedAt`, and one `deleteMany` on the member. For
 * the feed (#6400 Part 9, from `CampaignUpdatesService`): a lean `findOne`
 * projecting `read_through_at`, and an `updateOne` with `$max` and `upsert`,
 * run again once when a first use lost the race to create the row (11000).
 */
const DUPLICATE_KEY = 11000;

@Injectable()
export class MongoCampaignInboxCursorAdapter extends CampaignInboxCursorPort {
  constructor(
    @InjectModel(CampaignInboxCursor.name)
    private readonly cursorModel: Model<CampaignInboxCursorDocument>,
  ) {
    super();
  }

  async findForMember(
    userId: Types.ObjectId,
  ): Promise<CampaignInboxCursorExportRow | null> {
    return (await this.cursorModel
      .findOne({ user_id: userId })
      .select({ read_through_at: 1, updatedAt: 1 })
      .lean()) as unknown as CampaignInboxCursorExportRow | null;
  }

  async findReadThroughForMember(
    userId: Types.ObjectId,
  ): Promise<CampaignInboxReadThroughRow | null> {
    return (await this.cursorModel
      .findOne({ user_id: userId })
      .select({ read_through_at: 1 })
      .lean()) as unknown as CampaignInboxReadThroughRow | null;
  }

  async advanceReadThrough(
    userId: Types.ObjectId,
    through: Date,
  ): Promise<void> {
    const write = () =>
      this.cursorModel.updateOne(
        { user_id: userId },
        { $max: { read_through_at: through } },
        { upsert: true },
      );
    try {
      await write();
    } catch (error) {
      // Two first reads racing to insert the member's cursor row: the loser
      // retries as a plain update of the row the winner created.
      if ((error as { code?: number })?.code !== DUPLICATE_KEY) throw error;
      await write();
    }
  }

  async ensureIndexes(): Promise<void> {
    await this.cursorModel.createIndexes();
  }

  async deleteForMember(userId: Types.ObjectId): Promise<number> {
    const result = await this.cursorModel.deleteMany({ user_id: userId });
    return result.deletedCount ?? 0;
  }
}

/** The inbox cursor port, on MongoDB, for a module's providers. */
export const CAMPAIGN_INBOX_CURSOR_PORT_PROVIDER: Provider = {
  provide: CampaignInboxCursorPort,
  useClass: MongoCampaignInboxCursorAdapter,
};
