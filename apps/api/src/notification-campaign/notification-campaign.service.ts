import { randomUUID } from 'node:crypto';

import {
  NOTIFICATION_CAMPAIGN_BATCH_SIZE,
  NOTIFICATION_CAMPAIGN_STATUSES,
  type NotificationCampaign,
  type NotificationCampaignAudience,
  type NotificationCampaignAudiencePreview,
  type NotificationCampaignChannel,
  type NotificationCampaignCopyByLocale,
  type NotificationCampaignEmailRow,
  type NotificationCampaignListResponse,
  type NotificationCampaignStatus,
} from '@gogocash/contracts';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  assertCanMutateGlobal,
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { CountriesService } from 'src/countries/countries.service';
import { User } from 'src/user/schemas/user.schema';
import { requireAdminCmsMarket } from 'src/utils/strict-cms-market';

import type {
  SaveNotificationCampaignDto,
  SendNotificationCampaignDto,
} from './dto/notification-campaign.dto';
import {
  buildCampaignAudienceFilter,
  campaignPushPayload,
  emailDeliverableUserMatch,
  normalizeAudienceValues,
  normalizeCampaignChannels,
} from './notification-campaign-audience';
import { areNotificationCampaignsEnabled } from './notification-campaign-enabled';
import {
  CampaignOutbox,
  CampaignOutboxDocument,
} from './schemas/campaign-outbox.schema';
import { CampaignRecipient } from './schemas/campaign-recipient.schema';
import {
  NotificationCampaignDoc,
  NotificationCampaignDocument,
} from './schemas/notification-campaign.schema';

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/** Mongo's duplicate-key error code. */
const DUPLICATE_KEY = 11000;

/** Statuses a save or a send may start from. */
const EDITABLE_STATUSES: readonly NotificationCampaignStatus[] = [
  'draft',
  'scheduled',
  'review_required',
];

/** Statuses a cancel may act on. `sending` included — that is the point. */
const CANCELLABLE_STATUSES: readonly NotificationCampaignStatus[] = [
  'draft',
  'scheduled',
  'review_required',
  'sending',
];
const SCHEDULE_LEASE_MS = 60_000;
const SCHEDULES_PER_TICK = 5;
const SCHEDULE_MAX_ATTEMPTS = 3;

type CampaignRow = {
  _id: Types.ObjectId;
  name?: string;
  market?: string;
  status?: string;
  copy?: NotificationCampaignCopyByLocale;
  audience?: NotificationCampaignAudience;
  channels?: NotificationCampaignChannel[];
  path?: string;
  scheduled_at?: Date | null;
  scheduled_recipient_count?: number;
  schedule_actual_recipient_count?: number;
  schedule_review_reason?: string;
  schedule_attempts?: number;
  sent_at?: Date | null;
  recipient_count?: number;
  dispatched_count?: number;
  createdAt?: Date;
  updatedAt?: Date;
};

function iso(value: Date | null | undefined): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

function toContract(row: CampaignRow): NotificationCampaign {
  const persistedStatus = String(row.status ?? '');
  const status: NotificationCampaignStatus = (
    NOTIFICATION_CAMPAIGN_STATUSES as readonly string[]
  ).includes(persistedStatus)
    ? (persistedStatus as NotificationCampaignStatus)
    : 'draft';
  return {
    id: String(row._id),
    name: String(row.name ?? ''),
    status,
    copy: (row.copy ?? {}) as NotificationCampaignCopyByLocale,
    audience: (row.audience ?? {}) as NotificationCampaignAudience,
    channels: normalizeCampaignChannels(row.channels),
    ...(row.path ? { path: row.path } : {}),
    scheduled_at: iso(row.scheduled_at),
    sent_at: iso(row.sent_at),
    recipient_count: Number(row.recipient_count ?? 0),
    ...(Number.isInteger(row.scheduled_recipient_count)
      ? { scheduled_recipient_count: row.scheduled_recipient_count }
      : {}),
    ...(Number.isInteger(row.schedule_actual_recipient_count)
      ? { schedule_actual_recipient_count: row.schedule_actual_recipient_count }
      : {}),
    ...(row.schedule_review_reason
      ? {
          schedule_review_reason:
            row.schedule_review_reason as NotificationCampaign['schedule_review_reason'],
        }
      : {}),
    ...(row.createdAt ? { created_at: row.createdAt.toISOString() } : {}),
    ...(row.updatedAt ? { updated_at: row.updatedAt.toISOString() } : {}),
  };
}

