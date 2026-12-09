import {
  ADMIN_AGENT_HEADER,
  ADMIN_V2_ACTIVITY_VIA,
  type AdminV2ActivityVia,
} from '@gogocash/contracts';

import { requireAdminActor } from './admin-activity.actor';

/**
 * Admin access-log retention for read events. Mutation rows stay immortal.
 *
 * 90 days matches GoGoTrack detection-event retention and is enough for the
 * 72-hour PDPA s.37(4) clock only if the breach is noticed immediately. A year
 * is the first bound that still has the log after a missed quarterly review.
 * Raising it needs a justification in the schema spec, same as detection TTL.
 */
export const ADMIN_READ_EVENT_RETENTION_DAYS = 365;

export const ADMIN_READ_ACTIONS = [
  'user.list_viewed',
  'user.balance_viewed',
  'usermycashback.list_viewed',
  'usermycashback.detail_viewed',
  'withdraw.list_viewed',
  'withdraw.user_summary_viewed',
  'notification.email_list_viewed',
  // Member tracking links (#2882): which members' Shop Now links staff read.
  'tracking_link.list_viewed',
  // Customer Inbox (S14): which members' support threads staff opened.
  'support_inbox.thread_list_viewed',
  'support_inbox.thread_viewed',
  // #4273 slice 2: one member's notes for admins (the entry names the member
  // and the note count, never the words).
  'support_inbox.member_notes_viewed',
  // #4273 slice 3: the side-menu counts read with a search, an existence
  // check. The entry names the members whose chats it matched and the kind
  // and length of the search, never its words.
  'support_inbox.summary_viewed',
  // #3132: one search box across orders, partner records, claims, members.
  'universal_search.viewed',
  // #3477: one member's activity timeline on the member page.
  'member.activity_viewed',
  // #4069: one member's GoGoPass billing history on the member page.
  'member.billing_viewed',
  // #3960: who exported Platform activity as CSV, and how many rows.
  'activity.exported',
  // #4195 BE-29: a head-office search on the stranded MyCashback accounts.
  'mycashback.stranded_searched',
  // #4363: the member lookup the v2 pages share (email, phone or member ID).
  'member.lookup_viewed',
  // #4361 BE-02: the MyCashback users counts (page 24). A search makes a
  // count an existence check, so every view is logged, like the list's.
  'usermycashback.summary_viewed',
  // #4703: the member lists the viewer tier reads with each member's email
  // (credit scores, wallets, referrals) or email and phone (product access
  // grants), logged like the customer list.
  'credit_score.list_viewed',
  'wallet.list_viewed',
  'referral.list_viewed',
  'product_access.grant_list_viewed',
  // #5392: one invited friend's journey on the classic Referral Management
  // page. The entry names the friend, never the invite code, the device or
  // a time.
  'referral.friend_journey_viewed',
  // #5041: the missing-order claims list and one claim (each claimant's email
  // and phone), and the credit score counts (a search makes a count an
  // existence check).
  'missing_order.list_viewed',
  'missing_order.detail_viewed',
  'credit_score.summary_viewed',
  // #5862 R-L7: one member's credit score (with the email and username), its
  // changes and its score by month. The entry names the member and the
  // number of rows shown, never a score.
  'credit_score.detail_viewed',
  'credit_score.audit_viewed',
  'credit_score.history_viewed',
  // #4209 BE-10: the GoGoPass members table and one member's GoGoPass panel
  // (page 28). Each row shows a username; the summary counts are not logged.
  'gogopass.members_viewed',
  'gogopass.member_viewed',
  // #4336 slice A: the merge compare sheet, two members' email and phone side
  // by side (Super Admin). The entry names both members, never their data.
  'member.merge_preview_viewed',
  // #4336 (#5601 follow-up 22): a repeat of a finished merge, answered with
  // its stored result (both members' names, the reason and the picture
  // names). The entry names both members, never their data.
  'member.merge_result_viewed',
  // #4364 BE-23: who exported the conversion list as CSV (each row names a
  // member's User ID), how many rows, and the kind of search, never the term.
  'conversion.list_exported',
  // #5303: a Transactions search by a member's whole User ID (founder
  // decision, 2 Nov 2026). The entry names the member, never their rows.
  // #5341 (3 Nov 2026): also a search whose returned rows are found by part
  // of a MyCashback phone sub or an account name; that entry names the
  // people of those rows (members and MyCashback accounts), never the search.
  // #5536: a phone sub finds a row only for a search that is more than a
  // piece of its `tmn.` prefix.
  'transaction.member_searched',
  // #5341: a Transactions export searched either way, one entry per file:
  // the member, or the people of the file's rows found that way, and the
  // number of rows, never a row.
  'transaction.member_exported',
  // #5423: one transaction opened whose stored row holds a MyCashback phone
  // sub or a withdrawal's payout account. #5536: the entry names the record
  // it opened as its entity (`entity_type` conversion or withdrawal) and the
  // people the row names as its subjects, never the phone, the name or the
  // number.
  'transaction.detail_viewed',
  // #3478 BE-25: one member's sign-ins on the member page (time, IP, and the
  // app build when sent). The entry holds the page numbers, never the IP
  // searched.
  'member.sign_ins_viewed',
  // #4971 BE-19: an invite code search on the Invite funnel (page 46), the
  // friends who opened it before joining, with their steps. The entry names
  // the friends shown, the inviter whose invite was searched and the kind
  // and length typed, never the code.
  'referral.invite_code_searched',
  // #5708 S18 slice 1: the dashboard numbers an admin agent reads through
  // the WebMCP or Admin MCP tool get_dashboard_numbers. Counts and money
  // totals, no member, but every new WebMCP read is logged (card S18): the
  // entry holds the market asked for, and `via` for the in-page agent.
  'dashboard.numbers_viewed',
  // #5708 S18 slice 2: one withdrawal an admin agent opens through the
  // WebMCP or Admin MCP tool get_withdrawal_detail. The entry holds the
  // withdrawal id and the market it was held to, never the account, name,
  // phone, email, national id, address, slip or token.
  'withdraw.detail_viewed',
  // #5708 S18 slice 3: one member an admin agent opens through the WebMCP
  // or Admin MCP tool get_member_summary. The entry holds the member id and
  // the market the read was held to, never the name, email, phone, national
  // id, address, bank, account, wallet or token.
  'member.summary_viewed',
  // #5723 slice 2.4: one member's Messages tab (Super Admin): the event,
  // channel, status and time of each message the member was sent. The entry
  // holds the page numbers, never a row.
  'member.messages_viewed',
  // #5796 slice 2: the command palette's member and record lookup. The entry
  // holds the kind and length of the search, the number of results and the
  // members shown (a record's member included), never the search.
  'admin_lookup.viewed',
  // Google Workspace onboarding access-request review queue (superadmin):
  // the count shown, never applicant emails, names, or purposes.
  'admin_access_request.list_viewed',
] as const;

