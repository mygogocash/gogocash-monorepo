import {
  SUPPORT_CHANNELS,
  SUPPORT_THREAD_STATUSES,
  type SupportChannel,
  type SupportThreadStatus,
} from '@gogocash/contracts';

import {
  classifyRejectionReason,
  type ConversionRejectionReasonType,
} from '../common/conversion-rejection-reason';
import {
  MISSING_ORDER_DEADLINE_ALERT_DAYS,
  missingOrderPartnerDeadline,
} from '../offer/missing-order-claim-window';
import {
  MISSION_ORDER_STATUSES,
  type MissionOrderStatus,
} from '../offer/schemas/missing-order.schema';

import {
  DIGEST_MASKS,
  ictHour,
  redactDigestText,
  toEpochMs,
} from './support-digest-redactor';

/**
 * #4919 tasks 2 and 3 (support-loop design doc §6 G1 and G2): the rows of the
 * support digest, built from a stored thread or a missing-order claim. Pure:
 * no database, no network, no environment, and no import of the code that sends,
 * replies, mutes or links. A service that reads the collections hands its
 * documents to these functions and publishes what they return.
 *
 * A row is built from named fields, never by spreading the document: a field
 * added to a schema later reaches the digest only when someone names it here
 * (and its test). Every free-text field passes `redactDigestText`; every field
 * that is a vocabulary is pinned to it, because a digit string is not a status
 * (docs/agents/lessons/api/2026-11-10-a-digit-token-is-not-a-withdrawal-status).
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** D-13: a support thread is kept 730 days after its last activity. */
const RETENTION_DAYS = 730;
/** Messages shown per thread; the count of the rest stays in the row. */
export const DIGEST_MAX_MESSAGES_PER_THREAD = 50;
const MAX_ATTACHMENT_MARKS = 10;
const MAX_PARTNER_CHARS = 80;
const UNKNOWN = 'unknown';

/* ------------------------------------------------------------------ */
/* The private reference                                               */
/* ------------------------------------------------------------------ */

export type DigestRefKind = 'thread' | 'claim';

/**
 * Maps a record id to the private reference the digest shows ("SR-…", "CR-…").
 * The scheme is a founder decision (#4919): a stored sequence, or a keyed hash,
 * or a reversible code. The rows only check that what comes back is safe.
 */
export type DigestRefFor = (kind: DigestRefKind, id: string) => string;

export class UnsafeDigestRefError extends Error {
  constructor(kind: DigestRefKind) {
    super(
      `The ${kind} reference scheme returned a reference that is not safe to publish.`,
    );
    this.name = 'UnsafeDigestRefError';
  }
}

// Dash-separated parts of letters and digits, starting with a letter:
// "SR-2026-11-0001", "CR-7F3K9Q". A bare id has no dash and fails.
const SAFE_REF = /^[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+$/;
const MAX_REF_CHARS = 40;
const REF_ID_PIECE = 8;

/** True when the reference holds a run of the id: a truncated id is still the id. */
function holdsPartOfId(ref: string, id: string): boolean {
  const haystack = ref.toLowerCase();
  const needle = id.toLowerCase();
  if (needle.length === 0) return false;
  if (needle.length < REF_ID_PIECE) return haystack.includes(needle);
  for (let i = 0; i + REF_ID_PIECE <= needle.length; i += 1) {
    if (haystack.includes(needle.slice(i, i + REF_ID_PIECE))) return true;
  }
  return false;
}

function checkedRef(kind: DigestRefKind, id: string, refFor: DigestRefFor) {
  const ref = refFor(kind, id);
  if (
    typeof ref !== 'string' ||
    ref.length > MAX_REF_CHARS ||
    !SAFE_REF.test(ref) ||
    holdsPartOfId(ref, id)
  ) {
    throw new UnsafeDigestRefError(kind);
  }
  return ref;
}

/* ------------------------------------------------------------------ */
/* Small readers                                                       */
/* ------------------------------------------------------------------ */

/** Text from a string, a number or an ObjectId; nothing else is a value to remove. */
function asText(value: unknown): string | null {
  if (typeof value === 'string') return value === '' ? null : value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return (value as { toHexString: () => string }).toHexString();
  }
  return null;
}

function pinned<T extends string>(
  value: unknown,
  vocabulary: readonly T[],
): T | typeof UNKNOWN {
  return (vocabulary as readonly unknown[]).includes(value)
    ? (value as T)
    : UNKNOWN;
}

function nonNegativeInteger(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : fallback;
}

/* ------------------------------------------------------------------ */
/* Language                                                            */
/* ------------------------------------------------------------------ */

export type DigestLanguage = 'th' | 'en' | 'vi' | typeof UNKNOWN;