/**
 * Campaign composition, the dry-run preview, and the send/cancel transitions.
 *
 * The fan-out itself is NOT here — it belongs to
 * `CampaignOutboxConsumerService`, which drains the batches this service seeds.
 * The split is deliberate: an admin request may only ever start a send, never
 * perform one, so no HTTP timeout, retry, or double-click can be the thing that
 * decides how many members got notified.
 */
@Injectable()
export class NotificationCampaignService {
  private readonly logger = new Logger(NotificationCampaignService.name);

  private indexSetup?: Promise<void>;

  constructor(
    @InjectModel(NotificationCampaignDoc.name)
    private readonly campaignModel: Model<NotificationCampaignDocument>,
    @InjectModel(CampaignOutbox.name)
    private readonly outboxModel: Model<CampaignOutboxDocument>,
    @InjectModel(CampaignRecipient.name)
    private readonly recipientModel: Model<CampaignRecipient>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    private readonly countries: CountriesService,
  ) {}

  /**
   * Build the indexes these three collections declare, once per process.
   *
   * Every schema here is `autoIndex: false` (the repo default for new
   * collections), so a deploy builds nothing. That is fine for the read indexes
   * and NOT fine for `uniq_campaign_recipient` and
   * `uniq_campaign_outbox_idempotency_key`: without them, a replayed batch can
   * double-notify a member. So a send refuses to start until this resolves —
   * fail-closed rather than fan out without the guard that makes it safe.
   */
  async ensureIndexes(): Promise<void> {
    this.indexSetup ??= Promise.all([
      this.campaignModel.createIndexes(),
      this.outboxModel.createIndexes(),
      this.recipientModel.createIndexes(),
    ]).then(
      () => undefined,
      (error: unknown) => {
        // Cleared so a later call retries rather than caching the failure for
        // the lifetime of the process.
        this.indexSetup = undefined;
        throw error;
      },
    );
    return this.indexSetup;
  }

  async list(market?: string): Promise<NotificationCampaignListResponse> {
    const scope = await this.resolveMarket(market);
    const rows = (await this.campaignModel
      .find({ market: scope })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean()) as unknown as CampaignRow[];
    return { campaigns: (rows ?? []).map(toContract) };
  }

  async get(id: string, market?: string): Promise<NotificationCampaign> {
    const scope = await this.resolveMarket(market);
    return toContract(await this.requireCampaign(id, scope));
  }

  async create(
    dto: SaveNotificationCampaignDto,
    access: AdminGeoAccess = HQ_ACCESS,
    market?: string,
  ): Promise<NotificationCampaign> {
    assertCanMutateGlobal(access);
    const { scope, audience } = await this.resolveScopedAudience(
      market,
      dto.audience,
    );
    const scheduledRecipientCount = this.scheduledApproval(dto);

    const created = await this.campaignModel.create({
      name: dto.name.trim(),
      market: scope,
      status: dto.scheduled_at ? 'scheduled' : 'draft',
      copy: this.toStoredCopy(dto),
      audience,
      channels: normalizeCampaignChannels(dto.channels),
      ...(dto.path?.trim() ? { path: dto.path.trim() } : {}),
      scheduled_at: dto.scheduled_at ? new Date(dto.scheduled_at) : null,
      ...(scheduledRecipientCount === undefined
        ? {}
        : { scheduled_recipient_count: scheduledRecipientCount }),
    });

    return toContract(created.toObject() as unknown as CampaignRow);
  }

