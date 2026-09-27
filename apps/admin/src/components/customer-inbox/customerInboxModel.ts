/**
 * Customer Inbox view model (plan 2026-09-27 §11, slice S11).
 *
 * Pure helpers only — labels, filters, error copy and small derivations — so
 * the panel stays declarative and every rule here is unit-testable. The
 * vocabularies come from `@gogocash/contracts`; the `Record<…>` maps are
 * exhaustive on purpose, so adding a channel, status or message kind to the
 * contract without a label here is a compile error rather than a blank cell.
 */
import {
  SUPPORT_UNANSWERED_STATUSES,
  type SupportChannel,
  type SupportChatErrorCode,
  type SupportContextType,
  type SupportDeliveryKind,
  type SupportMessageKind,
  type SupportSelfServeOutcome,
  type SupportThreadStatus,
  type SupportTopic,
} from "@gogocash/contracts";

import type {
  CustomerInboxContextSnapshot,
  CustomerInboxListQuery,
  CustomerInboxMessage,
  CustomerInboxSendResult,
  CustomerInboxThread,
  CustomerInboxThreadPage,
} from "@/lib/api";
import { formatMoney } from "@/lib/currencyFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

/** Plan D-19: list every 15s, open thread every 5s, only while the tab is visible. */
export const CUSTOMER_INBOX_LIST_POLL_MS = 15_000;
export const CUSTOMER_INBOX_THREAD_POLL_MS = 5_000;
/** Page size for both the thread list and a thread's messages (API max is 50). */
export const CUSTOMER_INBOX_PAGE_SIZE = 30;

/** Messenger's reply window: the API refuses a send 24h after the last inbound. */
const MESSENGER_WINDOW_MS = 24 * 60 * 60 * 1000;

export const customerInboxKeys = {
  all: ["admin", "customer-inbox"] as const,
  list: (filter: InboxFilterId) =>
    ["admin", "customer-inbox", "list", filter] as const,
  /** The first page on its own, which the 15s poll re-reads. */
  listHead: (filter: InboxFilterId) =>
    ["admin", "customer-inbox", "list-head", filter] as const,
  thread: (threadId: string) =>
    ["admin", "customer-inbox", "thread", threadId] as const,
};

export const CHANNEL_LABELS: Record<SupportChannel, string> = {
  line_oa: "LINE OA",
  messenger: "Messenger",
  in_app: "In-app",
};

export const INBOX_FILTERS = [
  { id: "all", label: "All", query: {} },
  { id: "unanswered", label: "Unanswered", query: { unanswered: true } },
  { id: "in_app", label: "In-app", query: { channel: "in_app" } },
  { id: "line_oa", label: "LINE", query: { channel: "line_oa" } },
  { id: "messenger", label: "Messenger", query: { channel: "messenger" } },
  { id: "self_serve", label: "Self-serve", query: { status: "self_serve" } },
] as const satisfies ReadonlyArray<{
  id: string;
  label: string;
  query: CustomerInboxListQuery;
}>;

export type InboxFilterId = (typeof INBOX_FILTERS)[number]["id"];

export function filterQuery(filter: InboxFilterId): CustomerInboxListQuery {
  const match = INBOX_FILTERS.find((entry) => entry.id === filter);
  return match ? { ...match.query } : {};
}

/** The API's list order: newest `lastMessageAt ?? lastInboundAt` first, then `id` descending. */
function isOlderInList(
  thread: CustomerInboxThread,
  than: CustomerInboxThread,
): boolean {
  const at = Date.parse(thread.lastMessageAt ?? thread.lastInboundAt);
  const thanAt = Date.parse(than.lastMessageAt ?? than.lastInboundAt);
  if (at !== thanAt) return at < thanAt;
  return thread.id < than.id;
}

/**
 * The thread list as shown: the freshly polled first page (`head`), then the
 * rest of the loaded pages, each thread once. Polling re-reads only the first
 * page — an infinite query's refetch re-reads every loaded page, one call
 * each — so the loaded rows are reconciled against it:
 * - a thread in the head shows its fresh copy there (new activity moves a
 *   thread up into the head);
 * - a loaded thread older than the head's last row keeps its place (it may
 *   just have been pushed down by newer threads);
 * - a loaded thread that sorts inside the head but is missing from it no
 *   longer matches the filter (answered, closed), so it is dropped. When the
 *   head is the whole list (`next_cursor` null), nothing else remains.
 * Rows further down refresh on the next full load (mount, focus, filter
 * change, or a staff action here).
 */
export function mergeInboxHead(
  head: CustomerInboxThreadPage | undefined,
  pages: readonly CustomerInboxThreadPage[],
): CustomerInboxThread[] {
  const loaded = pages.flatMap((page) => page.items);
  if (!head) return loaded;
  if (head.next_cursor === null) return [...head.items];
  const last = head.items[head.items.length - 1];
  const inHead = new Set(head.items.map((thread) => thread.id));
  const rest = loaded.filter(
    (thread) =>
      !inHead.has(thread.id) && (!last || isOlderInList(thread, last)),
  );
  return [...head.items, ...rest];
}

