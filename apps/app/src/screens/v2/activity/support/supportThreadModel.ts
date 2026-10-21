import {
  SUPPORT_CHAT_TEXT_MAX,
  type MemberThreadState,
  type SupportChatHours,
  type SupportChatMemberMessage,
  type SupportChatSystemCode,
  type SupportContextType,
  type SupportSelfServeOutcome,
  type SupportTopic,
} from "@gogocash/contracts";

import {
  supportEntryStopsQueue,
  type SupportOutboxEntry,
  type SupportOutboxPayload,
} from "@mobile/chat/supportChatResource";
import type { SupportContextOption } from "@mobile/screens/v2/activity/support/supportContextOptions";
import { dateLocaleFor } from "@mobile/i18n/dateLocale";
import {
  ACTIVITY_HUB_MESSAGES_TAB,
  ACTIVITY_HUB_TAB_PARAM,
  formatBangkokShortDate,
} from "@mobile/screens/v2/activity/messages/activityMessagesModel";
import type { StatusToneId } from "@mobile/theme/v2Tokens";
import { WALLET_REPORTING_TIMEZONE } from "@mobile/wallet/transactionDateFilter";

/*
 * The support thread at `/wallet/support` (in-app support chat plan §10.4,
 * §10.5, §10.8). Pure: no React, no network.
 *
 * Product truth: every state shown here is the server's (message delivery,
 * the source status of a claim or withdrawal, support hours). English copy
 * returned here is translated at render with `tc()`; member and staff text is
 * shown as written and never translated.
 */

/** Back with no history (push, shared link) returns to the Messages segment. */
export const SUPPORT_THREAD_BACK_HREF = `/wallet?${ACTIVITY_HUB_TAB_PARAM}=${ACTIVITY_HUB_MESSAGES_TAB}`;

// ── Composer ─────────────────────────────────────────────────────────────

/** The counter appears from here (plan §10.5). */
const COMPOSER_COUNTER_FROM = 1800;

export type ComposerState = {
  /** Characters as the member sees them (code points), after trimming. */
  readonly length: number;
  readonly canSend: boolean;
  /** Show "{length}/2000". */
  readonly showCounter: boolean;
  /** Over the API cap: sending is off (a 400, never a silent clip). */
  readonly tooLong: boolean;
};

export function resolveComposerState(draft: string): ComposerState {
  const length = Array.from(draft.trim()).length;
  const tooLong = length > SUPPORT_CHAT_TEXT_MAX;
  return {
    length,
    canSend: length > 0 && !tooLong,
    showCounter: length >= COMPOSER_COUNTER_FROM,
    tooLong,
  };
}

// ── Keyboard ─────────────────────────────────────────────────────────────

/**
 * Keeping the composer above the keyboard (plan §10.5). iOS pads by the
 * keyboard's height. Android needs a behavior as well: the app draws
 * edge-to-edge (`edgeToEdgeEnabled`, `setDecorFitsSystemWindows(false)`), so
 * `adjustResize` no longer shrinks the window and nothing else would lift the
 * composer (the same choice as KeyboardAwareScreen). Either way the lift is
 * the keyboard's full height, which already covers the home indicator or nav
 * bar, so the composer drops that inset while the keyboard is up.
 */
export function supportKeyboardLayout({
  bottomInset,
  gap,
  keyboardVisible,
  platform,
}: {
  readonly bottomInset: number;
  readonly gap: number;
  readonly keyboardVisible: boolean;
  readonly platform: string;
}): { readonly behavior: "padding" | "height"; readonly composerPaddingBottom: number } {
  return {
    behavior: platform === "ios" ? "padding" : "height",
    composerPaddingBottom: keyboardVisible ? gap : bottomInset + gap,
  };
}

// ── Copy for structured messages ─────────────────────────────────────────

const TOPIC_LABELS: Readonly<Record<SupportTopic, string>> = {
  missing_cashback: "Missing cashback",
  withdrawal: "Withdrawals",
  coupon: "Coupons",
  account: "My account",
  other: "Something else",
};

export function supportTopicLabel(topic: SupportTopic): string {
  return TOPIC_LABELS[topic];
}

const OUTCOME_LABELS: Readonly<Record<SupportSelfServeOutcome, string>> = {
  helped: "That answers it",
  need_help: "I still need help",
};

