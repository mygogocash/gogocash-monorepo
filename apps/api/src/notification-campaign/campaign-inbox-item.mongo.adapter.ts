import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  CampaignInboxItemPort,
  type CampaignInboxItemExportRow,
} from './campaign-inbox-item.port';
import {
  CampaignInboxItem,
  type CampaignInboxItemDocument,
} from './schemas/campaign-inbox-item.schema';

/**
 * `CampaignInboxItemPort` on MongoDB, the `campaign_inbox_items` collection.
 * The queries are the ones `CampaignInboxMemberDataService` sent itself
 * before the move, argument for argument: a lean `find` projecting
 * `campaign_id` and `created_at`, newest first, and one `deleteMany` on the
 * member.
 */
@Injectable()
export class MongoCampaignInboxItemAdapter extends CampaignInboxItemPort {
  constructor(
    @InjectModel(CampaignInboxItem.name)
    private readonly itemModel: Model<CampaignInboxItemDocument>,
  ) {
    super();
  }

  async listForMember(
    userId: Types.ObjectId,
  ): Promise<CampaignInboxItemExportRow[]> {
    return (await this.itemModel
      .find({ user_id: userId })
      .select({ campaign_id: 1, created_at: 1 })
      .sort({ created_at: -1, _id: -1 })
      .lean()) as unknown as CampaignInboxItemExportRow[];
  }

  async deleteForMember(userId: Types.ObjectId): Promise<number> {
    const result = await this.itemModel.deleteMany({ user_id: userId });
    return result.deletedCount ?? 0;
  }
}

/** The inbox item port, on MongoDB, for a module's providers. */
export const CAMPAIGN_INBOX_ITEM_PORT_PROVIDER: Provider = {
  provide: CampaignInboxItemPort,
  useClass: MongoCampaignInboxItemAdapter,
};
