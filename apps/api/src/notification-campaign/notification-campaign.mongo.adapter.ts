import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  MEMBER_CAMPAIGN_FIELDS,
  type MemberCampaignProjection,
} from './campaign-inbox-rules';
import {
  NotificationCampaignPort,
  type NotificationCampaignCopyRow,
} from './notification-campaign.port';
import {
  NotificationCampaignDoc,
  type NotificationCampaignDocument,
} from './schemas/notification-campaign.schema';

/**
 * `NotificationCampaignPort` on MongoDB, the `notification_campaigns`
 * collection. The query is the one `CampaignInboxMemberDataService` sent
 * itself before the move: a lean `find` on `_id: { $in }` projecting
 * `category` and `copy`. For the feed (#6400 Part 9, from
 * `CampaignUpdatesService`): the same find projecting
 * `MEMBER_CAMPAIGN_FIELDS`.
 */
@Injectable()
export class MongoNotificationCampaignAdapter extends NotificationCampaignPort {
  constructor(
    @InjectModel(NotificationCampaignDoc.name)
    private readonly campaignModel: Model<NotificationCampaignDocument>,
  ) {
    super();
  }

  async listCopyByIds(
    ids: readonly Types.ObjectId[],
  ): Promise<NotificationCampaignCopyRow[]> {
    return (await this.campaignModel
      .find({ _id: { $in: ids } })
      .select({ category: 1, copy: 1 })
      .lean()) as unknown as NotificationCampaignCopyRow[];
  }

  async listMemberViewByIds(
    ids: readonly Types.ObjectId[],
  ): Promise<MemberCampaignProjection[]> {
    return (await this.campaignModel
      .find({ _id: { $in: ids } })
      .select(MEMBER_CAMPAIGN_FIELDS)
      .lean()) as unknown as MemberCampaignProjection[];
  }
}

/** The campaign port, on MongoDB, for a module's providers. */
export const NOTIFICATION_CAMPAIGN_PORT_PROVIDER: Provider = {
  provide: NotificationCampaignPort,
  useClass: MongoNotificationCampaignAdapter,
};