export type AdminReadAction = (typeof ADMIN_READ_ACTIONS)[number];

export type AppendReadInput = {
  actor_id: string;
  actor_label: string;
  action: AdminReadAction;
  entity_type: string;
  entity_id?: string;
  summary: string;
  metadata?: Record<string, unknown>;
  /** #5706 S17: `webmcp` when the admin's in-page browser agent made the read. */
  via?: AdminV2ActivityVia;
};

type ReadAuditSink = {
  appendRead(input: AppendReadInput): Promise<void>;
};

export const ADMIN_READ_QUERY_KINDS = [
  'empty',
  'objectid',
  'email',
  'phone',
  'text',
] as const;

export type AdminReadQueryKind = (typeof ADMIN_READ_QUERY_KINDS)[number];

const READ_METADATA_KEYS = new Set([
  'result_count',
  'page',
  'limit',
  'query_kind',
  'query_len',
  'subject_ids',
  'thread_ids',
  'market',
]);

// #4703: the grants list shows up to 200 members; a referral page logs up to 100 members plus their inviters.
const MAX_SUBJECT_IDS = 200;

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

export function isAdminReadAction(action: string): action is AdminReadAction {
  return (ADMIN_READ_ACTIONS as readonly string[]).includes(action);
}

export function isAdminReadVia(value: unknown): value is AdminV2ActivityVia {
  return (
    typeof value === 'string' &&
    (ADMIN_V2_ACTIVITY_VIA as readonly string[]).includes(value)
  );
}

/**
 * #5706 S17: `webmcp` when the admin's in-page WebMCP client made this read.
 * It sends `x-admin-agent: webmcp` through the admin's same-origin proxy; only
 * that exact value counts. Attribution only: a page could send the header
 * too, which would only mark its own read as the agent's. The only other
 * reader is the agent's call budget (`auth/webmcp-budget.guard.ts`, #5706
 * L1), which can only refuse, so the header grants no role, country scope or
 * rate-limit budget (`webmcp-read-attribution.http.spec.ts` pins that).
 */
function readVia(request: unknown): AdminV2ActivityVia | undefined {
  const headers =
    typeof request === 'object' && request !== null && 'headers' in request
      ? (request as { headers?: unknown }).headers
      : undefined;
  if (!headers || typeof headers !== 'object') return undefined;
  const value = (headers as Record<string, unknown>)[ADMIN_AGENT_HEADER];
  return isAdminReadVia(value) ? value : undefined;
}

export function readExpireAt(now = new Date()): Date {
  return new Date(
    now.getTime() + ADMIN_READ_EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  );
}