export function supportOutcomeLabel(outcome: SupportSelfServeOutcome): string {
  return OUTCOME_LABELS[outcome];
}

/** The picker a topic opens, if any (plan §7: real data, owner-scoped). */
export function pickerForTopic(topic: SupportTopic): SupportContextType | null {
  if (topic === "missing_cashback") return "missing_order";
  if (topic === "withdrawal") return "withdrawal";
  return null;
}

// ── Source status (claim / withdrawal) ───────────────────────────────────

export type SupportSourceStatus = { readonly label: string; readonly tone: StatusToneId };

const STATUS: Readonly<Record<string, SupportSourceStatus>> = {
  pending: { label: "Pending", tone: "pending" },
  // #3115: a missing-order claim's own words, the same as its claim list.
  submitted: { label: "Submitted", tone: "pending" },
  reviewing: { label: "Reviewing", tone: "pending" },
  confirmed: { label: "Confirmed", tone: "success" },
  approved: { label: "Approved", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
  paid: { label: "Paid", tone: "success" },
  // Not "Completed": that English is the referral-invite key, whose Thai means
  // "count reached". This one reads "เสร็จสิ้น", as the API's status answer does.
  completed: { label: "Payout completed", tone: "success" },
  awaiting_payout_details: { label: "Payout details needed", tone: "pending" },
  // #3113: the bank sent a confirmed transfer back; the money is in the balance
  // again. Neutral, not red: nothing was refused. Reads "ธนาคารตีกลับ", as the
  // API's status answer does.
  returned: { label: "Returned by your bank", tone: "neutral" },
};

// Mirrors the API's status table (#3115, owner decision 2 Oct 2026): Submitted
// → Reviewing → Confirmed / Rejected. Anything unlisted is "unavailable",
// never a guessed later step.
const MISSING_ORDER_STATUS: Readonly<Record<string, string>> = {
  pending: "submitted",
  under_review: "reviewing",
  approved: "confirmed",
  rejected: "rejected",
};
const WITHDRAWAL_STATUS: Readonly<Record<string, string>> = {
  pending: "pending",
  awaiting_payout_details: "awaiting_payout_details",
  approved: "approved",
  paid: "paid",
  completed: "completed",
  rejected: "rejected",
  returned: "returned",
};

const STATUS_UNAVAILABLE: SupportSourceStatus = { label: "Status unavailable", tone: "neutral" };

export function supportSourceStatus(
  type: SupportContextType,
  raw: string | null | undefined,
): SupportSourceStatus {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const table = type === "missing_order" ? MISSING_ORDER_STATUS : WITHDRAWAL_STATUS;
  const key = Object.prototype.hasOwnProperty.call(table, value) ? table[value] : undefined;
  return (key && STATUS[key]) || STATUS_UNAVAILABLE;
}

/** Where a context card's "View" goes: the member's own list of that kind. */
export function supportContextViewHref(type: SupportContextType): string {
  return type === "missing_order" ? "/missing-orders" : "/wallet";
}

// ── Times (Asia/Bangkok) ─────────────────────────────────────────────────

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function bangkokDayStart(ms: number): number {
  const shifted = new Date(ms + BANGKOK_OFFSET_MS);
  return (
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) -
    BANGKOK_OFFSET_MS
  );
}

/** "14:05" in Bangkok time, the same clock the Messages rows use. */
export function formatSupportTime(ms: number, locale: string): string {
  if (!Number.isFinite(ms)) return "";
  try {
    return new Date(ms).toLocaleString(dateLocaleFor(locale), {
      hour: "2-digit",
      hour12: false,
      minute: "2-digit",
      timeZone: WALLET_REPORTING_TIMEZONE,
    });
  } catch {
    return "";
  }
}

/** "3 Jul 2026" in Bangkok time (a claim's or withdrawal's own date); null when unreadable. */
export function formatSupportDate(iso: string | null | undefined, locale: string): string | null {
  const ms = typeof iso === "string" ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(ms)) return null;
  try {
    return (
      new Date(ms).toLocaleDateString(dateLocaleFor(locale), {
        day: "numeric",
        month: "short",
        timeZone: WALLET_REPORTING_TIMEZONE,
        year: "numeric",
      }) || null
    );
  } catch {
    return null;
  }
}