// Letters only Vietnamese uses (plus the tone-marked block 1EA0-1EF9).
const VIETNAMESE_LETTERS = new Set([
  0x102, 0x103, 0x110, 0x111, 0x1a0, 0x1a1, 0x1af, 0x1b0,
]);

/**
 * The language of what the customers wrote: no thread stores one. Counts
 * letters of the redacted text, with the masks' own words left out. Thai wins
 * over Latin because a Thai message often holds English brand names.
 */
export function detectDigestLanguage(texts: readonly string[]): DigestLanguage {
  const words = texts.join(' ').replace(/\[[a-z]+\]/g, ' ');
  let thai = 0;
  let vietnamese = 0;
  let latin = 0;
  for (const ch of words.normalize('NFC')) {
    const code = ch.codePointAt(0) as number;
    if (code >= 0x0e01 && code <= 0x0e4e) thai += 1;
    else if (
      (code >= 0x1ea0 && code <= 0x1ef9) ||
      VIETNAMESE_LETTERS.has(code)
    ) {
      vietnamese += 1;
    } else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      latin += 1;
    }
  }
  if (thai >= 2) return 'th';
  if (vietnamese >= 2) return 'vi';
  if (latin >= 2) return 'en';
  return UNKNOWN;
}

/* ------------------------------------------------------------------ */
/* Which threads may appear                                            */
/* ------------------------------------------------------------------ */

export type SupportThreadExclusion =
  | 'channel_unsupported'
  | 'in_app_disabled'
  | 'blocked'
  | 'muted'
  | 'alerts_muted'
  | 'past_retention';

export type SupportThreadEligibilitySource = {
  channel?: unknown;
  support_blocked_until?: unknown;
  support_block?: unknown;
  staff_alerts_muted?: unknown;
  retain_until?: unknown;
  last_message_at?: unknown;
  last_inbound_at?: unknown;
};

function isPastRetention(
  thread: SupportThreadEligibilitySource,
  nowMs: number,
): boolean {
  const retainUntil = toEpochMs(thread.retain_until);
  if (retainUntil !== null) return retainUntil <= nowMs;
  // A row written before S4 has no date: last activity plus the same 730 days.
  const lastActivity =
    toEpochMs(thread.last_message_at) ?? toEpochMs(thread.last_inbound_at);
  return (
    lastActivity !== null && lastActivity + RETENTION_DAYS * DAY_MS <= nowMs
  );
}

/**
 * Why a thread stays out of the digest, or null when it may appear: a channel
 * the digest does not cover, an in-app thread while in-app chat is off, a
 * thread staff blocked or muted (or silenced the alerts of), and a thread past
 * its retention date. The first reason that applies is the one returned, so a
 * service can count what it left out without reading it.
 */
export function supportThreadDigestExclusion(
  thread: SupportThreadEligibilitySource,
  context: { now: Date; inAppEnabled: boolean },
): SupportThreadExclusion | null {
  if (!(SUPPORT_CHANNELS as readonly unknown[]).includes(thread.channel)) {
    return 'channel_unsupported';
  }
  if (thread.channel === 'in_app' && !context.inAppEnabled) {
    return 'in_app_disabled';
  }
  if (thread.support_block) return 'blocked';
  const nowMs = context.now.getTime();
  const mutedUntil = toEpochMs(thread.support_blocked_until);
  if (mutedUntil !== null && mutedUntil > nowMs) return 'muted';
  if (thread.staff_alerts_muted === true) return 'alerts_muted';
  if (isPastRetention(thread, nowMs)) return 'past_retention';
  return null;
}

/* ------------------------------------------------------------------ */
/* G1: a support thread                                                */
/* ------------------------------------------------------------------ */

export type SupportDigestMessage = {
  /** The hour the message arrived, ICT. */
  hour: string | null;
  /** The customer's words, redacted; one `[image]` per attachment. */
  text: string;
};

export type SupportDigestThreadRow = {
  sr_ref: string;
  channel: SupportChannel | typeof UNKNOWN;
  language: DigestLanguage;
  status: SupportThreadStatus | typeof UNKNOWN;
  /** Every message in the thread, both directions, as the caller counted. */
  message_count: number;
  last_inbound_hour: string | null;
  /** New inbound text in the window, before the per-thread cap. */
  new_message_count: number;
  new_messages: SupportDigestMessage[];
};

/** The fields of a stored thread the digest reads. Nothing else is read. */
export type SupportThreadDigestSource = {
  _id: unknown;
  channel?: unknown;
  status?: unknown;
  last_inbound_at?: unknown;
  channel_user_id?: unknown;
  gogocash_user_id?: unknown;
};

