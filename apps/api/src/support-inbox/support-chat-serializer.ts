import {
  SUPPORT_CHAT_SYSTEM_CODES,
  type MemberThreadState,
  type SupportChatContextSnapshot,
  type SupportChatMemberMessage,
  type SupportChatSystemCode,
  type SupportChatThreadSummary,
  type SupportContextType,
  type SupportMessageKind,
  type SupportSelfServeOutcome,
  type SupportTopic,
  type UserLocale,
} from '@gogocash/contracts';
import type { Types } from 'mongoose';

import { renderSupportSystemBody } from './support-auto-reply';

/**
 * Member view of the in-app support thread (plan 2026-09-27 §5.3).
 *
 * An allowlist, built field by field: it never returns `sent_by_admin_id`,
 * `provider_message_id`, `channel_user_id`, the member snapshot, staff names,
 * attachment storage keys or hashes. Staff appear as one identity
 * ("GoGoCash Support", D-5), so `author` is only `me | support | system`.
 */

type MemberThreadRow = {
  status?: string | null;
  last_message_at?: Date | null;
};

export type MemberMessageRow = {
  _id: Types.ObjectId | string;
  direction: string;
  body: string;
  kind?: string | null;
  system_code?: string | null;
  system_vars?: Record<string, unknown> | null;
  topic?: string | null;
  context?: {
    type: string;
    ref_id: Types.ObjectId | string;
    snapshot?: {
      shop_name?: string | null;
      source_status?: string | null;
      amount_minor?: number | null;
      currency?: string | null;
      occurred_at?: Date | null;
    } | null;
  } | null;
  outcome?: string | null;
  createdAt?: Date;
};

const STATE_BY_STATUS: Readonly<Record<string, MemberThreadState>> = {
  self_serve: 'self_serve',
  open: 'with_team',
  awaiting_draft: 'with_team',
  draft_ready: 'with_team',
  waiting_customer: 'waiting_for_you',
  closed: 'closed',
};

/** Internal status → member state. No thread (or an unknown status) is `new`. */
function memberThreadState(
  status: string | null | undefined,
): MemberThreadState {
  return (status && STATE_BY_STATUS[status]) || 'new';
}

export function serializeMemberThread(
  thread: MemberThreadRow,
  unreadCount: number,
): SupportChatThreadSummary {
  return {
    state: memberThreadState(thread.status),
    unread_count: unreadCount,
    last_message_at:
      thread.last_message_at instanceof Date
        ? thread.last_message_at.toISOString()
        : null,
  };
}

function isSystemCode(value: unknown): value is SupportChatSystemCode {
  return (
    typeof value === 'string' &&
    (SUPPORT_CHAT_SYSTEM_CODES as readonly string[]).includes(value)
  );
}

function iso(value: Date | null | undefined): string | null {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString()
    : null;
}

function serializeSnapshot(
  snapshot: NonNullable<MemberMessageRow['context']>['snapshot'],
): SupportChatContextSnapshot | null {
  if (!snapshot) return null;
  return {
    shop_name: snapshot.shop_name ?? null,
    source_status: snapshot.source_status ?? null,
    amount_minor:
      typeof snapshot.amount_minor === 'number' &&
      Number.isSafeInteger(snapshot.amount_minor)
        ? snapshot.amount_minor
        : null,
    currency: snapshot.currency ?? null,
    occurred_at: iso(snapshot.occurred_at),
  };
}

export function serializeMemberMessage(
  row: MemberMessageRow,
  view: { staffLastReadAt: Date | null | undefined; locale: UserLocale },
): SupportChatMemberMessage {
  const kind = (row.kind ?? 'text') as SupportMessageKind;
  const mine = row.direction === 'inbound';
  const serverWritten = kind === 'auto_reply' || kind === 'system';
  const author: SupportChatMemberMessage['author'] = mine
    ? 'me'
    : kind === 'system' || kind === 'csat_prompt'
      ? 'system'
      : 'support';
  const createdAt = row.createdAt instanceof Date ? row.createdAt : new Date(0);

  const out: SupportChatMemberMessage = {
    id: String(row._id),
    author,
    kind,
    created_at: createdAt.toISOString(),
    delivery:
      mine &&
      view.staffLastReadAt instanceof Date &&
      view.staffLastReadAt.getTime() >= createdAt.getTime()
        ? 'seen'
        : 'sent',
  };

  if (mine) {
    // The member's own structured taps carry no text; the app renders them
    // from topic / context / outcome.
    if (kind === 'text') out.body = row.body;
  } else if (serverWritten) {
    out.body =
      renderSupportSystemBody(
        {
          systemCode: row.system_code,
          systemVars: row.system_vars,
          snapshot: row.context?.snapshot ?? null,
        },
        view.locale,
      ) ?? row.body;
    if (isSystemCode(row.system_code)) out.system_code = row.system_code;
  } else {
    out.body = row.body;
  }

  if (row.topic) out.topic = row.topic as SupportTopic;
  if (row.context) {
    out.context = {
      type: row.context.type as SupportContextType,
      ref_id: String(row.context.ref_id),
      snapshot: serializeSnapshot(row.context.snapshot),
    };
  }
  if (row.outcome) out.outcome = row.outcome as SupportSelfServeOutcome;
  return out;
}
