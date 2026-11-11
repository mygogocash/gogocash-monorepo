import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import {
  ADMIN_V2_MEMBER_MESSAGE_CHANNELS,
  ADMIN_V2_MEMBER_MESSAGES_DEFAULT_LIMIT,
  ADMIN_V2_MEMBER_MESSAGES_MAX_LIMIT,
  ADMIN_V2_MEMBER_MESSAGES_MAX_PAGE,
  adminV2MemberMessageOutcome,
  adminV2MemberMessageStatus,
  adminV2ShortProviderId,
  type AdminV2MemberMessage,
  type AdminV2MemberMessageChannel,
  type AdminV2MemberMessageOutcomeTimes,
  type AdminV2MemberMessagesQuery,
  type AdminV2MemberMessagesResponse,
} from '@gogocash/contracts';

import {
  NOTIFICATION_EVENT_CATALOG,
  isNotificationEventKey,
} from 'src/notification/notification-event.catalog';
import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';

/** A slow read fails; it never answers an empty page. */
export const MEMBER_MESSAGES_MAX_TIME_MS = 5_000;

/**
 * The fields the read takes. Never `vars` (the in-app row's amount, merchant
 * and reason), never `idempotency_key` (it names the withdrawal or order the
 * message was about), never `user_id` (the route already names the member).
 */
const READ_FIELDS =
  'event_key channel status provider_error_kind provider_message_id provider_outcome sent_at createdAt';

const CHANNELS: readonly string[] = ADMIN_V2_MEMBER_MESSAGE_CHANNELS;

type Row = {
  _id: unknown;
  event_key?: unknown;
  channel?: unknown;
  status?: unknown;
  provider_error_kind?: unknown;
  provider_message_id?: unknown;
  provider_outcome?: AdminV2MemberMessageOutcomeTimes | null;
  sent_at?: unknown;
  createdAt?: unknown;
};

function iso(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  return null;
}

function eventLabel(key: string): string | null {
  return isNotificationEventKey(key)
    ? NOTIFICATION_EVENT_CATALOG[key].label
    : null;
}

function toMessage(row: Row): AdminV2MemberMessage {
  const event = typeof row.event_key === 'string' ? row.event_key : '';
  const status = adminV2MemberMessageStatus(row.status);
  const errorKind =
    status === 'failed' &&
    typeof row.provider_error_kind === 'string' &&
    row.provider_error_kind.trim()
      ? row.provider_error_kind.trim()
      : null;
  return {
    id: String(row._id),
    event,
    eventLabel: eventLabel(event),
    // The read filters on the four channels, so the row holds one of them.
    channel: row.channel as AdminV2MemberMessageChannel,
    status,
    errorKind,
    outcome: adminV2MemberMessageOutcome(row.provider_outcome),
    at: iso(row.createdAt) ?? '',
    sentAt: iso(row.sent_at),
    providerIdShort: adminV2ShortProviderId(row.provider_message_id),
  };
}

/**
 * #5723 slice 2.4: one member's rows of the member delivery ledger
 * (`notificationdeliveries`), for the admin member page's Messages tab.
 * `MemberActivityService.messages` resolves the member and checks the admin's
 * country scope first; this reads only what that member was sent.
 *
 * Bounded: the member's id and the channel are the head of the ledger's
 * `{ user_id, channel, createdAt }` index (and `{ user_id, createdAt }`
 * covers the member alone), each page is at most 100 rows, and both reads
 * stop at `MEMBER_MESSAGES_MAX_TIME_MS`. The sort's `_id` tail keeps paging
 * stable when two rows share a time.
 */
@Injectable()
export class MemberMessagesService {
  constructor(
    @InjectModel(NotificationDelivery.name)
    private readonly deliveryModel: Model<NotificationDelivery>,
  ) {}

  async pageForMember(
    userId: Types.ObjectId | null,
    query: AdminV2MemberMessagesQuery = {},
  ): Promise<AdminV2MemberMessagesResponse> {
    const page = Math.min(
      ADMIN_V2_MEMBER_MESSAGES_MAX_PAGE,
      Math.max(1, Math.trunc(Number(query.page)) || 1),
    );
    const limit = Math.min(
      ADMIN_V2_MEMBER_MESSAGES_MAX_LIMIT,
      Math.max(
        1,
        Math.trunc(Number(query.limit)) ||
          ADMIN_V2_MEMBER_MESSAGES_DEFAULT_LIMIT,
      ),
    );
    if (!userId) {
      return { data: [], meta: { total: 0, page, limit, totalPages: 0 } };
    }
    const channel =
      typeof query.channel === 'string' && CHANNELS.includes(query.channel)
        ? query.channel
        : mongoose.trusted({ $in: [...CHANNELS] });
    const filter = { user_id: userId, channel };
    const [rows, total] = await Promise.all([
      this.deliveryModel
        .find(filter)
        .select(READ_FIELDS)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .maxTimeMS(MEMBER_MESSAGES_MAX_TIME_MS)
        .lean()
        .exec(),
      this.deliveryModel
        .countDocuments(filter)
        .maxTimeMS(MEMBER_MESSAGES_MAX_TIME_MS)
        .exec(),
    ]);
    return {
      data: (rows as unknown as Row[]).map(toMessage),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }
}