export function classifyAdminSearch(search: string | undefined): {
  query_kind: AdminReadQueryKind;
  query_len: number;
} {
  const trimmed = String(search ?? '').trim();
  if (!trimmed) {
    return { query_kind: 'empty', query_len: 0 };
  }
  if (OBJECT_ID_HEX.test(trimmed)) {
    return { query_kind: 'objectid', query_len: trimmed.length };
  }
  if (trimmed.includes('@')) {
    return { query_kind: 'email', query_len: trimmed.length };
  }
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length >= 8) {
    return { query_kind: 'phone', query_len: trimmed.length };
  }
  return { query_kind: 'text', query_len: trimmed.length };
}

export function subjectIdsFrom(
  result: unknown,
  field: '_id' | 'user_id' = '_id',
  cap = MAX_SUBJECT_IDS,
): string[] {
  const rows = rowsFrom(result);
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const row of rows) {
    const value = valueAt(row, field);
    const id = stringifyId(value);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= cap) break;
  }
  return ids;
}

export function sanitizeReadMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return {};
  }
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (!READ_METADATA_KEYS.has(key)) continue;
    if (key === 'subject_ids') {
      clean.subject_ids = sanitizeSubjectIds(value);
      continue;
    }
    if (key === 'thread_ids') {
      const threadIds = sanitizeSubjectIds(value);
      if (threadIds.length > 0) clean.thread_ids = threadIds;
      continue;
    }
    if (key === 'query_kind') {
      if (
        typeof value === 'string' &&
        (ADMIN_READ_QUERY_KINDS as readonly string[]).includes(value)
      ) {
        clean.query_kind = value;
      }
      continue;
    }
    if (
      key === 'result_count' ||
      key === 'page' ||
      key === 'limit' ||
      key === 'query_len'
    ) {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        clean[key] = Math.floor(value);
      }
      continue;
    }
    if (key === 'market' && typeof value === 'string' && value.trim()) {
      clean.market = value.trim().slice(0, 8);
    }
  }
  return clean;
}

export function buildReadMetadata(input: {
  search?: string;
  result?: unknown;
  subjectField?: '_id' | 'user_id';
  threadIds?: readonly string[];
  market?: string;
}): Record<string, unknown> {
  const query = classifyAdminSearch(input.search);
  const rows = rowsFrom(input.result);
  const pagination =
    input.result &&
    typeof input.result === 'object' &&
    !Array.isArray(input.result)
      ? (
          input.result as {
            pagination?: { page?: unknown; limit?: unknown; total?: unknown };
          }
        ).pagination
      : undefined;
  return sanitizeReadMetadata({
    result_count:
      typeof pagination?.total === 'number' ? pagination.total : rows.length,
    page: typeof pagination?.page === 'number' ? pagination.page : undefined,
    limit: typeof pagination?.limit === 'number' ? pagination.limit : undefined,
    query_kind: query.query_kind,
    query_len: query.query_len,
    subject_ids: subjectIdsFrom(input.result, input.subjectField ?? '_id'),
    ...(input.threadIds ? { thread_ids: input.threadIds } : {}),
    market: input.market,
  });
}

export async function recordAdminRead(
  activity: ReadAuditSink,
  request: unknown,
  details: {
    action: AdminReadAction;
    entity_type: string;
    entity_id?: string;
    summary: string;
    search?: string;
    result?: unknown;
    subjectField?: '_id' | 'user_id';
    threadIds?: readonly string[];
    market?: string;
  },
): Promise<void> {
  const actor = requireAdminActor(request);
  const via = readVia(request);
  await activity.appendRead({
    actor_id: actor.id,
    actor_label: actor.label,
    action: details.action,
    entity_type: details.entity_type,
    entity_id: details.entity_id,
    summary: details.summary,
    metadata: buildReadMetadata({
      search: details.search,
      result: details.result,
      subjectField: details.subjectField,
      threadIds: details.threadIds,
      market: details.market,
    }),
    ...(via ? { via } : {}),
  });
}

function rowsFrom(result: unknown): unknown[] {
  if (Array.isArray(result)) return result;
  if (result && typeof result === 'object' && 'data' in result) {
    const data = (result as { data?: unknown }).data;
    if (Array.isArray(data)) return data;
  }
  return [];
}

function valueAt(row: unknown, field: string): unknown {
  if (!row || typeof row !== 'object') return undefined;
  return (row as Record<string, unknown>)[field];
}

function stringifyId(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return OBJECT_ID_HEX.test(trimmed) ? trimmed : undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  // BSON ObjectId exposes `_id` as itself. Unwrap nested `_id` only after
  // the hex helper, and never recurse into the same object.
  const withHex = value as { toHexString?: () => string };
  if (typeof withHex.toHexString === 'function') {
    return stringifyId(withHex.toHexString());
  }
  if ('_id' in value && (value as { _id: unknown })._id !== value) {
    return stringifyId((value as { _id: unknown })._id);
  }
  const text = typeof value.toString === 'function' ? value.toString() : '';
  return OBJECT_ID_HEX.test(text) ? text : undefined;
}

function sanitizeSubjectIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of value) {
    const id = stringifyId(item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= MAX_SUBJECT_IDS) break;
  }
  return ids;
}