/** The fields of a stored message the digest reads. Nothing else is read. */
export type SupportMessageDigestSource = {
  _id?: unknown;
  direction?: unknown;
  kind?: unknown;
  body?: unknown;
  createdAt?: unknown;
  attachment_ids?: unknown;
  sender_display_name?: unknown;
};

/** What the caller already knows about the member, to be removed from the text. */
export type DigestMemberValues = {
  name?: unknown;
  email?: unknown;
  phone?: unknown;
};

export type SupportThreadRowInput = {
  thread: SupportThreadDigestSource;
  /** The thread's messages, any direction; the row picks the new inbound text. */
  messages: ReadonlyArray<SupportMessageDigestSource>;
  /** All messages in the thread, either direction (a count, not `messages.length`). */
  messageCount: number;
  window: { from: Date; to: Date };
  refFor: DigestRefFor;
  member?: DigestMemberValues;
};

function isInboundText(message: SupportMessageDigestSource): boolean {
  if (message.direction !== 'inbound') return false;
  // A legacy row has no kind and is text. Topic, context, outcome and system
  // rows are the app's own words or a record's snapshot, not the customer's.
  return (
    message.kind === undefined ||
    message.kind === null ||
    message.kind === 'text'
  );
}

function countAttachments(value: unknown): number {
  return Array.isArray(value)
    ? value.filter((id) => typeof id === 'string' && id !== '').length
    : 0;
}

function messageText(
  message: SupportMessageDigestSource,
  known: readonly string[],
): string {
  const body = redactDigestText(message.body, { known });
  const marks = Math.min(
    countAttachments(message.attachment_ids),
    MAX_ATTACHMENT_MARKS,
  );
  if (marks === 0) return body;
  const lead = body === '' || body === DIGEST_MASKS.image ? [] : [body];
  return [...lead, ...Array(marks).fill(DIGEST_MASKS.image)].join(' ');
}

/**
 * One row for one thread. Only inbound text that arrived in `[from, to)` is
 * shown, oldest first, at most `DIGEST_MAX_MESSAGES_PER_THREAD` of the newest.
 * Staff replies, auto-replies, system rows and context snapshots are never
 * shown. The thread id, the member and LINE ids, provider ids, display names,
 * attachment ids and admin ids never enter the row; the ones the customer's
 * text might repeat are removed from it.
 */
export function buildSupportDigestThreadRow(
  input: SupportThreadRowInput,
): SupportDigestThreadRow {
  const { thread, messages, window } = input;
  const id = String(asText(thread._id) ?? '');
  const inbound = messages.filter(
    (m): m is SupportMessageDigestSource =>
      typeof m === 'object' && m !== null && m.direction === 'inbound',
  );
  const known = [
    thread._id,
    thread.channel_user_id,
    thread.gogocash_user_id,
    input.member?.name,
    input.member?.email,
    input.member?.phone,
    ...inbound.map((m) => m.sender_display_name),
  ]
    .map(asText)
    .filter((value): value is string => value !== null);

  const from = window.from.getTime();
  const to = window.to.getTime();
  const fresh = inbound
    .filter(isInboundText)
    .map((message) => ({ message, at: toEpochMs(message.createdAt) }))
    .filter(
      (entry): entry is { message: SupportMessageDigestSource; at: number } =>
        entry.at !== null && entry.at >= from && entry.at < to,
    )
    .sort(
      (a, b) =>
        a.at - b.at ||
        String(asText(a.message._id) ?? '').localeCompare(
          String(asText(b.message._id) ?? ''),
        ),
    );
  const newMessages = fresh
    .slice(-DIGEST_MAX_MESSAGES_PER_THREAD)
    .map(({ message }) => ({
      hour: ictHour(message.createdAt),
      text: messageText(message, known),
    }));

  return {
    sr_ref: checkedRef('thread', id, input.refFor),
    channel: pinned(thread.channel, SUPPORT_CHANNELS),
    language: detectDigestLanguage(newMessages.map((m) => m.text)),
    status: pinned(thread.status, SUPPORT_THREAD_STATUSES),
    message_count: nonNegativeInteger(input.messageCount, messages.length),
    last_inbound_hour: ictHour(thread.last_inbound_at),
    new_message_count: fresh.length,
    new_messages: newMessages,
  };
}

/* ------------------------------------------------------------------ */
/* G2: a missing-order claim                                           */
/* ------------------------------------------------------------------ */

export type SupportDigestClaimStatus = MissionOrderStatus | typeof UNKNOWN;
export type ClaimWindowState = 'open' | 'closing' | 'expired' | typeof UNKNOWN;

export type SupportDigestClaimRow = {
  claim_ref: string;
  partner: string;
  status: SupportDigestClaimStatus;
  claim_window: ClaimWindowState;
  /** The reason type of a rejected claim; the note itself is never shown. */
  rejection_reason_type: ConversionRejectionReasonType | null;
  created_hour: string | null;
};

