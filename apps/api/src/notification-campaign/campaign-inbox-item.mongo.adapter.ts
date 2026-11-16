import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  CampaignInboxItemPort,
  type CampaignInboxFeedQuery,
  type CampaignInboxFeedRow,
  type CampaignInboxItemExportRow,
} from './campaign-inbox-item.port';
import {
  CampaignInboxItem,
  type CampaignInboxItemDocument,
} from './schemas/campaign-inbox-item.schema';

/**
 * `CampaignInboxItemPort` on MongoDB, the `campaign_inbox_items` collection.
 * The queries are the ones `CampaignInboxMemberDataService` sent itself
 * before the move, argument for argument. For the member data: a lean `find`
 * projecting `campaign_id` and `created_at`, newest first, and one
 * `deleteMany` on the member. For the feed (#6400 Part 9, from
 * `CampaignUpdatesService`): a lean `find` with no projection, the same
 * filter and sort and a limit, and a lean `findOne` on campaign and member.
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

  async listFeedPage(
    userId: Types.ObjectId,
    query: CampaignInboxFeedQuery,
  ): Promise<CampaignInboxFeedRow[]> {
    const filter: Record<string, unknown> = { user_id: userId };
    if (query.after) {
      filter.$or = [
        { created_at: { $lt: query.after.createdAt } },
        { created_at: query.after.createdAt, _id: { $lt: query.after.id } },
      ];
    }
    if (query.deliveredAfter) {
      filter.created_at = { $gt: query.deliveredAfter };
    }
    return (await this.itemModel
      .find(filter as never)
      .sort({ created_at: -1, _id: -1 })
      .limit(query.limit)
      .lean()) as unknown as CampaignInboxFeedRow[];
  }

  async findForMemberAndCampaign(
    userId: Types.ObjectId,
    campaignId: Types.ObjectId,
  ): Promise<CampaignInboxFeedRow | null> {
    return (await this.itemModel
      .findOne({ campaign_id: campaignId, user_id: userId })
      .lean()) as unknown as CampaignInboxFeedRow | null;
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