export type SupportDayLabel =
  | { readonly kind: "today" }
  | { readonly kind: "yesterday" }
  | { readonly kind: "date"; readonly text: string };

/** Date chip: "Today" / "Yesterday" / "3 Jul" (Bangkok days). */
export function supportDayLabel(ms: number, nowMs: number, locale: string): SupportDayLabel {
  const day = bangkokDayStart(ms);
  const today = bangkokDayStart(nowMs);
  if (day === today) return { kind: "today" };
  if (day === today - DAY_MS) return { kind: "yesterday" };
  return { kind: "date", text: formatBangkokShortDate(ms, locale) };
}

/** A picker row's caption, from the source record only. */
export function supportOptionCaption(
  type: SupportContextType,
  option: Pick<SupportContextOption, "occurredAt">,
  locale: string,
): string | null {
  const ms = option.occurredAt ? Date.parse(option.occurredAt) : Number.NaN;
  if (!Number.isFinite(ms)) return null;
  const date = formatBangkokShortDate(ms, locale);
  // Two withdrawals on one day are told apart by their time.
  if (type !== "withdrawal") return date || null;
  return [date, formatSupportTime(ms, locale)].filter(Boolean).join(" · ") || null;
}

/** Header caption (plan §10.4): the configured hours line, or nothing. Never an ETA. */
export function supportHoursCaption(
  hours: SupportChatHours | null | undefined,
): { readonly openNow: boolean; readonly label: string } | null {
  if (!hours || !hours.label.trim()) return null;
  return { openNow: hours.open_now, label: hours.label.trim() };
}

// ── Links in staff text ──────────────────────────────────────────────────

export type SupportTextLink = {
  readonly url: string;
  /** Shown on the link button so the member sees where it goes. */
  readonly domain: string;
  /** In-app path when the link is the app's own web address; else null (opens outside). */
  readonly inAppPath: string | null;
};

/**
 * A link runs over URL characters only (RFC 3986, minus quotes and brackets):
 * Thai has no spaces between words, so a particle written straight after an
 * address ("…/couponsค่ะ") ends the link instead of breaking its path.
 */
const LINK_PATTERN = /https:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&*+,;=%]+/gi;
const ALLOWED_HOST = /^(?:[a-z0-9-]+\.)*gogocash\.co$/i;
const APP_HOST = "app.gogocash.co";
const MAX_LINKS = 3;

function safeInAppPath(pathname: string, search: string): string | null {
  const path = `${pathname}${search}`;
  if (!pathname.startsWith("/") || pathname.startsWith("//")) return null;
  if (/[\\\u0000-\u001f\u007f]/.test(path) || path.includes("://")) return null;
  return path;
}

/**
 * Staff text is shown only as text (no markdown, no HTML). The only links are
 * `https://*.gogocash.co` addresses, offered as buttons that name the domain
 * (plan §10.10, T10). Anything else stays plain text.
 */
export function supportTextLinks(text: string | undefined): SupportTextLink[] {
  if (!text) return [];
  const links: SupportTextLink[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(LINK_PATTERN)) {
    const candidate = match[0].replace(/[.,;:!?]+$/, "");
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      continue;
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) continue;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_HOST.test(host)) continue;
    const url = parsed.toString();
    if (seen.has(url)) continue;
    seen.add(url);
    links.push({
      url,
      domain: host,
      inAppPath: host === APP_HOST ? safeInAppPath(parsed.pathname, parsed.search) : null,
    });
    if (links.length >= MAX_LINKS) break;
  }
  return links;
}

// ── Thread rows ──────────────────────────────────────────────────────────

/** `waiting`: queued behind a failed message whose refusal holds the queue. */
export type SupportDelivery = "sending" | "waiting" | "sent" | "seen" | "failed";

/** A bubble's text: member/staff/server words as written, or app copy to translate. */
export type SupportBubbleText =
  | { readonly kind: "raw"; readonly text: string }
  | { readonly kind: "copy"; readonly english: string };

type RowBase = { readonly key: string };

