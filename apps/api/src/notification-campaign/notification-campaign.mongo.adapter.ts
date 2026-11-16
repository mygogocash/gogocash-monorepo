import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  MEMBER_CAMPAIGN_FIELDS,
  type MemberCampaignProjection,
} from './campaign-inbox-rules';
import {
  NotificationCampaignPort,
  type CampaignSendStateRow,
  type CampaignSendWrite,
  type NewNotificationCampaign,
  type NotificationCampaignCopyRow,
  type NotificationCampaignRow,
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
 * `MEMBER_CAMPAIGN_FIELDS`. For the send (#6400 Part 19, from
 * `CampaignOutboxConsumerService`): the send-state `findById`, the
 * `$inc` of `dispatched_count` and the compare-and-set that marks the
 * campaign sent, each sent as the consumer sent it. None is awaited through
 * `.exec()`: a Mongoose query is awaited as it was. The clock is never read
 * here: the time of `sent_at` comes in as an argument. For the admin service
 * (#6400 Part 21): `createIndexes()`, the market `find` sorted newest first,
 * the `create` answered through `toObject()` (the default options, so an empty
 * nested object is left out as it was) and the `findOne` on id and market,
 * each as `NotificationCampaignService` sent it.
 */
@Injectable()
export class MongoNotificationCampaignAdapter extends NotificationCampaignPort {
  constructor(
    @InjectModel(NotificationCampaignDoc.name)
    private readonly campaignModel: Model<NotificationCampaignDocument>,
  ) {
    super();
  }

  async ensureIndexes(): Promise<void> {
    await this.campaignModel.createIndexes();
  }

  async listNewestInMarket(
    market: string,
    limit: number,
  ): Promise<NotificationCampaignRow[]> {
    return (await this.campaignModel
      .find({ market })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()) as unknown as NotificationCampaignRow[];
  }

  async createCampaign(
    fields: NewNotificationCampaign,
  ): Promise<NotificationCampaignRow> {
    const created = await this.campaignModel.create(fields);
    return created.toObject() as unknown as NotificationCampaignRow;
  }

  async findInMarket(
    id: Types.ObjectId,
    market: string,
  ): Promise<NotificationCampaignRow | null> {
    return (await this.campaignModel
      .findOne({ _id: id, market })
      .lean()) as unknown as NotificationCampaignRow | null;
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

  async readSendState(
    id: Types.ObjectId,
  ): Promise<CampaignSendStateRow | null> {
    return (await this.campaignModel
      .findById(id)
      .select({
        status: 1,
        send_token: 1,
        market: 1,
        copy: 1,
        audience: 1,
        channels: 1,
        path: 1,
        category: 1,
        expires_at: 1,
      })
      .lean()) as unknown as CampaignSendStateRow | null;
  }

  async addDispatched(id: Types.ObjectId, count: number): Promise<void> {
    await this.campaignModel.updateOne(
      { _id: id },
      { $inc: { dispatched_count: count } },
    );
  }

  async finishSending(
    id: Types.ObjectId,
    sendToken: string,
    at: Date,
  ): Promise<CampaignSendWrite> {
    const result = await this.campaignModel.updateOne(
      { _id: id, status: 'sending', send_token: sendToken },
      { $set: { status: 'sent', sent_at: at } },
    );
    return result?.matchedCount === 1 ? 'applied' : 'lost';
  }
}

/** The campaign port, on MongoDB, for a module's providers. */
export const NOTIFICATION_CAMPAIGN_PORT_PROVIDER: Provider = {
  provide: NotificationCampaignPort,
  useClass: MongoNotificationCampaignAdapter,
};