const THREAD_STATUS_LABELS: Record<SupportThreadStatus, string> = {
  open: "Waiting on staff",
  awaiting_draft: "Waiting on staff",
  draft_ready: "Draft ready",
  waiting_customer: "Waiting on customer",
  closed: "Closed",
  self_serve: "Self-serve",
};

export type StatusBadgeColor = "warning" | "info" | "light" | "primary";

export function threadStatusBadge(status: string): {
  label: string;
  color: StatusBadgeColor;
} {
  const known = status as SupportThreadStatus;
  const label = THREAD_STATUS_LABELS[known] ?? status;
  if (isUnansweredStatus(status)) return { label, color: "warning" };
  if (known === "waiting_customer") return { label, color: "info" };
  if (known === "self_serve") return { label, color: "primary" };
  return { label, color: "light" };
}

function isUnansweredStatus(status: string): boolean {
  return (SUPPORT_UNANSWERED_STATUSES as readonly string[]).includes(status);
}

function timeOf(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/** Activity after the last time staff marked the thread read. */
export function hasUnreadActivity(thread: CustomerInboxThread): boolean {
  const last = timeOf(thread.lastMessageAt ?? thread.lastInboundAt);
  if (last === null) return false;
  const read = timeOf(thread.staffLastReadAt);
  return read === null || last > read;
}

/**
 * In-app threads belong to the member's app session, so they show as
 * "App member" (never the raw id as a name) with a link to the user page.
 */
export function threadMemberLabel(thread: CustomerInboxThread): string {
  return thread.channel === "in_app" ? "App member" : thread.channelUserId;
}

export function threadUserId(thread: CustomerInboxThread): string | null {
  if (thread.gogocashUserId) return thread.gogocashUserId;
  // An in_app thread is keyed by the member's GoGoCash id (plan §5.3).
  return thread.channel === "in_app" ? thread.channelUserId : null;
}

export function userPageHref(userId: string | null): string | null {
  return userId ? `/users?search=${encodeURIComponent(userId)}` : null;
}

/** Manual linking exists for LINE/Messenger only; in_app identity comes from the app. */
export function canLinkThread(
  thread: CustomerInboxThread,
  canManage: boolean,
): boolean {
  return canManage && thread.channel !== "in_app" && !thread.linked;
}

/** Messenger-only. Mirrors the API's send rule (last inbound + 24h). */
export function messengerWindow(
  thread: CustomerInboxThread,
  now: number,
): { open: boolean; endsAt: string | null } | null {
  if (thread.channel !== "messenger") return null;
  const lastInbound = timeOf(thread.lastInboundAt);
  if (lastInbound === null) return { open: false, endsAt: null };
  const endsAt = lastInbound + MESSENGER_WINDOW_MS;
  return { open: now < endsAt, endsAt: new Date(endsAt).toISOString() };
}

export const MESSAGE_KIND_LABELS: Record<SupportMessageKind, string> = {
  text: "Message",
  topic: "Topic picked",
  context: "Attached record",
  self_serve_outcome: "Self-serve answer",
  system: "System",
  auto_reply: "Auto-reply",
  csat_prompt: "Satisfaction survey",
};

export const TOPIC_LABELS: Record<SupportTopic, string> = {
  missing_cashback: "Missing cashback",
  withdrawal: "Withdrawal",
  coupon: "Coupon",
  account: "Account",
  other: "Something else",
};

export const CONTEXT_TYPE_LABELS: Record<SupportContextType, string> = {
  missing_order: "Missing-order claim",
  withdrawal: "Withdrawal",
};

export const OUTCOME_LABELS: Record<SupportSelfServeOutcome, string> = {
  helped: "Member answered: that answers it",
  need_help: "Member answered: I still need help",
};

export const DELIVERY_KIND_LABELS: Record<SupportDeliveryKind, string> = {
  line_push: "LINE push",
  line_reply: "LINE reply",
  messenger_send: "Messenger",
  in_app: "In-app",
};

export function messageKind(message: CustomerInboxMessage): SupportMessageKind {
  return message.kind ?? "text";
}

export function messageAuthorLabel(
  message: CustomerInboxMessage,
  channel: SupportChannel,
): string {
  if (message.direction === "inbound") {
    return channel === "in_app" ? "App member" : "Customer";
  }
  return message.sentByAdminId ? "Staff" : "Automatic";
}

/** Outbound delivery state; `null` when delivered (or a legacy row). */
export function deliveryStateLabel(
  message: CustomerInboxMessage,
): string | null {
  if (message.direction !== "outbound") return null;
  if (message.deliveryState === "pending") return "Sending…";
  if (message.deliveryState === "failed") return "Not delivered";
  return null;
}

/**
 * Formats a context snapshot amount. Money arrives in integer minor units and
 * is only divided for display — using the currency's own minor-unit exponent
 * (THB 2, VND 0) — never recomputed or rounded into a new value.
 */
export function formatContextAmount(
  snapshot: CustomerInboxContextSnapshot | null,
): string | null {
  if (!snapshot || !snapshot.currency) return null;
  const minor = snapshot.amount_minor;
  if (typeof minor !== "number" || !Number.isSafeInteger(minor)) return null;
  const code = snapshot.currency.trim().toUpperCase();
  let digits: number;
  try {
    digits =
      new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: code,
      }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return null;
  }
  return formatMoney(minor / 10 ** digits, code, { decimals: digits });
}