type MessageRowBase = RowBase & {
  readonly side: "out" | "in";
  /** First of a run from the same side: 12dp above instead of 4. */
  readonly groupStart: boolean;
  readonly timeMs: number;
  /** Outgoing only. */
  readonly delivery: SupportDelivery | null;
  /** The newest own message the team has seen: it alone reads "Seen". */
  readonly showSeen: boolean;
  /** An outbox entry (not yet on the server). */
  readonly clientMessageId: string | null;
};

export type SupportThreadRow =
  | (RowBase & { readonly kind: "date"; readonly day: SupportDayLabel })
  | (RowBase & { readonly kind: "unread" })
  | (RowBase & { readonly kind: "system"; readonly text: SupportBubbleText })
  | (MessageRowBase & {
      readonly kind: "bubble";
      readonly text: SupportBubbleText;
      /** Staff and server replies only. */
      readonly links: readonly SupportTextLink[];
      readonly systemCode: SupportChatSystemCode | null;
    })
  | (MessageRowBase & {
      readonly kind: "context";
      readonly contextType: SupportContextType;
      readonly shopName: string | null;
      readonly occurredAt: string | null;
      readonly sourceStatus: string | null;
    });

const GROUP_WINDOW_MS = 5 * 60 * 1000;

function payloadBubbleText(payload: SupportOutboxPayload): SupportBubbleText | null {
  switch (payload.kind) {
    case "text":
      return { kind: "raw", text: payload.body };
    case "topic":
      return { kind: "copy", english: supportTopicLabel(payload.topic) };
    case "self_serve_outcome":
      return { kind: "copy", english: supportOutcomeLabel(payload.outcome) };
    case "context":
      return null;
  }
}

function messageBubbleText(message: SupportChatMemberMessage): SupportBubbleText | null {
  if (message.author === "me") {
    if (message.kind === "text") return message.body ? { kind: "raw", text: message.body } : null;
    if (message.kind === "topic" && message.topic) {
      return { kind: "copy", english: supportTopicLabel(message.topic) };
    }
    if (message.kind === "self_serve_outcome" && message.outcome) {
      return { kind: "copy", english: supportOutcomeLabel(message.outcome) };
    }
    return null;
  }
  return message.body ? { kind: "raw", text: message.body } : null;
}

/**
 * The thread as rows, oldest first: a date chip at each Bangkok day, the
 * "Unread messages below" bar before `unreadBeforeId`, centred system lines,
 * bubbles and context cards, then the outbox (optimistic, in send order).
 * CSAT prompts are left to S16.
 */
