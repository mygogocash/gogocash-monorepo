import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  CampaignInboxCursorPort,
  type CampaignInboxCursorExportRow,
} from './campaign-inbox-cursor.port';
import {
  CampaignInboxCursor,
  type CampaignInboxCursorDocument,
} from './schemas/campaign-inbox-cursor.schema';

/**
 * `CampaignInboxCursorPort` on MongoDB, the `campaign_inbox_cursors`
 * collection. The queries are the ones `CampaignInboxMemberDataService` sent
 * itself before the move: a lean `findOne` projecting `read_through_at` and
 * `updatedAt`, and one `deleteMany` on the member.
 */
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