/**
 * One idempotency key per compose (plan §5.5). Returns undefined only where
 * the runtime has no Web Crypto; the API then derives its own key (same
 * staff + thread + text within ~2 minutes sends once), so a double click is
 * still one send.
 */
export function newClientRequestId(): string | undefined {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  if (typeof cryptoApi?.getRandomValues === "function") {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (value) =>
      value.toString(16).padStart(2, "0"),
    ).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return undefined;
}

export type InboxAction =
  "list" | "thread" | "send" | "close" | "read" | "link";

export type InboxErrorState = { title: string; detail: string };

const ACTION_TITLES: Record<InboxAction, string> = {
  list: "Couldn't load threads",
  thread: "Couldn't open this thread",
  send: "Reply not sent",
  close: "Couldn't close the thread",
  read: "Couldn't mark the thread read",
  link: "Couldn't link the thread",
};

/**
 * Copy for every stable `code` an admin inbox route can return (plan §5.2:
 * clients map `code`, never render `message`). Member-only codes are left out
 * on purpose; an unmapped code falls back to the status copy below.
 */
const CODE_COPY: Partial<Record<SupportChatErrorCode, string>> = {
  IN_APP_DISABLED:
    "Replies to in-app threads are not enabled on the server (SUPPORT_CHAT_ENABLED). Nothing was sent. The thread stays readable.",
  IDEMPOTENCY_KEY_REUSED:
    "This reply was already submitted with different text. Nothing new was sent. Edit the reply to send it as a new message.",
  THREAD_LINK_FORBIDDEN:
    "In-app threads are tied to the member's app account and can't be linked by hand.",
  THREAD_ALREADY_LINKED:
    "This thread is already linked to a member. Refresh to see the current link.",
  INVALID_CURSOR:
    "The page position is no longer valid. Reload the list from the top.",
  INVALID_LIMIT: "The page size was rejected. Reload the page.",
  SUPPORT_STORAGE_NOT_READY:
    "Support storage is still being prepared on the server. Try again in a minute.",
  RATE_LIMITED: "Too many requests. Wait a moment, then try again.",
};

function errorField(error: unknown, key: "code" | "status"): unknown {
  return error && typeof error === "object"
    ? (error as Record<string, unknown>)[key]
    : undefined;
}

export function describeInboxError(
  error: unknown,
  action: InboxAction,
): InboxErrorState {
  const title = ACTION_TITLES[action];
  const code = errorField(error, "code");
  if (typeof code === "string" && code in CODE_COPY) {
    const copy = CODE_COPY[code as SupportChatErrorCode];
    if (copy) return { title, detail: copy };
  }
  const status = errorField(error, "status");
  if (
    action === "send" &&
    (status === 0 || (typeof status === "number" && status >= 500))
  ) {
    return {
      title,
      detail:
        "The server didn't confirm the reply. Press Send again without editing: it reuses the same request key, so the customer never gets it twice.",
    };
  }
  if (status === 0) {
    return {
      title,
      detail: "Couldn't reach the server. Check your connection and try again.",
    };
  }
  if (status === 404 && (action === "close" || action === "read")) {
    // Close/read are newer routes (plan §5.5, S10): an older API answers 404
    // for the route itself, so do not claim the thread is gone.
    return {
      title,
      detail:
        "The server doesn't offer this action yet, or the thread no longer exists. Refresh and try again.",
    };
  }
  if (status === 404) {
    return {
      title,
      detail:
        "This thread no longer exists, or it is outside your access. Refresh the list.",
    };
  }
  // 400/403 and anything else: the API's staff-safe message (e.g. the
  // Messenger 24-hour window, or a missing permission).
  return { title, detail: getApiErrorMessage(error) };
}

export type InboxNotice = { tone: "success" | "info"; text: string };

export function describeSendResult(
  result: CustomerInboxSendResult,
): InboxNotice {
  if (result.duplicate && result.deliveryState === "pending") {
    return {
      tone: "info",
      text: "This reply is already being delivered. Nothing new was sent.",
    };
  }
  if (result.duplicate) {
    return {
      tone: "info",
      text: "This reply was already sent. Nothing new was sent.",
    };
  }
  return { tone: "success", text: "Reply sent." };
}