export function buildSupportThreadRows({
  items,
  outbox,
  unreadBeforeId,
  nowMs,
  locale,
}: {
  readonly items: readonly SupportChatMemberMessage[];
  readonly outbox: readonly SupportOutboxEntry[];
  readonly unreadBeforeId: string | null;
  readonly nowMs: number;
  readonly locale: string;
}): SupportThreadRow[] {
  const rows: SupportThreadRow[] = [];
  let lastDay: number | null = null;
  let previous: { side: "out" | "in"; timeMs: number } | null = null;

  let newestSeenId: string | null = null;
  for (const message of items) {
    if (message.author === "me" && message.delivery === "seen") newestSeenId = message.id;
  }

  const startDay = (ms: number, key: string) => {
    const day = bangkokDayStart(ms);
    if (day !== lastDay) {
      lastDay = day;
      rows.push({ kind: "date", key: `date-${key}`, day: supportDayLabel(ms, nowMs, locale) });
      previous = null;
    }
  };
  const groupStart = (side: "out" | "in", timeMs: number) => {
    const start =
      previous === null || previous.side !== side || timeMs - previous.timeMs > GROUP_WINDOW_MS;
    previous = { side, timeMs };
    return start;
  };

  for (const message of items) {
    if (message.kind === "csat_prompt") continue;
    const timeMs = Date.parse(message.created_at);
    startDay(timeMs, message.id);
    if (message.id === unreadBeforeId) {
      rows.push({ kind: "unread", key: `unread-${message.id}` });
      previous = null;
    }
    if (message.author === "system") {
      const text: SupportBubbleText | null = message.body
        ? { kind: "raw", text: message.body }
        : message.system_code === "closed"
          ? { kind: "copy", english: "Conversation closed" }
          : null;
      if (text) rows.push({ kind: "system", key: message.id, text });
      previous = null;
      continue;
    }
    const side = message.author === "me" ? "out" : "in";
    const delivery: SupportDelivery | null = side === "out" ? message.delivery : null;
    const base = {
      key: message.id,
      side,
      timeMs,
      delivery,
      showSeen: message.id === newestSeenId,
      clientMessageId: null,
    } as const;
    if (message.author === "me" && message.kind === "context" && message.context) {
      rows.push({
        ...base,
        kind: "context",
        groupStart: groupStart(side, timeMs),
        contextType: message.context.type,
        shopName: message.context.snapshot?.shop_name ?? null,
        occurredAt: message.context.snapshot?.occurred_at ?? null,
        sourceStatus: message.context.snapshot?.source_status ?? null,
      });
      continue;
    }
    const text = messageBubbleText(message);
    if (!text) continue;
    rows.push({
      ...base,
      kind: "bubble",
      groupStart: groupStart(side, timeMs),
      text,
      links: side === "in" && text.kind === "raw" ? supportTextLinks(text.text) : [],
      systemCode: message.system_code ?? null,
    });
  }

  let held = false;
  for (const entry of outbox) {
    startDay(entry.createdAt, entry.clientMessageId);
    const delivery: SupportDelivery =
      entry.status === "failed" ? "failed" : held && entry.status === "queued" ? "waiting" : "sending";
    if (supportEntryStopsQueue(entry)) held = true;
    const base = {
      key: `outbox-${entry.clientMessageId}`,
      side: "out",
      timeMs: entry.createdAt,
      delivery,
      showSeen: false,
      clientMessageId: entry.clientMessageId,
    } as const;
    if (entry.payload.kind === "context") {
      rows.push({
        ...base,
        kind: "context",
        groupStart: groupStart("out", entry.createdAt),
        contextType: entry.payload.context.type,
        shopName: null,
        occurredAt: null,
        sourceStatus: null,
      });
      continue;
    }
    const text = payloadBubbleText(entry.payload);
    if (!text) continue;
    rows.push({
      ...base,
      kind: "bubble",
      groupStart: groupStart("out", entry.createdAt),
      text,
      links: [],
      systemCode: null,
    });
  }
  return rows;
}

