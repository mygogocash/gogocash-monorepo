import type { NotificationCampaignScheduleReviewReason } from '@gogocash/contracts';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  auditNotificationCampaignAudience,
  type NotificationCampaignAudienceAuditDatabase,
  type NotificationCampaignAudienceAuditReport,
} from './notification-campaign-audience-audit';
import {
  MEMBER_CAMPAIGN_FIELDS,
  type MemberCampaignProjection,
} from './campaign-inbox-rules';
import {
  NotificationCampaignPort,
  type CampaignApproval,
  type CampaignApprovalPin,
  type CampaignEdit,
  type CampaignExplicitSendStart,
  type CampaignRetraction,
  type CampaignSendBack,
  type CampaignSendStart,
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
 * each as `NotificationCampaignService` sent it. For the admin's state changes
 * (#6400 Part 22): the six `findOneAndUpdate` calls of the edit, the two
 * cancels, the approval, the send-back and the retraction, each with
 * `{ returnDocument: 'after' }` and `lean()` as the service sent them. The
 * clock is never read here: every time comes in as an argument. For the two
 * paths that start a send and the scheduler's marks (#6400 Part 23): the
 * explicit send's claim, the schedule lease (sorted by `scheduled_at`), the
 * claim of a leased campaign, and the two review marks (`updateOne`, answered
 * `'applied'` or `'lost'` from `matchedCount`). The token, the times, the
 * counts and the status all come in as arguments.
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

  async saveEdits(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    edit: CampaignEdit,
  ): Promise<NotificationCampaignRow | null> {
    return (await this.campaignModel
      .findOneAndUpdate(
        { _id: id, market, status: { $in: [...fromStatuses] } },
        {
          $set: {
            name: edit.name,
            copy: edit.copy,
            audience: edit.audience,
            channels: edit.channels,
            path: edit.path,
            status: edit.status,
            scheduled_at: edit.scheduled_at,
            ...(edit.scheduled_recipient_count === undefined
              ? {}
              : { scheduled_recipient_count: edit.scheduled_recipient_count }),
            ...(edit.category ? { category: edit.category } : {}),
            ...(edit.expires_at ? { expires_at: edit.expires_at } : {}),
            ...(edit.updated_by ? { updated_by: edit.updated_by } : {}),
            // D5 (#4232): a campaign saved before D5 now falls under it.
            approval_required: true,
            schedule_attempts: 0,
          },
          $unset: {
            ...(edit.scheduled_recipient_count === undefined
              ? { scheduled_recipient_count: 1 }
              : {}),
            ...(edit.category ? {} : { category: 1 }),
            ...(edit.expires_at ? {} : { expires_at: 1 }),
            // Any edit voids a second-admin approval: it signed off on the
            // copy as it was, not as it is now. Clearing the approver and the
            // content hash is also what makes a send racing this edit miss
            // its conditional transition.
            approved_by: 1,
            approved_at: 1,
            approved_content_hash: 1,
            // The writer has acted on a send-back note (#4232).
            send_back: 1,
            schedule_actual_recipient_count: 1,
            schedule_review_reason: 1,
            schedule_lease_token: 1,
            schedule_lease_expires_at: 1,
          },
        },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as NotificationCampaignRow | null;
  }

  async cancelUnsent(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    at: Date,
  ): Promise<NotificationCampaignRow | null> {
    return (await this.campaignModel
      .findOneAndUpdate(
        { _id: id, market, status: { $in: [...fromStatuses] } },
        {
          $set: {
            status: 'cancelled',
            cancelled_at: at,
            // D5 (#4232): a campaign cancelled before it started sending is
            // cancelled under D5, like a save, so it is stamped.
            approval_required: true,
          },
        },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as NotificationCampaignRow | null;
  }

  async cancelInFlight(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    at: Date,
  ): Promise<NotificationCampaignRow | null> {
    return (await this.campaignModel
      .findOneAndUpdate(
        { _id: id, market, status: { $in: [...fromStatuses] } },
        // One already sending keeps the rule it started under, so a send that
        // began before D5 does not read as an unapproved one.
        { $set: { status: 'cancelled', cancelled_at: at } },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as NotificationCampaignRow | null;
  }

  async approve(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    expectedUpdatedAt: Date | undefined,
    approval: CampaignApproval,
  ): Promise<NotificationCampaignRow | null> {
    return (await this.campaignModel
      .findOneAndUpdate(
        {
          _id: id,
          market,
          status: { $in: [...fromStatuses] },
          // The version the approver was shown, when the caller names one.
          ...(expectedUpdatedAt ? { updatedAt: expectedUpdatedAt } : {}),
        },
        {
          $set: {
            approved_by: approval.by,
            approved_at: approval.at,
            approved_content_hash: approval.contentHash,
          },
          // An approval answers an earlier send-back note (#4232).
          $unset: { send_back: 1 },
        },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as NotificationCampaignRow | null;
  }

  async sendBack(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    expectedUpdatedAt: Date | undefined,
    sendBack: CampaignSendBack,
  ): Promise<NotificationCampaignRow | null> {
    return (await this.campaignModel
      .findOneAndUpdate(
        {
          _id: id,
          market,
          status: { $in: [...fromStatuses] },
          ...(expectedUpdatedAt ? { updatedAt: expectedUpdatedAt } : {}),
        },
        {
          $set: {
            status: 'draft',
            scheduled_at: null,
            schedule_attempts: 0,
            send_back: {
              note: sendBack.note,
              by: sendBack.by,
              at: sendBack.at,
            },
          },
          $unset: {
            approved_by: 1,
            approved_at: 1,
            approved_content_hash: 1,
            scheduled_recipient_count: 1,
            schedule_actual_recipient_count: 1,
            schedule_review_reason: 1,
            schedule_lease_token: 1,
            schedule_lease_expires_at: 1,
          },
        },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as NotificationCampaignRow | null;
  }

  async retract(
    id: Types.ObjectId,
    market: string,
    retraction: CampaignRetraction,
  ): Promise<NotificationCampaignRow | null> {
    return (await this.campaignModel
      .findOneAndUpdate(
        { _id: id, market, status: 'sent', retracted_at: null },
        {
          $set: {
            retracted_at: retraction.at,
            retracted_by: retraction.by,
            retract_reason: retraction.reason,
          },
        },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as NotificationCampaignRow | null;
  }

  async claimForSend(
    id: Types.ObjectId,
    market: string,
    fromStatuses: readonly string[],
    expectedUpdatedAt: Date | undefined,
    pin: CampaignApprovalPin,
    start: CampaignExplicitSendStart,
  ): Promise<NotificationCampaignRow | null> {
    return (await this.campaignModel
      .findOneAndUpdate(
        {
          _id: id,
          market,
          status: { $in: [...fromStatuses] },
          // The version the sender loaded, when the loaded row has one.
          ...(expectedUpdatedAt ? { updatedAt: expectedUpdatedAt } : {}),
          approved_by: pin.approvedBy,
          approved_content_hash: pin.approvedContentHash,
        },
        {
          $set: {
            status: start.status,
            send_token: start.sendToken,
            send_started_at: start.startedAt,
            recipient_count: start.recipientCount,
            dispatched_count: 0,
            sent_at: start.sentAt,
            cancelled_at: null,
            // The rule it was sent under (D5, #4232).
            approval_required: true,
            ...(start.sentBy ? { sent_by: start.sentBy } : {}),
            ...(start.audit ? { audience_audit: start.audit } : {}),
          },
        },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as NotificationCampaignRow | null;
  }

  async leaseDueSchedule(
    now: Date,
    leaseToken: string,
    leaseExpiresAt: Date,
  ): Promise<NotificationCampaignRow | null> {
    return (await this.campaignModel
      .findOneAndUpdate(
        {
          status: 'scheduled',
          scheduled_at: { $lte: now },
          $or: [
            { schedule_lease_expires_at: { $lte: now } },
            { schedule_lease_expires_at: { $exists: false } },
          ],
        },
        {
          $set: {
            schedule_lease_token: leaseToken,
            schedule_lease_expires_at: leaseExpiresAt,
          },
          $inc: { schedule_attempts: 1 },
        },
        { returnDocument: 'after', sort: { scheduled_at: 1 } },
      )
      .lean()) as unknown as NotificationCampaignRow | null;
  }

  async claimScheduledSend(
    id: Types.ObjectId,
    leaseToken: string,
    pin: CampaignApprovalPin,
    start: CampaignSendStart,
  ): Promise<NotificationCampaignRow | null> {
    return (await this.campaignModel
      .findOneAndUpdate(
        {
          _id: id,
          status: 'scheduled',
          schedule_lease_token: leaseToken,
          approved_by: pin.approvedBy,
          approved_content_hash: pin.approvedContentHash,
        },
        {
          $set: {
            status: start.status,
            send_token: start.sendToken,
            send_started_at: start.startedAt,
            recipient_count: start.recipientCount,
            dispatched_count: 0,
            sent_at: start.sentAt,
            // The rule it was sent under (D5, #4232).
            approval_required: true,
            ...(start.audit ? { audience_audit: start.audit } : {}),
          },
          $unset: {
            schedule_lease_token: 1,
            schedule_lease_expires_at: 1,
          },
        },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as NotificationCampaignRow | null;
  }

  async markSendNeedsReview(
    id: Types.ObjectId,
    sendToken: string,
    reason: NotificationCampaignScheduleReviewReason,
    actualRecipientCount: number,
  ): Promise<CampaignSendWrite> {
    const result = await this.campaignModel.updateOne(
      { _id: id, status: 'sending', send_token: sendToken },
      {
        $set: {
          status: 'review_required',
          schedule_review_reason: reason,
          schedule_actual_recipient_count: actualRecipientCount,
        },
      },
    );
    return result?.matchedCount === 1 ? 'applied' : 'lost';
  }

  async markScheduleNeedsReview(
    id: Types.ObjectId,
    leaseToken: string,
    reason: NotificationCampaignScheduleReviewReason,
    actualRecipientCount?: number,
  ): Promise<CampaignSendWrite> {
    const result = await this.campaignModel.updateOne(
      { _id: id, status: 'scheduled', schedule_lease_token: leaseToken },
      {
        $set: {
          status: 'review_required',
          schedule_review_reason: reason,
          ...(actualRecipientCount === undefined
            ? {}
            : { schedule_actual_recipient_count: actualRecipientCount }),
        },
        $unset: {
          schedule_lease_token: 1,
          schedule_lease_expires_at: 1,
        },
      },
    );
    return result?.matchedCount === 1 ? 'applied' : 'lost';
  }

  async auditAudience(
    campaignId: string,
  ): Promise<NotificationCampaignAudienceAuditReport | null> {
    const database = (
      this.campaignModel as unknown as { db?: { db?: unknown } }
    ).db?.db;
    if (!database) return null;
    return auditNotificationCampaignAudience(
      database as NotificationCampaignAudienceAuditDatabase,
      campaignId,
    );
  }
}