  /**
   * Edit a campaign that has not been sent.
   *
   * A campaign in `sending`, `sent`, or `cancelled` is immutable: rewriting the
   * copy of a campaign halfway through a fan-out would send two different
   * messages under one name, and rewriting a `sent` one falsifies the audit
   * record of what members actually received.
   */
  async update(
    id: string,
    dto: SaveNotificationCampaignDto,
    access: AdminGeoAccess = HQ_ACCESS,
    market?: string,
  ): Promise<NotificationCampaign> {
    assertCanMutateGlobal(access);
    const { scope, audience } = await this.resolveScopedAudience(
      market,
      dto.audience,
    );
    const scheduledRecipientCount = this.scheduledApproval(dto);
    const campaignId = this.toObjectId(id);

    const updated = (await this.campaignModel
      .findOneAndUpdate(
        {
          _id: campaignId,
          market: scope,
          status: { $in: [...EDITABLE_STATUSES] },
        },
        {
          $set: {
            name: dto.name.trim(),
            copy: this.toStoredCopy(dto),
            audience,
            channels: normalizeCampaignChannels(dto.channels),
            path: dto.path?.trim() ?? '',
            status: dto.scheduled_at ? 'scheduled' : 'draft',
            scheduled_at: dto.scheduled_at ? new Date(dto.scheduled_at) : null,
            ...(scheduledRecipientCount === undefined
              ? {}
              : { scheduled_recipient_count: scheduledRecipientCount }),
            schedule_attempts: 0,
          },
          $unset: {
            ...(scheduledRecipientCount === undefined
              ? { scheduled_recipient_count: 1 }
              : {}),
            schedule_actual_recipient_count: 1,
            schedule_review_reason: 1,
            schedule_lease_token: 1,
            schedule_lease_expires_at: 1,
          },
        },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as CampaignRow | null;

    if (!updated) {
      // Distinguish "no such campaign" from "already sending/sent" so the
      // composer can tell the operator which one happened.
      const existing = await this.requireCampaign(id, scope);
      throw new ConflictException(
        `A campaign that is ${existing.status ?? 'unknown'} can no longer be edited.`,
      );
    }
    return toContract(updated);
  }

  /**
   * Dry run: how many members this audience resolves to right now.
   *
   * `recipient_count` comes from the SAME filter the fan-out pages through, so
   * the number an operator confirms is the number the consumer will walk.
   *
   * `reachable_count` is advisory — of those recipients, how many have push
   * actually enabled AND at least one registered device. It is deliberately not
   * the gate: a member who opts in an hour after the send is not reachable now,
   * and an operator reviewing a blast needs the audience size, not a moving
   * delivery estimate.
   */
  async previewAudience(
    audience: NotificationCampaignAudience,
    market?: string,
    options: { listEmails?: boolean; emailsCursor?: string } = {},
  ): Promise<NotificationCampaignAudiencePreview> {
    const { scope, audience: scoped } = await this.resolveScopedAudience(
      market,
      audience,
    );
    const filter = buildCampaignAudienceFilter(scope, scoped);
    const recipientCount = await this.userModel.countDocuments(filter);
    const reachable =
      recipientCount === 0
        ? { push: 0, email: 0 }
        : await this.countReachable(filter);
    const preview: NotificationCampaignAudiencePreview = {
      recipient_count: recipientCount,
      reachable_count: reachable.push,
      email_reachable_count: reachable.email,
    };
    if (!options.listEmails) return preview;
    const listed = await this.listDeliverableEmails(
      filter,
      options.emailsCursor,
    );
    return {
      ...preview,
      emails: listed.emails,
      emails_next_cursor: listed.nextCursor,
    };
  }

  /**
   * Start a send. Seeds the FIRST batch and nothing else.
   *
   * Four fences, in order, before a single push can leave:
   *  1. the fail-closed `NOTIFICATION_CAMPAIGNS_ENABLED` flag;
   *  2. the unique indexes that make a replay safe;
   *  3. the operator's confirmed recipient count still matching reality;
   *  4. an atomic `draft|scheduled -> sending` transition, which is also what
   *     makes a double-click a 409 rather than a second fan-out.
   */
  async send(
    id: string,
    dto: SendNotificationCampaignDto,
    access: AdminGeoAccess = HQ_ACCESS,
    market?: string,
    adminId?: string,
  ): Promise<NotificationCampaign> {
    assertCanMutateGlobal(access);

    if (!areNotificationCampaignsEnabled()) {
      throw new ServiceUnavailableException(
        'Campaign sending is disabled on this environment.',
      );
    }

    const scope = await this.resolveMarket(market);
    const campaignId = this.toObjectId(id);
    const existing = await this.requireCampaign(id, scope);

    if (!EDITABLE_STATUSES.includes(existing.status as never)) {
      throw new ConflictException(
        `This campaign is already ${existing.status ?? 'unknown'}.`,
      );
    }

    const payload = campaignPushPayload({
      campaignId: String(existing._id),
      copy: existing.copy,
      path: existing.path,
    });
    if (!payload) {
      throw new BadRequestException(
        'This campaign has no usable English title and body, so it cannot be sent.',
      );
    }

    try {
      await this.ensureIndexes();
    } catch (error) {
      // Without the unique recipient claim a replayed batch can notify a member
      // twice, so refusing the send is the only safe answer.
      this.logger.error(
        `Refusing campaign send: index setup failed (${
          error instanceof Error ? error.name : 'unknown error'
        }).`,
      );
      throw new ServiceUnavailableException(
        'Campaign indexes are not ready; the send was not started.',
      );
    }

    const filter = buildCampaignAudienceFilter(scope, existing.audience);
    const recipientCount = await this.userModel.countDocuments(filter);
    if (recipientCount !== Number(dto.expected_recipient_count)) {
      throw new ConflictException(
        `The audience now resolves to ${recipientCount} member(s), not the ${dto.expected_recipient_count} you confirmed. Review the audience and try again.`,
      );
    }

    const sendToken = randomUUID();
    const claimed = (await this.campaignModel
      .findOneAndUpdate(
        {
          _id: campaignId,
          market: scope,
          status: { $in: [...EDITABLE_STATUSES] },
        },
        {
          $set: {
            status: recipientCount === 0 ? 'sent' : 'sending',
            send_token: sendToken,
            send_started_at: new Date(),
            recipient_count: recipientCount,
            dispatched_count: 0,
            sent_at: recipientCount === 0 ? new Date() : null,
            cancelled_at: null,
            ...(adminId ? { sent_by: adminId } : {}),
          },
        },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as CampaignRow | null;

    if (!claimed) {
      // Another request won the transition — a double-click, or two operators.
      throw new ConflictException('This campaign is already sending.');
    }

    if (recipientCount > 0) {
      await this.enqueueBatch({ campaignId, sendToken, batchNumber: 1 });
    }

    this.logger.log(
      `Campaign ${String(campaignId)} send started: ${recipientCount} recipient(s), batch size ${NOTIFICATION_CAMPAIGN_BATCH_SIZE}.`,
    );
    return toContract(claimed);
  }

  async processDueSchedules(
    now = new Date(),
    limit = SCHEDULES_PER_TICK,
  ): Promise<number> {
    if (!isLegacyCronEnabled()) return 0;
    if (!areNotificationCampaignsEnabled()) return 0;
    try {
      await this.ensureIndexes();
    } catch (error) {
      this.logger.error(
        `Scheduled campaign poll skipped: index setup failed (${
          error instanceof Error ? error.name : 'unknown error'
        }).`,
      );
      return 0;
    }

    let processed = 0;
    const boundedLimit = Math.min(
      SCHEDULES_PER_TICK,
      Math.max(0, Math.floor(limit)),
    );
    while (processed < boundedLimit) {
      if (!(await this.processOneDueSchedule(now))) break;
      processed += 1;
    }
    return processed;
  }

  private async processOneDueSchedule(now: Date): Promise<boolean> {
    const leaseToken = randomUUID();
    const campaign = (await this.campaignModel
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
            schedule_lease_expires_at: new Date(
              now.getTime() + SCHEDULE_LEASE_MS,
            ),
          },
          $inc: { schedule_attempts: 1 },
        },
        { returnDocument: 'after', sort: { scheduled_at: 1 } },
      )
      .lean()) as unknown as CampaignRow | null;
    if (!campaign) return false;

    if (Number(campaign.schedule_attempts ?? 0) > SCHEDULE_MAX_ATTEMPTS) {
      await this.markScheduleReview(campaign, leaseToken, 'scheduler_error');
      return true;
    }

    const approved = campaign.scheduled_recipient_count;
    if (!Number.isInteger(approved) || Number(approved) < 0) {
      await this.markScheduleReview(campaign, leaseToken, 'missing_approval');
      return true;
    }

    const filter = buildCampaignAudienceFilter(
      String(campaign.market ?? 'TH'),
      campaign.audience,
    );
    const freshCount = await this.userModel.countDocuments(filter);
    if (freshCount !== approved) {
      await this.markScheduleReview(
        campaign,
        leaseToken,
        'audience_drift',
        freshCount,
      );
      return true;
    }

    const payload = campaignPushPayload({
      campaignId: String(campaign._id),
      copy: campaign.copy,
      path: campaign.path,
    });
    if (!payload) {
      await this.markScheduleReview(
        campaign,
        leaseToken,
        'scheduler_error',
        freshCount,
      );
      return true;
    }

    const sendToken = randomUUID();
    const claimed = (await this.campaignModel
      .findOneAndUpdate(
        {
          _id: campaign._id,
          status: 'scheduled',
          schedule_lease_token: leaseToken,
        },
        {
          $set: {
            status: freshCount === 0 ? 'sent' : 'sending',
            send_token: sendToken,
            send_started_at: now,
            recipient_count: freshCount,
            dispatched_count: 0,
            sent_at: freshCount === 0 ? now : null,
          },
          $unset: {
            schedule_lease_token: 1,
            schedule_lease_expires_at: 1,
          },
        },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as CampaignRow | null;
    if (!claimed) return true;

    if (freshCount > 0) {
      try {
        await this.enqueueBatch({
          campaignId: campaign._id,
          sendToken,
          batchNumber: 1,
        });
      } catch (error) {
        await this.campaignModel.updateOne(
          { _id: campaign._id, status: 'sending', send_token: sendToken },
          {
            $set: {
              status: 'review_required',
              schedule_review_reason: 'scheduler_error',
              schedule_actual_recipient_count: freshCount,
            },
          },
        );
        this.logger.error(
          `Scheduled campaign batch enqueue failed (${
            error instanceof Error ? error.name : 'unknown error'
          }).`,
        );
      }
    }
    return true;
  }

  private async markScheduleReview(
    campaign: CampaignRow,
    leaseToken: string,
    reason: NonNullable<NotificationCampaign['schedule_review_reason']>,
    actualCount?: number,
  ): Promise<void> {
    await this.campaignModel.updateOne(
      {
        _id: campaign._id,
        status: 'scheduled',
        schedule_lease_token: leaseToken,
      },
      {
        $set: {
          status: 'review_required',
          schedule_review_reason: reason,
          ...(actualCount === undefined
            ? {}
            : { schedule_actual_recipient_count: actualCount }),
        },
        $unset: {
          schedule_lease_token: 1,
          schedule_lease_expires_at: 1,
        },
      },
    );
  }

  /**
   * Cancel, including mid-flight.
   *
   * Two halves, both needed. Flipping the status is what stops the fan-out — the
   * consumer re-reads it before every batch and before every chunk within a
   * batch. Settling the pending outbox rows is housekeeping on top: it stops the
   * drain from leasing work it would immediately discard.
   */
  async cancel(
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
    market?: string,
  ): Promise<NotificationCampaign> {
    assertCanMutateGlobal(access);
    const scope = await this.resolveMarket(market);
    const campaignId = this.toObjectId(id);

    const cancelled = (await this.campaignModel
      .findOneAndUpdate(
        {
          _id: campaignId,
          market: scope,
          status: { $in: [...CANCELLABLE_STATUSES] },
        },
        { $set: { status: 'cancelled', cancelled_at: new Date() } },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as CampaignRow | null;

    if (!cancelled) {
      const existing = await this.requireCampaign(id, scope);
      throw new ConflictException(
        `A campaign that is ${existing.status ?? 'unknown'} cannot be cancelled.`,
      );
    }

    await this.outboxModel.updateMany(
      { campaign_id: campaignId, status: { $in: ['retryable', 'leased'] } },
      {
        $set: {
          status: 'completed',
          completed_at: new Date(),
          error_class: 'campaign_cancelled',
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );

    return toContract(cancelled);
  }

  /**
   * Insert one batch job, treating a duplicate as already-queued.
   *
   * Shared by the send path (first batch) and the consumer (chained batches) so
   * one place knows how a batch key is built. Returns false when the unique
   * index refused the insert — which is the index doing its job, not an error.
   */
  async enqueueBatch(args: {
    campaignId: Types.ObjectId;
    sendToken: string;
    batchNumber: number;
    cursorAfter?: string;
  }): Promise<boolean> {
    const key = `${String(args.campaignId)}:${args.sendToken}:${
      args.cursorAfter ?? 'start'
    }`;
    try {
      await this.outboxModel.create({
        campaign_id: args.campaignId,
        send_token: args.sendToken,
        batch_number: args.batchNumber,
        ...(args.cursorAfter ? { cursor_after: args.cursorAfter } : {}),
        idempotency_key: key,
        status: 'retryable',
        attempts: 0,
        available_at: new Date(),
      });
      return true;
    } catch (error) {
      if ((error as { code?: number })?.code === DUPLICATE_KEY) return false;
      throw error;
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Internals                                                              */
  /* ---------------------------------------------------------------------- */

  /** Members matching the shared audience who opted in and have a device. */
  private async countReachable(
    filter: Record<string, unknown>,
  ): Promise<{ push: number; email: number }> {
    const preferenceLookup = (
      enabledField: 'push_enabled' | 'email_enabled',
    ) => ({
      $lookup: {
        from: 'notificationpreferences',
        let: { userId: '$_id' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ['$user_id', '$$userId'] },
                  { $eq: [`$${enabledField}`, true] },
                ],
              },
            },
          },
          { $limit: 1 },
        ],
        as: 'pref',
      },
    });

    const [facet] = await this.userModel.aggregate<{
      push?: Array<{ count?: number }>;
      email?: Array<{ count?: number }>;
    }>([
      { $match: filter },
      {
        $facet: {
          push: [
            preferenceLookup('push_enabled'),
            { $match: { 'pref.0': { $exists: true } } },
            {
              $lookup: {
                from: 'pushdevices',
                let: { userId: '$_id' },
                pipeline: [
                  { $match: { $expr: { $eq: ['$user_id', '$$userId'] } } },
                  { $limit: 1 },
                ],
                as: 'pushDevice',
              },
            },
            { $match: { 'pushDevice.0': { $exists: true } } },
            { $count: 'count' },
          ],
          email: [
            { $match: emailDeliverableUserMatch() },
            preferenceLookup('email_enabled'),
            { $match: { 'pref.0': { $exists: true } } },
            { $count: 'count' },
          ],
        },
      },
    ]);
    return {
      push: Number(facet?.push?.[0]?.count ?? 0),
      email: Number(facet?.email?.[0]?.count ?? 0),
    };
  }

  private async listDeliverableEmails(
    filter: Record<string, unknown>,
    cursor?: string,
    pageSize = 50,
  ): Promise<{
    emails: NotificationCampaignEmailRow[];
    nextCursor: string | null;
  }> {
    const after =
      cursor && Types.ObjectId.isValid(cursor)
        ? { _id: { $gt: new Types.ObjectId(cursor) } }
        : {};
    const rows = (await this.userModel.aggregate<
      NotificationCampaignEmailRow & { _id: Types.ObjectId }
    >([
      { $match: { ...filter, ...emailDeliverableUserMatch(), ...after } },
      {
        $lookup: {
          from: 'notificationpreferences',
          let: { userId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$user_id', '$$userId'] },
                    { $eq: ['$email_enabled', true] },
                  ],
                },
              },
            },
            { $limit: 1 },
          ],
          as: 'emailPreference',
        },
      },
      { $match: { 'emailPreference.0': { $exists: true } } },
      { $sort: { _id: 1 } },
      { $limit: pageSize + 1 },
      {
        $project: {
          email: 1,
          market: 1,
          country: 1,
          membership_tier: 1,
        },
      },
    ])) as Array<NotificationCampaignEmailRow & { _id: Types.ObjectId }>;

    const hasMore = rows.length > pageSize;
    const page = hasMore ? rows.slice(0, pageSize) : rows;
    return {
      emails: page.map((row) => ({
        id: String(row._id),
        email: String(row.email ?? ''),
        ...(row.market ? { market: row.market } : {}),
        ...(row.country ? { country: row.country } : {}),
        ...(row.membership_tier
          ? { membership_tier: row.membership_tier }
          : {}),
      })),
      nextCursor: hasMore ? String(page[page.length - 1]?._id ?? '') : null,
    };
  }