/** Structural equality for the plain data a row holds (text, numbers, flags, arrays, plain objects). */
function sameRowValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((value, index) => sameRowValue(value, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every(
    (key) => Object.prototype.hasOwnProperty.call(right, key) && sameRowValue(left[key], right[key]),
  );
}

/**
 * `next` with the previous object kept for every row whose content did not
 * change (and `previous` itself when nothing changed), so the memoized row
 * component skips it: a new reply, a delivery mark or a poll that changed
 * nothing re-renders only the rows that changed, never the whole visible
 * thread again. Linear in the number of rows.
 */
export function reuseUnchangedRows(
  previous: readonly SupportThreadRow[],
  next: readonly SupportThreadRow[],
): readonly SupportThreadRow[] {
  if (previous.length === 0) return next;
  const byKey = new Map<string, SupportThreadRow>();
  for (const row of previous) byKey.set(row.key, row);
  let unchanged = previous.length === next.length;
  const merged = next.map((row, index) => {
    const before = byKey.get(row.key);
    if (before && sameRowValue(before, row)) {
      if (previous[index] !== before) unchanged = false;
      return before;
    }
    unchanged = false;
    return row;
  });
  return unchanged ? previous : merged;
}

/**
 * The first of the last `unreadCount` replies, where "Unread messages below"
 * goes (LINE pattern); null when nothing was unread at open.
 */
export function unreadDividerMessageId(
  items: readonly SupportChatMemberMessage[],
  unreadCount: number | null,
): string | null {
  if (!unreadCount || unreadCount <= 0) return null;
  let remaining = unreadCount;
  let id: string | null = null;
  for (let index = items.length - 1; index >= 0 && remaining > 0; index -= 1) {
    const message = items[index];
    if (!message || message.author === "me" || message.kind === "csat_prompt") continue;
    id = message.id;
    remaining -= 1;
  }
  return id;
}

function isIncomingReply(message: SupportChatMemberMessage): boolean {
  return message.author !== "me" && message.kind !== "csat_prompt";
}

/**
 * The replies (not the member's own, not a CSAT prompt) that arrived after
 * `previousId`, oldest first: one poll can bring several (staff replies, the
 * auto-ack with a status answer). With no earlier reply every reply is new;
 * when `previousId` is no longer loaded only the newest counts (never a guess).
 */
export function supportIncomingSince(
  items: readonly SupportChatMemberMessage[],
  previousId: string | null,
): SupportChatMemberMessage[] {
  if (previousId === null) return items.filter(isIncomingReply);
  const index = items.findIndex((message) => message.id === previousId);
  if (index !== -1) return items.slice(index + 1).filter(isIncomingReply);
  for (let cursor = items.length - 1; cursor >= 0; cursor -= 1) {
    const message = items[cursor];
    if (message && isIncomingReply(message)) return [message];
  }
  return [];
}

/** "1 new message" / "{count} new messages", for the scroll-to-latest label. */
export function supportNewRepliesLabel(count: number): {
  readonly english: string;
  readonly values?: Readonly<Record<string, string>>;
} {
  return count === 1
    ? { english: "1 new message" }
    : { english: "{count} new messages", values: { count: String(count) } };
}

// ── Chips and panels ─────────────────────────────────────────────────────

/** Topic chips: on an empty thread or a closed one, and never over a pending send. */
export function supportTopicChipsVisible(
  items: readonly SupportChatMemberMessage[],
  state: MemberThreadState | null,
  outboxLength: number,
): boolean {
  if (outboxLength > 0) return false;
  return items.length === 0 || state === "closed";
}

const ANSWER_CODES: ReadonlySet<SupportChatSystemCode> = new Set(["status_answer", "coupon_help"]);

/**
 * "That answers it" / "I still need help" follow a status answer or the coupon
 * help card until the member replies to it in any way (or the thread closes).
 * The topic is the answer's own: its context type, else coupons.
 */
export function supportSelfServeChips(
  items: readonly SupportChatMemberMessage[],
  state: MemberThreadState | null,
  outboxLength: number,
): { readonly topic: SupportTopic } | null {
  if (state === "closed" || outboxLength > 0) return null;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const message = items[index];
    if (!message) continue;
    if (message.author === "me") return null;
    if (message.system_code && ANSWER_CODES.has(message.system_code)) {
      if (message.system_code === "coupon_help") return { topic: "coupon" };
      return {
        topic: message.context?.type === "withdrawal" ? "withdrawal" : "missing_cashback",
      };
    }
  }
  return null;
}

/**
 * The member picked "Missing cashback" or "Withdrawals" and has not chosen
 * which one yet (the sheet was closed): offer the picker again.
 */
export function supportPendingPicker(
  items: readonly SupportChatMemberMessage[],
  outboxLength: number,
): SupportContextType | null {
  if (outboxLength > 0) return null;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const message = items[index];
    if (!message || message.author !== "me") continue;
    if (message.kind === "topic" && message.topic) return pickerForTopic(message.topic);
    return null;
  }
  return null;
}

export type SupportActiveContext = {
  readonly type: SupportContextType;
  readonly shopName: string | null;
  readonly occurredAt: string | null;
  readonly sourceStatus: string | null;
};

/** The context card pinned under the header: the newest one, until the thread closes. */
export function supportActiveContext(
  items: readonly SupportChatMemberMessage[],
  state: MemberThreadState | null,
): SupportActiveContext | null {
  if (state === "closed") return null;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const context = items[index]?.context;
    if (context) {
      return {
        type: context.type,
        shopName: context.snapshot?.shop_name ?? null,
        occurredAt: context.snapshot?.occurred_at ?? null,
        sourceStatus: context.snapshot?.source_status ?? null,
      };
    }
  }
  return null;
}

/** The "Not sent" line under a failed message: a reason only where it helps. */
export function supportFailureReason(code: string | null): string | null {
  switch (code) {
    case "MESSAGE_TOO_LONG":
      return "Messages can be up to {count} characters.";
    case "RATE_LIMITED":
      return "You're sending messages too fast. Try again in a moment.";
    case "SUPPORT_CHAT_PAUSED":
      return "Support chat is paused for this account.";
    case "CONTEXT_NOT_FOUND":
      return "We couldn't find that item.";
    default:
      return null;
  }
}