/** The fields of a stored claim the digest reads. Nothing else is read. */
export type MissionOrderDigestSource = {
  _id: unknown;
  status?: unknown;
  purchase_date?: unknown;
  purchaseDate?: unknown;
  createdAt?: unknown;
  offer_snapshot?: { name?: unknown } | null;
  partner_submitted_to?: unknown;
  rejection_reason?: unknown;
  customer_snapshot?: {
    name?: unknown;
    email?: unknown;
    phone?: unknown;
  } | null;
  order_id?: unknown;
  orderId?: unknown;
  user_id?: unknown;
};

function claimStatus(value: unknown): SupportDigestClaimStatus {
  // The older name of "under review" is still on migrated rows.
  if (value === 'investigating') return 'under_review';
  return pinned(value, MISSION_ORDER_STATUSES);
}

/**
 * Where a claim stands against the partner's own deadline for it (90 days from
 * the purchase): closing in the last 7 days, expired from the deadline on, and
 * unknown when the claim has no readable purchase date.
 */
export function claimWindowState(
  purchaseDate: unknown,
  now: Date,
): ClaimWindowState {
  const purchase = toEpochMs(purchaseDate);
  if (purchase === null) return UNKNOWN;
  const deadline = missingOrderPartnerDeadline(new Date(purchase)).getTime();
  const nowMs = now.getTime();
  if (nowMs >= deadline) return 'expired';
  if (nowMs >= deadline - MISSING_ORDER_DEADLINE_ALERT_DAYS * DAY_MS) {
    return 'closing';
  }
  return 'open';
}

/**
 * One row for one claim: its private reference, the partner, the status, the
 * window, the reason type of a rejection and the hour it was filed. No order
 * id, amount, contact, note, evidence or member identifier is read into it.
 */
export function buildSupportDigestClaimRow(input: {
  claim: MissionOrderDigestSource;
  now: Date;
  refFor: DigestRefFor;
}): SupportDigestClaimRow {
  const { claim } = input;
  const id = String(asText(claim._id) ?? '');
  const status = claimStatus(claim.status);
  const known = [
    claim._id,
    claim.user_id,
    claim.order_id,
    claim.orderId,
    claim.customer_snapshot?.name,
    claim.customer_snapshot?.email,
    claim.customer_snapshot?.phone,
  ]
    .map(asText)
    .filter((value): value is string => value !== null);
  const partner =
    redactDigestText(
      asText(claim.offer_snapshot?.name) ?? asText(claim.partner_submitted_to),
      { known, maxLength: MAX_PARTNER_CHARS },
    ) || UNKNOWN;

  return {
    claim_ref: checkedRef('claim', id, input.refFor),
    partner,
    status,
    claim_window: claimWindowState(
      claim.purchase_date ?? claim.purchaseDate,
      input.now,
    ),
    // The note is free text (and may hold a name or a number): only the type
    // the closed vocabulary sorts it into leaves this function.
    rejection_reason_type:
      status === 'rejected'
        ? classifyRejectionReason({ note: claim.rejection_reason }).type
        : null,
    created_hour: ictHour(claim.createdAt),
  };
}

type StatusCounts = Record<SupportDigestClaimStatus, number>;

export type SupportDigestClaimSummary = {
  total: number;
  by_status: StatusCounts;
  by_partner: Record<string, StatusCounts & { total: number }>;
};

const CLAIM_STATUS_KEYS: readonly SupportDigestClaimStatus[] = [
  ...MISSION_ORDER_STATUSES,
  UNKNOWN,
];

function emptyCounts(): StatusCounts {
  return Object.fromEntries(
    CLAIM_STATUS_KEYS.map((key) => [key, 0]),
  ) as StatusCounts;
}

/**
 * Counts per status and per partner (and each partner's counts per status), so
 * the capture-coverage figure can be worked out from the digest alone. Every
 * status is present, at zero when there is none.
 */
export function summarizeSupportDigestClaims(
  rows: ReadonlyArray<SupportDigestClaimRow>,
): SupportDigestClaimSummary {
  const byStatus = emptyCounts();
  // No prototype: a partner named "__proto__" is a key, not a way in.
  const byPartner = Object.create(
    null,
  ) as SupportDigestClaimSummary['by_partner'];
  for (const row of rows) {
    byStatus[row.status] += 1;
    byPartner[row.partner] ??= Object.assign(emptyCounts(), { total: 0 });
    const partner = byPartner[row.partner] as StatusCounts & { total: number };
    partner[row.status] += 1;
    partner.total += 1;
  }
  return { total: rows.length, by_status: byStatus, by_partner: byPartner };
}
