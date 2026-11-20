import { Injectable } from '@nestjs/common';
import type { Types } from 'mongoose';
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
  type AdminV2MemberMessagesQuery,
  type AdminV2MemberMessagesResponse,
} from '@gogocash/contracts';

import {
  NOTIFICATION_EVENT_CATALOG,
  isNotificationEventKey,
} from 'src/notification/notification-event.catalog';
import {
  MemberMessagesPort,
  type MemberMessageRow,
} from './member-messages.port';

const CHANNELS: readonly string[] = ADMIN_V2_MEMBER_MESSAGE_CHANNELS;

type Row = MemberMessageRow;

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
 * Bounded: each page is at most 100 rows, and both reads stop at
 * `MEMBER_MESSAGES_MAX_TIME_MS` (#6402 Part 7: the reads are
 * `MemberMessagesPort`'s).
 */
@Injectable()
export class MemberMessagesService {
  constructor(private readonly store: MemberMessagesPort) {}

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
        ? (query.channel as AdminV2MemberMessageChannel)
        : null;
    const ask = { memberId: userId.toHexString(), channel };
    const [rows, total] = await Promise.all([
      this.store.messageRows({ ...ask, page, limit }),
      this.store.countMessages(ask),
    ]);
    return {
      data: rows.map(toMessage),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }
}
