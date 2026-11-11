import { randomUUID } from 'node:crypto';

import {
  ADMIN_V2_CAMPAIGN_SEND_BACK_NOT_WAITING_MESSAGE,
  ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_MAX_LENGTH,
  ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_REQUIRED_MESSAGE,
  CAMPAIGN_RETRACT_REASON_MAX,
  NOTIFICATION_CAMPAIGN_BATCH_SIZE,
  NOTIFICATION_CAMPAIGN_STATUSES,
  type AdminV2CampaignSendBackRecord,
  type AdminV2CampaignSendBackResponse,
  type CampaignCategory,
  type NotificationCampaign,
  type NotificationCampaignAudience,
  type NotificationCampaignAudienceAudit,
  type NotificationCampaignAudiencePreview,
  type NotificationCampaignChannel,
  type NotificationCampaignCopyByLocale,
  type NotificationCampaignEmailRow,
  type NotificationCampaignErrorCode,
  type NotificationCampaignListResponse,
  type NotificationCampaignScheduleReviewReason,
  type NotificationCampaignStatus,
} from '@gogocash/contracts';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import {
  assertCanMutateGlobal,
  HQ_ACCESS,
  isEmptyCountryAssignment,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { CountriesService } from 'src/countries/countries.service';
import { User } from 'src/user/schemas/user.schema';

import {
  arePromoUpdatesEnabled,
  isCampaignInboxEnabled,
  promoUpdatesConsentMode,
} from './campaign-inbox-enabled';
import {
  campaignApprovalHash,
  campaignRequiredApprovalBeforeD5,
  campaignUpdateFieldsError,
  hasValidApproval,
} from './campaign-inbox-rules';
import { CampaignUpdatesService } from './campaign-updates.service';
import type {
  SaveNotificationCampaignDto,
  SendNotificationCampaignDto,
} from './dto/notification-campaign.dto';
import {
  auditNotificationCampaignAudience,
  type NotificationCampaignAudienceAuditDatabase,
} from './notification-campaign-audience-audit';
import {
  buildCampaignAudienceFilter,
  campaignPushPayload,
  emailDeliverableUserMatch,
  normalizeAudienceValues,
  normalizeCampaignChannels,
  scopedAdminCampaignMarket,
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

/**
 * Filter fragment for a send transition that needs a second-admin approval:
 * the SAME approver and content hash must still be on the document when the
 * transition lands. `update()` unsets both, so an edit racing the send makes
 * the transition miss (409 `CAMPAIGN_CHANGED`) even when it lands in the same
 * millisecond as the read, which an `updatedAt` pin alone cannot see.
 */
function approvalPin(row: {
  approved_by?: string;
  approved_content_hash?: string;
}): Record<string, string> {
  return {
    approved_by: String(row.approved_by ?? ''),
    approved_content_hash: String(row.approved_content_hash ?? ''),
  };
}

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
  category?: string;
  expires_at?: Date | null;
  approved_by?: string;
  approved_at?: Date | null;
  approved_content_hash?: string;
  retracted_at?: Date | null;
  retracted_by?: string;
  retract_reason?: string;
  send_back?: { note?: string; by?: string; at?: Date | null } | null;
  approval_required?: boolean;
  created_by?: string;
  updated_by?: string;
  sent_by?: string;
  audience_audit?: Omit<NotificationCampaignAudienceAudit, 'audited_at'> & {
    audited_at?: Date | string;
  };
  createdAt?: Date;
  updatedAt?: Date;
};

/** A send-time gate that failed, as both an HTTP error and a review reason. */
type CampaignGateFailure = {
  status: 400 | 409 | 503;
  code: NotificationCampaignErrorCode;
  message: string;
  review: NotificationCampaignScheduleReviewReason;
};

function campaignHttpError(
  status: 400 | 403 | 409 | 503,
  code: NotificationCampaignErrorCode,
  message: string,
): HttpException {
  const body = { statusCode: status, code, message };
  if (status === 400) return new BadRequestException(body);
  if (status === 403) return new ForbiddenException(body);
  if (status === 409) return new ConflictException(body);
  return new ServiceUnavailableException(body);
}

function iso(value: Date | null | undefined): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

/** The stored send-back note as the writer reads it; null when incomplete. */
function sendBackRecord(
  row: CampaignRow['send_back'],
): AdminV2CampaignSendBackRecord | null {
  const at = iso(row?.at);
  if (!row || typeof row.note !== 'string' || typeof row.by !== 'string') {
    return null;
  }
  return at ? { note: row.note, by: row.by, at } : null;
}

/**
 * Whether the campaign needs, or needed, a second admin's approval. Since D5
 * (#4232) every campaign that can still send does, and every create, save,
 * send start and cancel before sending stamps `approval_required` on the row.
 * A campaign that started
 * sending or was cancelled without the stamp left draft before D5, so it
 * answers the rule in force then: it must not read as an unapproved campaign
 * when no approval was asked for.
 */
function answersApprovalRequired(
  row: CampaignRow,
  status: NotificationCampaignStatus,
): boolean {
  if (EDITABLE_STATUSES.includes(status)) return true;
  if (row.approval_required === true) return true;
  return campaignRequiredApprovalBeforeD5({
    channels: normalizeCampaignChannels(row.channels),
    category: row.category,
    copy: row.copy,
  });
}

/** 409 for a campaign that changed after the reviewer or sender loaded it. */
const CAMPAIGN_CHANGED_WHILE_REVIEWING =
  'This campaign changed while you were reviewing it. Reload it and try again.';

/**
 * 503 `CAMPAIGN_SENDING_DISABLED`: a send while the brake is on (#5265). It
 * speaks for this request only: a campaign that started sending earlier has
 * already answered 409 "already sending" before this check.
 */
const SENDING_OFF_MESSAGE =
  'Campaign sending is switched off on this environment, so this send did not start.';

/** 503 `CAMPAIGN_INDEXES_NOT_READY`: a send with no replay-safe indexes (#5265). */
const INDEXES_NOT_READY_MESSAGE =
  'Campaign indexes are not ready, so this send did not start.';

function toContract(row: CampaignRow): NotificationCampaign {
  const persistedStatus = String(row.status ?? '');
  const status: NotificationCampaignStatus = (
    NOTIFICATION_CAMPAIGN_STATUSES as readonly string[]
  ).includes(persistedStatus)
    ? (persistedStatus as NotificationCampaignStatus)
    : 'draft';
  const sendBack = sendBackRecord(row.send_back);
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
    ...(row.category === 'service' || row.category === 'promotional'
      ? { category: row.category as CampaignCategory }
      : {}),
    ...(row.expires_at !== undefined
      ? { expires_at: iso(row.expires_at) }
      : {}),
    approval_required: answersApprovalRequired(row, status),
    ...(row.approved_by ? { approved_by: row.approved_by } : {}),
    ...(row.approved_at ? { approved_at: iso(row.approved_at) } : {}),
    ...(row.retracted_at ? { retracted_at: iso(row.retracted_at) } : {}),
    ...(row.retracted_by ? { retracted_by: row.retracted_by } : {}),
    ...(row.retract_reason ? { retract_reason: row.retract_reason } : {}),
    ...(sendBack ? { send_back: sendBack } : {}),
    ...(row.created_by ? { created_by: row.created_by } : {}),
    ...(row.updated_by ? { updated_by: row.updated_by } : {}),
    ...(row.sent_by ? { sent_by: row.sent_by } : {}),
    ...(row.audience_audit
      ? {
          audience_audit: {
            ...row.audience_audit,
            audited_at:
              row.audience_audit.audited_at instanceof Date
                ? row.audience_audit.audited_at.toISOString()
                : String(row.audience_audit.audited_at ?? ''),
          },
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
    // Needed only to build the inbox indexes before an inbox send starts. A
    // send that includes `inbox` refuses (503) when it is absent.
    @Optional() private readonly updates?: CampaignUpdatesService,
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

  /**
   * Campaigns in one market, inside the admin's markets (`resolveMarket`). An
   * assignment that resolved to no markets lists nothing rather than TH.
   */
  async list(
    market?: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<NotificationCampaignListResponse> {
    let rows: CampaignRow[] = [];
    if (!isEmptyCountryAssignment(access.countrySet)) {
      const scope = await this.resolveMarket(market, access);
      rows = (await this.campaignModel
        .find({ market: scope })
        .sort({ createdAt: -1 })
        .limit(200)
        .lean()) as unknown as CampaignRow[];
    }
    return {
      campaigns: (rows ?? []).map(toContract),
      sending_enabled: areNotificationCampaignsEnabled(),
      inbox_enabled: isCampaignInboxEnabled(),
      promo_updates_enabled: arePromoUpdatesEnabled(),
    };
  }

  async get(
    id: string,
    market?: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<NotificationCampaign> {
    const scope = await this.resolveMarket(market, access);
    return toContract(await this.requireCampaign(id, scope));
  }

  async create(
    dto: SaveNotificationCampaignDto,
    access: AdminGeoAccess = HQ_ACCESS,
    market?: string,
    actorId?: string,
  ): Promise<NotificationCampaign> {
    assertCanMutateGlobal(access);
    const { scope, audience } = await this.resolveScopedAudience(
      market,
      dto.audience,
      access,
    );
    const scheduledRecipientCount = this.scheduledApproval(dto);
    const copy = this.toStoredCopy(dto);
    const channels = normalizeCampaignChannels(dto.channels);
    this.assertUpdateFields(dto, channels, copy);

    const created = await this.campaignModel.create({
      name: dto.name.trim(),
      market: scope,
      status: dto.scheduled_at ? 'scheduled' : 'draft',
      copy,
      audience,
      channels,
      ...(dto.path?.trim() ? { path: dto.path.trim() } : {}),
      ...(dto.category ? { category: dto.category } : {}),
      ...(dto.expires_at ? { expires_at: new Date(dto.expires_at) } : {}),
      ...(actorId ? { created_by: actorId, updated_by: actorId } : {}),
      // D5 (#4232): the rule this campaign is written under.
      approval_required: true,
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
    actorId?: string,
  ): Promise<NotificationCampaign> {
    assertCanMutateGlobal(access);
    const { scope, audience } = await this.resolveScopedAudience(
      market,
      dto.audience,
      access,
    );
    const scheduledRecipientCount = this.scheduledApproval(dto);
    const campaignId = this.toObjectId(id);
    const copy = this.toStoredCopy(dto);
    const channels = normalizeCampaignChannels(dto.channels);
    this.assertUpdateFields(dto, channels, copy);

    const updated = (await this.campaignModel
      .findOneAndUpdate(
        {
          _id: campaignId,
          market: scope,
          status: mongoose.trusted({ $in: [...EDITABLE_STATUSES] }),
        },
        {
          $set: {
            name: dto.name.trim(),
            copy,
            audience,
            channels,
            path: dto.path?.trim() ?? '',
            status: dto.scheduled_at ? 'scheduled' : 'draft',
            scheduled_at: dto.scheduled_at ? new Date(dto.scheduled_at) : null,
            ...(scheduledRecipientCount === undefined
              ? {}
              : { scheduled_recipient_count: scheduledRecipientCount }),
            ...(dto.category ? { category: dto.category } : {}),
            ...(dto.expires_at ? { expires_at: new Date(dto.expires_at) } : {}),
            ...(actorId ? { updated_by: actorId } : {}),
            // D5 (#4232): a campaign saved before D5 now falls under it.
            approval_required: true,
            schedule_attempts: 0,
          },
          $unset: {
            ...(scheduledRecipientCount === undefined
              ? { scheduled_recipient_count: 1 }
              : {}),
            ...(dto.category ? {} : { category: 1 }),
            ...(dto.expires_at ? {} : { expires_at: 1 }),
            // Any edit voids a second-admin approval: it signed off on the
            // copy as it was, not as it is now. Clearing the approver and the
            // content hash is also what makes a send racing this edit miss
            // its conditional transition (see `approvalPin`).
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
   *
   * The preview is open to viewer rank and can page through deliverable member
   * emails, so the market is checked against the admin's markets before any
   * member is read.
   */
  async previewAudience(
    audience: NotificationCampaignAudience,
    market?: string,
    options: {
      listEmails?: boolean;
      emailsCursor?: string;
      category?: string;
    } = {},
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<NotificationCampaignAudiencePreview> {
    const { scope, audience: scoped } = await this.resolveScopedAudience(
      market,
      audience,
      access,
    );
    const filter = buildCampaignAudienceFilter(scope, scoped);
    const recipientCount = await this.userModel.countDocuments(filter);
    const promotional = options.category === 'promotional';
    const reachable =
      recipientCount === 0
        ? { push: 0, email: 0, inbox: 0 }
        : await this.countReachable(filter, recipientCount, promotional);
    const preview: NotificationCampaignAudiencePreview = {
      recipient_count: recipientCount,
      reachable_count: reachable.push,
      email_reachable_count: reachable.email,
      // Service updates reach the whole audience with no opt-in.
      inbox_reachable_count: reachable.inbox,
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
   * Five fences, in order, before a single push can leave:
   *  1. the fail-closed `NOTIFICATION_CAMPAIGNS_ENABLED` flag, checked once
   *     the campaign is read and its status allows a send, so a campaign that
   *     is already sending answers 409 "already sending", never "switched
   *     off" (#5265 review, L1);
   *  2. the send gates (`sendGate`): the inbox flag, the update fields, the
   *     promotional lock and, for every campaign since D5 (#4232), the
   *     second-admin approval;
   *  3. the unique indexes that make a replay safe (plus the inbox ones);
   *  4. the operator's confirmed recipient count still matching reality;
   *  5. an atomic `draft|scheduled -> sending` transition, which is also what
   *     makes a double-click a 409 rather than a second fan-out. It is pinned
   *     to the version, approver and content hash the gates in (2) checked,
   *     so an edit landing in between cannot ride an approval.
   *
   * `dto.expected_updated_at` is the `updated_at` of the version on the
   * sender's screen (#5265), as on approve. This request loads the campaign
   * itself, so without it a stale screen would send a version saved, and
   * approved by a second admin, after that screen loaded. When it is sent and
   * the stored version differs (or the row records none), the send is refused
   * with 409 `CAMPAIGN_CHANGED` after the status check and before the gates in
   * (2), the count or any write. Without it the send keeps today's behaviour.
   *
   * Both kill-switch refusals, (1) and the index set-up in (3), are 503s
   * with a contract code (`CAMPAIGN_SENDING_DISABLED`,
   * `CAMPAIGN_INDEXES_NOT_READY`), thrown before the count and before the
   * campaign is written, so the admin can say that this send did not start
   * (#5265). Every coded refusal here writes nothing, the transition miss in
   * (5) included; an uncoded failure after the transition (the first batch's
   * queue write) is no clear answer, and the send may have started.
   *
   * `adminId` is the verified admin (`requireAdminActor`), stored as `sent_by`.
   */
  async send(
    id: string,
    dto: SendNotificationCampaignDto,
    access: AdminGeoAccess = HQ_ACCESS,
    market?: string,
    adminId?: string,
  ): Promise<NotificationCampaign> {
    assertCanMutateGlobal(access);
    const shownVersion =
      dto.expected_updated_at === undefined
        ? undefined
        : new Date(dto.expected_updated_at);
    if (shownVersion && Number.isNaN(shownVersion.getTime())) {
      throw new BadRequestException(
        'expected_updated_at must be an ISO-8601 timestamp.',
      );
    }

    const scope = await this.resolveMarket(market, access);
    const campaignId = this.toObjectId(id);
    const existing = await this.requireCampaign(id, scope);

    if (!EDITABLE_STATUSES.includes(existing.status as never)) {
      throw new ConflictException(
        `This campaign is already ${existing.status ?? 'unknown'}.`,
      );
    }
    // After the status, so the switch refusal speaks for this send only.
    if (!areNotificationCampaignsEnabled()) {
      throw campaignHttpError(
        503,
        'CAMPAIGN_SENDING_DISABLED',
        SENDING_OFF_MESSAGE,
      );
    }
    // A campaign changed since the sender's screen loaded is not judged,
    // counted or sent on their behalf (#5265).
    if (
      shownVersion &&
      !(
        existing.updatedAt instanceof Date &&
        existing.updatedAt.getTime() === shownVersion.getTime()
      )
    ) {
      throw campaignHttpError(
        409,
        'CAMPAIGN_CHANGED',
        CAMPAIGN_CHANGED_WHILE_REVIEWING,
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

    const gate = this.sendGate(existing, new Date());
    if (gate) throw campaignHttpError(gate.status, gate.code, gate.message);
    const wantsInbox = normalizeCampaignChannels(existing.channels).includes(
      'inbox',
    );

    try {
      await this.ensureIndexes();
      if (wantsInbox) {
        if (!this.updates) throw new Error('CampaignUpdatesService missing');
        await this.updates.ensureIndexes();
      }
    } catch (error) {
      // Without the unique recipient claim a replayed batch can notify a member
      // twice, so refusing the send is the only safe answer.
      this.logger.error(
        `Refusing campaign send: index setup failed (${
          error instanceof Error ? error.name : 'unknown error'
        }).`,
      );
      throw campaignHttpError(
        503,
        'CAMPAIGN_INDEXES_NOT_READY',
        INDEXES_NOT_READY_MESSAGE,
      );
    }

    const filter = buildCampaignAudienceFilter(scope, existing.audience);
    const recipientCount = await this.userModel.countDocuments(filter);
    if (recipientCount !== Number(dto.expected_recipient_count)) {
      throw new ConflictException(
        `The audience now resolves to ${recipientCount} member(s), not the ${dto.expected_recipient_count} you confirmed. Review the audience and try again.`,
      );
    }

    const audit = await this.captureAudienceAudit(campaignId);

    const sendToken = randomUUID();
    const claimed = (await this.campaignModel
      .findOneAndUpdate(
        {
          _id: campaignId,
          market: scope,
          status: mongoose.trusted({ $in: [...EDITABLE_STATUSES] }),
          ...(existing.updatedAt instanceof Date
            ? { updatedAt: existing.updatedAt }
            : {}),
          ...approvalPin(existing),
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
            // The rule it was sent under (D5, #4232).
            approval_required: true,
            ...(adminId ? { sent_by: adminId } : {}),
            ...(audit ? { audience_audit: audit } : {}),
          },
        },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as CampaignRow | null;

    if (!claimed) {
      // An edit since the gates ran, or another request won the transition
      // (a double-click, or two operators).
      throw campaignHttpError(
        409,
        'CAMPAIGN_CHANGED',
        'This campaign changed or is already sending. Reload it and try again.',
      );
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
          scheduled_at: mongoose.trusted({ $lte: now }),
          $or: [
            { schedule_lease_expires_at: mongoose.trusted({ $lte: now }) },
            { schedule_lease_expires_at: mongoose.trusted({ $exists: false }) },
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

    // A schedule may not slip past a check an explicit send would refuse.
    const gate = this.sendGate(campaign, now);
    if (gate) {
      await this.markScheduleReview(
        campaign,
        leaseToken,
        gate.review,
        freshCount,
      );
      return true;
    }
    if (normalizeCampaignChannels(campaign.channels).includes('inbox')) {
      try {
        if (!this.updates) throw new Error('CampaignUpdatesService missing');
        await this.updates.ensureIndexes();
      } catch (error) {
        this.logger.error(
          `Scheduled campaign ${String(campaign._id)} parked: inbox index setup failed (${
            error instanceof Error ? error.name : 'unknown error'
          }).`,
        );
        await this.markScheduleReview(
          campaign,
          leaseToken,
          'scheduler_error',
          freshCount,
        );
        return true;
      }
    }

    const audit = await this.captureAudienceAudit(campaign._id);
    const sendToken = randomUUID();
    const claimed = (await this.campaignModel
      .findOneAndUpdate(
        {
          _id: campaign._id,
          status: 'scheduled',
          schedule_lease_token: leaseToken,
          ...approvalPin(campaign),
        },
        {
          $set: {
            status: freshCount === 0 ? 'sent' : 'sending',
            send_token: sendToken,
            send_started_at: now,
            recipient_count: freshCount,
            dispatched_count: 0,
            sent_at: freshCount === 0 ? now : null,
            // The rule it was sent under (D5, #4232).
            approval_required: true,
            ...(audit ? { audience_audit: audit } : {}),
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
    const scope = await this.resolveMarket(market, access);
    const campaignId = this.toObjectId(id);
    const cancelledAt = new Date();

    // D5 (#4232): a campaign cancelled before it started sending is cancelled
    // under D5, like a save, so it is stamped. One already sending keeps the
    // rule it started under (stamped only if it started under D5), so a send
    // that began before D5 does not read as an unapproved one.
    const cancelledUnsent = (await this.campaignModel
      .findOneAndUpdate(
        {
          _id: campaignId,
          market: scope,
          status: mongoose.trusted({ $in: [...EDITABLE_STATUSES] }),
        },
        {
          $set: {
            status: 'cancelled',
            cancelled_at: cancelledAt,
            approval_required: true,
          },
        },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as CampaignRow | null;
    const cancelled =
      cancelledUnsent ??
      ((await this.campaignModel
        .findOneAndUpdate(
          {
            _id: campaignId,
            market: scope,
            status: mongoose.trusted({
              $in: CANCELLABLE_STATUSES.filter(
                (status) => !EDITABLE_STATUSES.includes(status),
              ),
            }),
          },
          { $set: { status: 'cancelled', cancelled_at: cancelledAt } },
          { returnDocument: 'after' },
        )
        .lean()) as unknown as CampaignRow | null);

    if (!cancelled) {
      const existing = await this.requireCampaign(id, scope);
      throw new ConflictException(
        `A campaign that is ${existing.status ?? 'unknown'} cannot be cancelled.`,
      );
    }

    await this.outboxModel.updateMany(
      {
        campaign_id: campaignId,
        status: mongoose.trusted({ $in: ['retryable', 'leased'] }),
      },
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
   * Second-admin approval of the campaign's CURRENT copy.
   *
   * The author and the last editor may not approve (403
   * `SELF_APPROVAL_FORBIDDEN`). The write is pinned to the version the approver
   * loaded, so an edit landing in between gets 409 `CAMPAIGN_CHANGED` instead
   * of an approval for copy nobody reviewed, and it stores
   * `approved_content_hash` of that version: if an edit still slips in, the
   * hash no longer matches the document and send refuses with
   * `APPROVAL_REQUIRED`. Any later edit clears it. A campaign saved before
   * authorship was recorded (18 Oct 2026) names no writer to exclude, so it
   * gets 409 `APPROVAL_NOT_ALLOWED` until someone saves it once.
   *
   * `expectedUpdatedAt` is the `updated_at` of the copy on the approver's
   * screen. This request loads the campaign itself, so without it a stale
   * screen would approve whatever the author saved last. When it is sent and
   * the stored version differs (or the row records none), the approval is
   * refused with 409 `CAMPAIGN_CHANGED` before anything is written.
   */
  async approve(
    id: string,
    actorId: string,
    access: AdminGeoAccess = HQ_ACCESS,
    market?: string,
    expectedUpdatedAt?: string,
  ): Promise<{ campaign: NotificationCampaign; changed: boolean }> {
    assertCanMutateGlobal(access);
    const shownVersion =
      expectedUpdatedAt === undefined ? undefined : new Date(expectedUpdatedAt);
    if (shownVersion && Number.isNaN(shownVersion.getTime())) {
      throw new BadRequestException(
        'expected_updated_at must be an ISO-8601 timestamp.',
      );
    }
    const scope = await this.resolveMarket(market, access);
    const campaignId = this.toObjectId(id);
    const existing = await this.requireCampaign(id, scope);

    if (!EDITABLE_STATUSES.includes(existing.status as never)) {
      throw campaignHttpError(
        409,
        'APPROVAL_NOT_ALLOWED',
        `A campaign that is ${existing.status ?? 'unknown'} cannot be approved.`,
      );
    }
    const approver = String(actorId ?? '').trim();
    if (approver === existing.created_by || approver === existing.updated_by) {
      throw campaignHttpError(
        403,
        'SELF_APPROVAL_FORBIDDEN',
        'You wrote or last edited this campaign, so another admin must approve it.',
      );
    }
    if (!existing.created_by && !existing.updated_by) {
      // Its writer is unknown, so the bar above cannot hold: the writer could
      // approve their own campaign. A save records the saver as the last
      // editor, who then may not approve it either.
      throw campaignHttpError(
        409,
        'APPROVAL_NOT_ALLOWED',
        'This campaign was saved before its writer was recorded. Save it once, then ask another admin to approve it.',
      );
    }
    if (existing.approved_by === approver) {
      // Any edit clears the approval, so the stored copy is still the copy this
      // admin approved: a retry is a no-op, not an approval of something new.
      return { campaign: toContract(existing), changed: false };
    }
    if (
      shownVersion &&
      !(
        existing.updatedAt instanceof Date &&
        existing.updatedAt.getTime() === shownVersion.getTime()
      )
    ) {
      throw campaignHttpError(
        409,
        'CAMPAIGN_CHANGED',
        'This campaign changed while you were reviewing it. Reload it and approve again.',
      );
    }

    const approved = (await this.campaignModel
      .findOneAndUpdate(
        {
          _id: campaignId,
          market: scope,
          status: mongoose.trusted({ $in: [...EDITABLE_STATUSES] }),
          // The version the approver was shown (equal to the one loaded, as
          // checked above), else the one this request loaded.
          ...(shownVersion
            ? { updatedAt: shownVersion }
            : existing.updatedAt instanceof Date
              ? { updatedAt: existing.updatedAt }
              : {}),
        },
        {
          $set: {
            approved_by: approver,
            approved_at: new Date(),
            // Pins the approval to exactly the content this admin loaded;
            // send re-derives the hash and refuses anything else.
            approved_content_hash: campaignApprovalHash(existing),
          },
          // An approval answers an earlier send-back note (#4232).
          $unset: { send_back: 1 },
        },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as CampaignRow | null;
    if (!approved) {
      throw campaignHttpError(
        409,
        'CAMPAIGN_CHANGED',
        'This campaign changed while you were reviewing it. Reload it and approve again.',
      );
    }
    return { campaign: toContract(approved), changed: true };
  }

  /**
   * Send a campaign back to its writer with a note (#4232 BE-18, D5).
   *
   * Same bar as `approve`: the writer and the last editor may not (403
   * `SELF_APPROVAL_FORBIDDEN`), and only a campaign that has not started
   * sending can go back. It returns to an unscheduled `draft` carrying the
   * note, who sent it back and when, with any approval cleared, so nothing
   * sends until the writer saves again and a second admin approves that
   * version. Not an edit: `updated_by` stays the writer's.
   *
   * The write is pinned to the version the reviewer was shown
   * (`expectedUpdatedAt`, else the one this request loaded), so an edit
   * landing in between gets 409 `CAMPAIGN_CHANGED`. The same reviewer sending
   * the same note again is a no-op (`changed: false`).
   */
  async sendBack(
    id: string,
    note: string,
    actor: { id: string; by: string },
    access: AdminGeoAccess = HQ_ACCESS,
    market?: string,
    expectedUpdatedAt?: string,
  ): Promise<AdminV2CampaignSendBackResponse> {
    assertCanMutateGlobal(access);
    const text = String(note ?? '').trim();
    if (!text) {
      throw new BadRequestException(
        ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_REQUIRED_MESSAGE,
      );
    }
    if ([...text].length > ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_MAX_LENGTH) {
      throw new BadRequestException(
        `note must be shorter than or equal to ${ADMIN_V2_CAMPAIGN_SEND_BACK_NOTE_MAX_LENGTH} characters`,
      );
    }
    const shownVersion =
      expectedUpdatedAt === undefined ? undefined : new Date(expectedUpdatedAt);
    if (shownVersion && Number.isNaN(shownVersion.getTime())) {
      throw new BadRequestException(
        'expected_updated_at must be an ISO-8601 timestamp.',
      );
    }
    const scope = await this.resolveMarket(market, access);
    const campaignId = this.toObjectId(id);
    const existing = await this.requireCampaign(id, scope);

    if (!EDITABLE_STATUSES.includes(existing.status as never)) {
      throw new ConflictException(
        ADMIN_V2_CAMPAIGN_SEND_BACK_NOT_WAITING_MESSAGE,
      );
    }
    const reviewer = String(actor.id ?? '').trim();
    if (reviewer === existing.created_by || reviewer === existing.updated_by) {
      throw campaignHttpError(
        403,
        'SELF_APPROVAL_FORBIDDEN',
        'You wrote or last edited this campaign, so another admin must review it.',
      );
    }
    const by = String(actor.by ?? '').trim() || reviewer;
    const kept = sendBackRecord(existing.send_back);
    if (
      existing.status === 'draft' &&
      !existing.approved_by &&
      kept?.note === text &&
      kept.by === by
    ) {
      // A retry: the writer already has this note and nothing was approved
      // since, so a second send-back would only repeat the first.
      return {
        campaign: { ...toContract(existing), status: 'draft', send_back: kept },
        changed: false,
      };
    }
    if (
      shownVersion &&
      !(
        existing.updatedAt instanceof Date &&
        existing.updatedAt.getTime() === shownVersion.getTime()
      )
    ) {
      throw campaignHttpError(
        409,
        'CAMPAIGN_CHANGED',
        CAMPAIGN_CHANGED_WHILE_REVIEWING,
      );
    }

    const at = new Date();
    const sentBack = (await this.campaignModel
      .findOneAndUpdate(
        {
          _id: campaignId,
          market: scope,
          status: mongoose.trusted({ $in: [...EDITABLE_STATUSES] }),
          ...(shownVersion
            ? { updatedAt: shownVersion }
            : existing.updatedAt instanceof Date
              ? { updatedAt: existing.updatedAt }
              : {}),
        },
        {
          $set: {
            status: 'draft',
            scheduled_at: null,
            schedule_attempts: 0,
            send_back: { note: text, by, at },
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
      .lean()) as unknown as CampaignRow | null;
    if (!sentBack) {
      throw campaignHttpError(
        409,
        'CAMPAIGN_CHANGED',
        CAMPAIGN_CHANGED_WHILE_REVIEWING,
      );
    }
    return {
      campaign: {
        ...toContract(sentBack),
        status: 'draft',
        send_back: { note: text, by, at: at.toISOString() },
      },
      changed: true,
    };
  }

  /**
   * Take a sent update down from every member's feed at once.
   *
   * Only `sent` campaigns: a campaign still `sending` is stopped and hidden by
   * cancel, which also stops the push. Idempotent — retracting twice keeps the
   * first record and reports `changed: false`.
   */
  async retract(
    id: string,
    reason: string,
    actorId: string,
    access: AdminGeoAccess = HQ_ACCESS,
    market?: string,
  ): Promise<{ campaign: NotificationCampaign; changed: boolean }> {
    assertCanMutateGlobal(access);
    const trimmed = String(reason ?? '').trim();
    if (!trimmed || trimmed.length > CAMPAIGN_RETRACT_REASON_MAX) {
      throw campaignHttpError(
        400,
        'RETRACT_REASON_REQUIRED',
        `Give a reason of 1 to ${CAMPAIGN_RETRACT_REASON_MAX} characters.`,
      );
    }
    const scope = await this.resolveMarket(market, access);
    const campaignId = this.toObjectId(id);
    const existing = await this.requireCampaign(id, scope);
    if (existing.retracted_at) {
      return { campaign: toContract(existing), changed: false };
    }
    if (existing.status !== 'sent') {
      throw campaignHttpError(
        409,
        'RETRACT_NOT_ALLOWED',
        existing.status === 'sending'
          ? 'This campaign is still sending. Cancel it instead; cancelling also hides it from members.'
          : `Only a sent campaign can be retracted; this one is ${existing.status ?? 'unknown'}.`,
      );
    }

    const retracted = (await this.campaignModel
      .findOneAndUpdate(
        { _id: campaignId, market: scope, status: 'sent', retracted_at: null },
        {
          $set: {
            retracted_at: new Date(),
            retracted_by: actorId,
            retract_reason: trimmed,
          },
        },
        { returnDocument: 'after' },
      )
      .lean()) as unknown as CampaignRow | null;
    if (!retracted) {
      // Lost a race with another retract: report the winner's record.
      const current = await this.requireCampaign(id, scope);
      if (current.retracted_at) {
        return { campaign: toContract(current), changed: false };
      }
      throw campaignHttpError(
        409,
        'RETRACT_NOT_ALLOWED',
        'This campaign could not be retracted. Reload it and try again.',
      );
    }
    return { campaign: toContract(retracted), changed: true };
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

  /**
   * Members matching the shared audience who opted in and have a device, plus
   * the inbox reach: the whole audience for service updates, or the members
   * the promotional consent mode admits.
   */
  private async countReachable(
    filter: Record<string, unknown>,
    recipientCount: number,
    promotional: boolean,
  ): Promise<{ push: number; email: number; inbox: number }> {
    const optOut = promoUpdatesConsentMode() === 'opt_out';
    const preferenceLookup = (enabledField: 'push_enabled' | 'email_enabled') =>
      mongoose.trusted({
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
      inbox_promo?: Array<{ count?: number }>;
    }>([
      { $match: filter },
      {
        $facet: {
          push: [
            preferenceLookup('push_enabled'),
            { $match: { 'pref.0': mongoose.trusted({ $exists: true }) } },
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
            { $match: { 'pushDevice.0': mongoose.trusted({ $exists: true }) } },
            { $count: 'count' },
          ],
          email: [
            { $match: emailDeliverableUserMatch() },
            preferenceLookup('email_enabled'),
            { $match: { 'pref.0': mongoose.trusted({ $exists: true }) } },
            { $count: 'count' },
          ],
          ...(promotional
            ? {
                // opt_in: members who said yes. opt_out: members who said no.
                inbox_promo: [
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
                                {
                                  $eq: ['$marketing_in_app_enabled', !optOut],
                                },
                              ],
                            },
                          },
                        },
                        { $limit: 1 },
                      ],
                      as: 'promoPref',
                    },
                  },
                  {
                    $match: {
                      'promoPref.0': mongoose.trusted({ $exists: true }),
                    },
                  },
                  { $count: 'count' },
                ],
              }
            : {}),
        },
      },
    ]);
    const promoMatched = Number(facet?.inbox_promo?.[0]?.count ?? 0);
    return {
      push: Number(facet?.push?.[0]?.count ?? 0),
      email: Number(facet?.email?.[0]?.count ?? 0),
      inbox: !promotional
        ? recipientCount
        : optOut
          ? Math.max(0, recipientCount - promoMatched)
          : promoMatched,
    };
  }

  /**
   * The send gates, shared by an explicit send and a due schedule. Null when
   * the campaign may go. The first three are the "GoGoCash updates" rules,
   * which push-only and email-only campaigns without a category pass; the
   * second-admin approval applies to every campaign since D5 (#4232).
   */
  private sendGate(row: CampaignRow, now: Date): CampaignGateFailure | null {
    const channels = normalizeCampaignChannels(row.channels);
    if (channels.includes('inbox') && !isCampaignInboxEnabled()) {
      return {
        status: 503,
        code: 'CAMPAIGN_INBOX_DISABLED',
        message: 'In-app updates are switched off on this environment.',
        review: 'inbox_disabled',
      };
    }
    const fieldError = campaignUpdateFieldsError(
      {
        channels,
        category: row.category,
        expires_at: row.expires_at,
        path: row.path,
        copy: row.copy,
      },
      now,
    );
    if (fieldError) {
      return { status: 400, ...fieldError, review: 'update_invalid' };
    }
    if (row.category === 'promotional' && !arePromoUpdatesEnabled()) {
      return {
        status: 409,
        code: 'PROMO_UPDATES_LOCKED',
        message:
          'Promotional updates are locked until the legal review is complete.',
        review: 'promo_locked',
      };
    }
    if (!hasValidApproval(row)) {
      return {
        status: 409,
        code: 'APPROVAL_REQUIRED',
        message: 'A second admin must approve this campaign before it is sent.',
        review: 'approval_required',
      };
    }
    return null;
  }

  /** Save-time version of the update field rules: 400 with a stable code. */
  private assertUpdateFields(
    dto: SaveNotificationCampaignDto,
    channels: readonly NotificationCampaignChannel[],
    copy: NotificationCampaignCopyByLocale,
  ): void {
    const error = campaignUpdateFieldsError(
      {
        channels,
        category: dto.category,
        expires_at: dto.expires_at,
        scheduled_at: dto.scheduled_at,
        path: dto.path,
        copy,
      },
      new Date(),
    );
    if (error) throw campaignHttpError(400, error.code, error.message);
  }

  /**
   * Counts-only audience receipt stored on the campaign when its send starts
   * (`auditNotificationCampaignAudience`). Best effort: the send's own
   * recipient-count fence is the gate, so a failed audit is logged and the
   * send continues without it.
   */
  private async captureAudienceAudit(campaignId: Types.ObjectId): Promise<
    | (Omit<NotificationCampaignAudienceAudit, 'audited_at'> & {
        audited_at: Date;
      })
    | null
  > {
    const database = (
      this.campaignModel as unknown as { db?: { db?: unknown } }
    ).db?.db;
    if (!database) return null;
    try {
      const report = await auditNotificationCampaignAudience(
        database as NotificationCampaignAudienceAuditDatabase,
        String(campaignId),
      );
      return { ...report, audited_at: new Date() };
    } catch (error) {
      this.logger.warn(
        `Campaign ${String(campaignId)} audience audit skipped (${
          error instanceof Error ? error.name : 'unknown error'
        }).`,
      );
      return null;
    }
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
        ? { _id: mongoose.trusted({ $gt: new Types.ObjectId(cursor) }) }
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
      { $match: { 'emailPreference.0': mongoose.trusted({ $exists: true }) } },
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
    const entry = (value?: {
      title: string;
      body: string;
      cta_label?: string;
    }) => {
      if (!value) return undefined;
      const label = String(value.cta_label ?? '').trim();
      return {
        title: value.title.trim(),
        body: value.body.trim(),
        ...(label ? { cta_label: label } : {}),
      };
    };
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

  /** The CMS market of a request, inside `access` (403 outside it). */
  private async resolveMarket(
    market?: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<string> {
    const registered = await this.countries.listIso2Codes();
    return scopedAdminCampaignMarket(market, registered, access);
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
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<{ scope: string; audience: NotificationCampaignAudience }> {
    const registered = await this.countries.listIso2Codes();
    const scope = scopedAdminCampaignMarket(market, registered, access);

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