  private toStoredCopy(
    dto: SaveNotificationCampaignDto,
  ): NotificationCampaignCopyByLocale {
    const entry = (value?: { title: string; body: string }) =>
      value
        ? { title: value.title.trim(), body: value.body.trim() }
        : undefined;
    const th = entry(dto.copy.th);
    const vi = entry(dto.copy.vi);
    return {
      en: entry(dto.copy.en)!,
      ...(th ? { th } : {}),
      ...(vi ? { vi } : {}),
    };
  }

  private scheduledApproval(
    dto: SaveNotificationCampaignDto,
  ): number | undefined {
    if (!dto.scheduled_at) return undefined;
    const count = dto.expected_recipient_count;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
      throw new BadRequestException(
        'A scheduled campaign requires the recipient count from a fresh audience preview.',
      );
    }
    return count;
  }

  private async resolveMarket(market?: string): Promise<string> {
    const registered = await this.countries.listIso2Codes();
    const parsed = requireAdminCmsMarket(market, registered);
    return parsed.kind === 'market' ? parsed.code : 'TH';
  }

  /**
   * Resolve the CMS scope and normalise the audience against it.
   *
   * `markets` cannot widen a send: the campaign belongs to exactly one CMS
   * market and the audience filter pins `User.market` to it, so an audience
   * naming a different market is rejected rather than silently ignored — a
   * silently-ignored targeting field is how an operator ends up believing they
   * scoped a blast they did not.
   */
  private async resolveScopedAudience(
    market: string | undefined,
    audience: NotificationCampaignAudience | undefined,
  ): Promise<{ scope: string; audience: NotificationCampaignAudience }> {
    const registered = await this.countries.listIso2Codes();
    const parsed = requireAdminCmsMarket(market, registered);
    const scope = parsed.kind === 'market' ? parsed.code : 'TH';

    const markets = normalizeAudienceValues(audience?.markets);
    const foreign = markets.filter((code) => code !== scope);
    if (foreign.length > 0) {
      throw new BadRequestException(
        `audience.markets may only contain the scoped market ${scope}; remove ${foreign.join(', ')} or switch market.`,
      );
    }

    const countries = normalizeAudienceValues(audience?.countries);
    const unregistered = countries.filter((code) => !registered.includes(code));
    if (unregistered.length > 0) {
      throw new BadRequestException(
        `audience.countries contains unregistered country code(s): ${unregistered.join(', ')}`,
      );
    }

    const tiers = normalizeAudienceValues(audience?.membership_tiers, {
      uppercase: false,
    });

    return {
      scope,
      audience: {
        markets: [scope],
        ...(countries.length > 0 ? { countries } : {}),
        ...(tiers.length > 0 ? { membership_tiers: tiers } : {}),
      },
    };
  }

  private toObjectId(id: string): Types.ObjectId {
    const trimmed = String(id ?? '').trim();
    if (!EXACT_OBJECT_ID_HEX.test(trimmed)) {
      throw new BadRequestException('Invalid campaign id');
    }
    return new Types.ObjectId(trimmed);
  }

  private async requireCampaign(
    id: string,
    market: string,
  ): Promise<CampaignRow> {
    const row = (await this.campaignModel
      .findOne({ _id: this.toObjectId(id), market })
      .lean()) as unknown as CampaignRow | null;
    if (!row) throw new NotFoundException('Campaign not found');
    return row;
  }
}
