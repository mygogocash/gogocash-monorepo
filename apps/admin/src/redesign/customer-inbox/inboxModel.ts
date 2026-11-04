/**
 * Customer inbox, redesign page 12 (#4275): the pure rules behind the boards.
 *
 * Words, order and sizes come from the approved boards (1A to 1M, 24 Oct
 * 2026). Data comes from the BE-08 contract
 * (`packages/contracts/src/admin-v2-settings-inbox-store.ts`): chats never
 * close, alerts off keeps the member writing, and block is in-app only.
 */
import {
  ADMIN_V2_INBOX_SEARCH_MAX_LENGTH,
  ADMIN_V2_INBOX_SEARCH_MESSAGE,
  ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
  SUPPORT_STAFF_TEXT_MAX,
  SUPPORT_UNANSWERED_STATUSES,
  bangkokDayKey,
  bangkokDayStartUtcMs,
  type AdminV2InboxAttachment,
  type AdminV2InboxListQuery,
  type AdminV2InboxMessage,
  type AdminV2InboxSnapshot,
  type AdminV2InboxThread,
  type SupportChannel,
  type SupportContextType,
  type SupportThreadStatus,
  type SupportTopic,
} from "@gogocash/contracts";

import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { formatDateTimeLine, formatDateTimeParts } from "../format";

/* ---------- Views (the side menu of the boards) ---------- */

export type InboxView = "all" | "waiting" | "in_app" | "line" | "messenger";

/** The owner's menu: All (count), Waiting, In-app, LINE, Messenger. */
export const INBOX_VIEWS: readonly { key: InboxView; label: string }[] = [
  { key: "all", label: "All" },
  { key: "waiting", label: "Waiting" },
  { key: "in_app", label: "In-app" },
  { key: "line", label: "LINE" },
  { key: "messenger", label: "Messenger" },
];

export function parseView(raw: string | null | undefined): InboxView {
  return INBOX_VIEWS.find((view) => view.key === raw)?.key ?? "all";
}

export function viewLabel(view: InboxView): string {
  return INBOX_VIEWS.find((item) => item.key === view)?.label ?? "All";
}

type InboxListFilters = Omit<AdminV2InboxListQuery, "paged">;

/**
 * The list filters for a view. Waiting is the list's `unanswered=1` (a member
 * is waiting on the team). `search` is sent only when there are words: the
 * API answers 400 for a blank one.
 */
export function listFilters(view: InboxView, search: string): InboxListFilters {
  const filters: InboxListFilters = {};
  if (view === "waiting") filters.unanswered = "1";
  if (view === "in_app") filters.channel = "in_app";
  if (view === "line") filters.channel = "line_oa";
  if (view === "messenger") filters.channel = "messenger";
  if (search) filters.search = search;
  return filters;
}

/** `/customer-inbox?view=waiting`; All adds nothing. */
export function viewHref(view: InboxView): string {
  return view === "all" ? "/customer-inbox" : `/customer-inbox?view=${view}`;
}

/**
 * The search words to send. Over 100 characters nothing is sent, and the
 * API's own words say why; a blank search sends nothing.
 */
export function searchToSend(text: string): {
  search: string;
  problem: string | null;
} {
  const search = text.trim();
  if (search.length > ADMIN_V2_INBOX_SEARCH_MAX_LENGTH) {
    return { search: "", problem: ADMIN_V2_INBOX_SEARCH_MESSAGE };
  }
  return { search, problem: null };
}

/* ---------- Words ---------- */

export const CHANNEL_LABELS: Record<SupportChannel, string> = {
  in_app: "In-app",
  line_oa: "LINE",
  messenger: "Messenger",
};

const TOPIC_LABELS: Record<SupportTopic, string> = {
  missing_cashback: "Missing cashback",
  withdrawal: "Withdrawal",
  coupon: "Coupon",
  account: "Account",
  other: "Something else",
};

const RECORD_TITLES: Record<SupportContextType, string> = {
  missing_order: "Missing-order claim",
  withdrawal: "Withdrawal",
};

const RECORD_NOUNS: Record<SupportContextType, string> = {
  missing_order: "a claim",
  withdrawal: "a withdrawal",
};

const LINKED_HOW: Record<string, string> = {
  app_session: "Signed in to the app",
  admin: "Admin link",
  id_line: "LINE login",
};

/** "Signed in to the app"; an unknown way prints as the server sent it. */
export function linkedHowWords(how: string | null): string | null {
  if (!how) return null;
  return LINKED_HOW[how] ?? how;
}

/** First letter upper case, underscores as spaces: "pending" → "Pending". */
function sentenceCase(text: string | null | undefined): string {
  const words = (text ?? "").replace(/_/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

/** "TH" → "Thailand"; an unknown code stays as it came. */
export function countryWords(code: string | null): string | null {
  const upper = (code ?? "").trim().toUpperCase();
  if (!upper) return null;
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(upper) ?? upper;
  } catch {
    return upper;
  }
}

/**
 * The chat's name. D3: the member's username; a member with no username is
 * shown by User ID alone; a chat with no member behind it reads as its
 * channel ("LINE chat").
 */
export function chatName(thread: AdminV2InboxThread): string {
  const name = thread.memberName?.displayName?.trim();
  if (name) return name;
  if (thread.linked && thread.gogocashUserId) return thread.gogocashUserId;
  return `${CHANNEL_LABELS[thread.channel] ?? "Member"} chat`;
}

/** Two letters for the avatar: "nattaya.s" → "NS". */
export function initials(name: string): string {
  const parts = name.split(/[\s._-]+/).filter(Boolean);
  const letters =
    parts.length > 1
      ? `${parts[0]!.charAt(0)}${parts[1]!.charAt(0)}`
      : name.slice(0, 2);
  return letters.toUpperCase();
}

const UNANSWERED: readonly SupportThreadStatus[] = SUPPORT_UNANSWERED_STATUSES;

/** A member is waiting on the team (the Waiting view). */
function isWaiting(thread: AdminV2InboxThread): boolean {
  return UNANSWERED.includes(thread.status);
}

/** Not tied to a member: an in-app chat always has its member. */
export function isUnlinked(thread: AdminV2InboxThread): boolean {
  return !thread.linked || !thread.gogocashUserId;
}

/** Block is for in-app chats only: LINE and Messenger always reach the inbox. */
export function canBlockChannel(thread: AdminV2InboxThread): boolean {
  return thread.channel === "in_app";
}

/* ---------- Time ---------- */

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** "3 h 12 m", "4 h 05 m", "52 m", "2 d 4 h"; under a minute "less than 1 m". */
export function durationWords(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / MINUTE_MS);
  if (minutes < 1) return "less than 1 m";
  if (minutes < 60) return `${minutes} m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${pad2(minutes % 60)} m`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

function instant(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** How many Bangkok days `at` is before `now`: 0 today, 1 yesterday. */
function bangkokDaysAgo(at: number, now: number): number | null {
  const day = bangkokDayStartUtcMs(at);
  const today = bangkokDayStartUtcMs(now);
  if (day === null || today === null) return null;
  return Math.round((today - day) / DAY_MS);
}

/** How many of the viewer's own days `at` is before `now`. */
function localDaysAgo(at: number, now: number): number {
  const dayOf = (ms: number) => {
    const date = new Date(ms);
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  };
  return Math.round((dayOf(now) - dayOf(at)) / DAY_MS);
}

/**
 * The time of a row or a message. "Today" and "Yesterday" are Bangkok days;
 * the clock time is the viewer's, as every kit timestamp. Each short form
 * shows only where it holds in both: a bare time when the moment is today in
 * Bangkok and for the viewer, "Yesterday" when it is yesterday in both, a
 * bare date when both name the same day. Anywhere else (a viewer outside
 * Bangkok, near midnight) the full date and time show, so "17:30" never reads
 * as today when it was yesterday where the admin sits (review r2, L4).
 */
function whenWords(at: number, now: number, withTime: boolean): string {
  const ago = bangkokDaysAgo(at, now);
  const local = localDaysAgo(at, now);
  const { date, time } = formatDateTimeParts(at);
  if (ago === 0 && local === 0) return time;
  if (withTime) return formatDateTimeLine(at);
  if (ago === 1 && local === 1) return "Yesterday";
  if (
    ago !== null &&
    ago > 1 &&
    date === bangkokDayKey(at, { format: "DD/MM/YYYY" })
  ) {
    return date;
  }
  return formatDateTimeLine(at);
}

/** When the chat last moved: its newest message, else the member's. */
function lastActivity(thread: AdminV2InboxThread): number | null {
  return (
    instant(thread.lastMessage?.at) ??
    instant(thread.lastMessageAt) ??
    instant(thread.lastInboundAt)
  );
}

/** How long the member has waited since their last message, or null. */
function waitedFor(thread: AdminV2InboxThread, now: number): string | null {
  if (!isWaiting(thread)) return null;
  const since = instant(thread.lastInboundAt);
  return since === null ? null : durationWords(now - since);
}

/**
 * The time on a list row: in Waiting, how long the member has waited
 * ("3 h 12 m"); elsewhere "10:30" today, "Yesterday", or the date.
 */
export function rowTime(
  thread: AdminV2InboxThread,
  view: InboxView,
  now: number,
): string {
  if (view === "waiting") {
    const waited = waitedFor(thread, now);
    if (waited !== null) return waited;
  }
  const at = lastActivity(thread);
  return at === null ? "" : whenWords(at, now, false);
}

/** "07:31" today, else "26/10/2026 · 07:31". */
export function messageTime(at: string, now: number): string {
  const ms = instant(at);
  return ms === null ? "" : whenWords(ms, now, true);
}

/**
 * The line under the chat's name: channel, link, topic and alerts, then how
 * long the member has waited (drawn in amber), or how long ago it moved.
 */
export function headerFacts(
  thread: AdminV2InboxThread,
  now: number,
): { facts: string[]; waiting: string | null } {
  const facts = [CHANNEL_LABELS[thread.channel] ?? thread.channel];
  if (isUnlinked(thread)) facts.push("not linked to a member");
  if (thread.topic) facts.push(TOPIC_LABELS[thread.topic] ?? thread.topic);
  if (thread.alertsMuted) facts.push("alerts muted");
  const waited = waitedFor(thread, now);
  if (waited !== null) return { facts, waiting: `waiting ${waited}` };
  const at = lastActivity(thread);
  if (at !== null) facts.push(`${durationWords(now - at)} ago`);
  return { facts, waiting: null };
}

/**
 * When today's pause (`supportBlockedUntil`, the classic page's mute) ends,
 * while it is still on: until then the server refuses the member's in-app
 * messages. The redesign never sets it; it shows one set on the classic page.
 */
export function pausedUntil(
  thread: AdminV2InboxThread,
  now: number,
): string | null {
  const until = thread.supportBlockedUntil;
  const ms = instant(until);
  return until && ms !== null && ms > now ? until : null;
}

/* ---------- The list row's preview ---------- */

/**
 * The newest message under the name: the team's words start "You:", a photo
 * with no words reads "Photo". Empty when the chat has no message yet.
 */
export function previewWords(thread: AdminV2InboxThread): string {
  const last = thread.lastMessage;
  if (!last) return "";
  if (last.kind === "topic") return `Topic picked: ${last.preview}`;
  if (last.kind === "context") return "Attached a record";
  if (last.kind === "self_serve_outcome") return "Used quick answers";
  if (last.kind === "csat_prompt") return "Asked how we did";
  const words = last.preview || (last.hasPhotos ? "Photo" : "");
  if (last.kind === "auto_reply") return `Auto-reply: ${words}`;
  if (last.kind === "system") return words;
  return last.direction === "outbound" ? `You: ${words}` : words;
}

/* ---------- Messages ---------- */

export type MessageLine =
  | {
      kind: "bubble";
      id: string;
      side: "member" | "team";
      who: string;
      at: string;
      text: string;
      /** The photos the server can open (#4273 photos). */
      photos: AdminV2InboxAttachment[];
      /** Every photo id on the message, opened or not. */
      photoIds: string[];
      delivery: "sent" | "sending" | "failed";
    }
  | { kind: "line"; id: string; text: string; at: string }
  | {
      kind: "record";
      id: string;
      who: string;
      at: string;
      title: string;
      detail: string;
    };

function snapshotText(
  snapshot: Record<string, unknown> | null,
  key: string,
): string | null {
  const value = snapshot?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * The quick answers the app sends when a member taps one (`auto_reply` with
 * these codes, support-auto-reply.ts). The owner wants them as plain lines.
 */
const QUICK_ANSWER_CODES = new Set(["status_answer", "coupon_help"]);

/**
 * One message as the boards draw it. Member and team words are bubbles; the
 * member's own steps (a topic, quick answers, an attached record) are plain
 * lines with their time. The record's amount is not drawn: the server stores
 * `amount_minor` as null (support-chat-context.service.ts).
 */
export function messageLine(
  message: AdminV2InboxMessage,
  memberLabel: string,
): MessageLine {
  const base = { id: message.id, at: message.createdAt };
  const kind = message.kind ?? "text";
  if (kind === "topic") {
    const topic = message.topic ? TOPIC_LABELS[message.topic] : null;
    return {
      ...base,
      kind: "line",
      text: `Topic picked: ${topic ?? message.body}`,
    };
  }
  if (kind === "self_serve_outcome") {
    return {
      ...base,
      kind: "line",
      text:
        message.outcome === "helped"
          ? "Quick answers helped"
          : "Quick answers did not help",
    };
  }
  if (
    kind === "auto_reply" &&
    message.systemCode &&
    QUICK_ANSWER_CODES.has(message.systemCode)
  ) {
    return { ...base, kind: "line", text: "Clicked quick answer" };
  }
  if (kind === "system") {
    if (message.systemCode === "closed") {
      return { ...base, kind: "line", text: "Chat closed" };
    }
    return { ...base, kind: "line", text: message.body || "Update" };
  }
  if (kind === "csat_prompt") {
    return { ...base, kind: "line", text: "Asked how we did" };
  }
  if (kind === "context" && message.context) {
    const snapshot = message.context.snapshot;
    const type = message.context.type;
    const detail = [
      snapshotText(snapshot, "shop_name"),
      sentenceCase(snapshotText(snapshot, "source_status")) || null,
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      ...base,
      kind: "record",
      who: `${memberLabel} attached ${RECORD_NOUNS[type] ?? "a record"}`,
      title: RECORD_TITLES[type] ?? "Record",
      detail,
    };
  }
  const team = message.direction === "outbound";
  const who = team
    ? kind === "auto_reply"
      ? "Auto-reply"
      : (message.senderDisplayName ?? "GoGoCash Support")
    : memberLabel;
  return {
    ...base,
    kind: "bubble",
    side: team ? "team" : "member",
    who,
    text: message.body,
    photos: Array.isArray(message.attachments) ? message.attachments : [],
    photoIds: Array.isArray(message.attachmentIds) ? message.attachmentIds : [],
    delivery:
      team && message.deliveryState === "failed"
        ? "failed"
        : team && message.deliveryState === "pending"
          ? "sending"
          : "sent",
  };
}

/* ---------- The member card ---------- */

/**
 * "Approved · 20/10/2026", or null when the member has no conversion. A day,
 * not a timestamp, so it is the Bangkok day in every viewer's zone.
 */
export function lastConversionWords(
  snapshot: AdminV2InboxSnapshot | null | undefined,
): string | null {
  const last = snapshot?.lastConversion;
  if (!last) return null;
  const status = sentenceCase(last.status);
  const at = instant(last.at);
  const day = at === null ? null : bangkokDayKey(at, { format: "DD/MM/YYYY" });
  return [status, day].filter(Boolean).join(" · ") || null;
}

/* ---------- The reply box ---------- */

export function composerPlaceholder(channel: SupportChannel): string {
  if (channel === "line_oa") {
    return "Each LINE reply counts as a paid LINE message. Reply on LINE as GoGoCash…";
  }
  if (channel === "messenger") return "Reply on Messenger as GoGoCash…";
  return "Reply in the app as GoGoCash Support…";
}

/** A reply the server takes: 1 to 5000 characters once trimmed. */
export function replyProblem(text: string): string | null {
  if (text.trim().length > SUPPORT_STAFF_TEXT_MAX) {
    return `Up to ${SUPPORT_STAFF_TEXT_MAX} characters.`;
  }
  return null;
}

/**
 * One key per reply (the API's `client_request_id`, a UUID v4), kept on a
 * retry of the same words so the same reply never sends twice.
 */
function newRequestId(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function")
    return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  cryptoApi.getRandomValues(bytes);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The last reply tried: its words and its key. `messageId` is set while the
 * server still says "sending" (a duplicate of a claim in flight): the key is
 * kept until that message shows as sent, so if it fails instead, Try again
 * reuses the claim and its LINE retry key (review r2, L1).
 */
export type ReplyAttempt = {
  text: string;
  requestId: string;
  messageId?: string;
};

/**
 * The key for sending `text`: the last attempt's key when the words are the
 * same (the server then retries a failed row or answers the duplicate), a
 * new one when they changed.
 */
export function requestIdFor(
  text: string,
  last: ReplyAttempt | null,
  make: () => string = newRequestId,
): string {
  return last && last.text.trim() === text.trim() ? last.requestId : make();
}

/* ---------- Outcomes ---------- */

export type WriteOutcome =
  { kind: "refused"; words: string } | { kind: "unknown"; words: string };

function statusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const status =
    (error as { response?: { status?: unknown } }).response?.status ??
    (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

/** A 403: trying again cannot change the server's answer. */
export function isRefusal(error: unknown): boolean {
  return statusOf(error) === 403;
}

/**
 * A 403 or a 404 on a chat: the server no longer shows it to this admin (the
 * permission went, or the chat left their markets). Its messages and member
 * card leave the screen, and it is not polled (review r5, L5).
 */
export function isWithheld(error: unknown): boolean {
  const status = statusOf(error);
  return status === 403 || status === 404;
}

const NO_CLEAR_ANSWER =
  "No clear answer came back, so this may have been saved. The chat was read again.";

/**
 * A 4xx is the server's answer: nothing was saved, and its words say why. A
 * timeout, a network failure or a 5xx has no clear answer: the change may
 * have been saved, so the page reads the chat again before anything else.
 */
export function writeOutcome(error: unknown): WriteOutcome {
  const status = statusOf(error);
  if (status !== undefined && status >= 400 && status < 500) {
    return {
      kind: "refused",
      words: getApiErrorMessage(error, "The server refused this change."),
    };
  }
  return { kind: "unknown", words: NO_CLEAR_ANSWER };
}

/**
 * A search that ran past the server's 5 s cap: a 503 with the contract's
 * words. It is the search's answer, so the page keeps it and stops polling.
 * Any other 503 (the admin proxy's own, an edge's) is a fault that may clear
 * (review r4, L1).
 */
export function isSearchTimeout(error: unknown, search: string): boolean {
  return (
    Boolean(search) &&
    statusOf(error) === 503 &&
    getApiErrorMessage(error, "") === ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE
  );
}

/**
 * The search's own answer: the server refused its words (400) or ran past
 * its time cap. The list column says so and the admin changes the words;
 * any other failure is board 1L, with Try again.
 */
export function isSearchProblem(error: unknown, search: string): boolean {
  return statusOf(error) === 400
    ? Boolean(search)
    : isSearchTimeout(error, search);
}

/* ---------- Server gates ---------- */

/**
 * Notes for admins and member photos are later #4273 slices: #5295 shipped
 * the list fields, the flags, block and search only. Until each lands it
 * lives only on the admin mock; on a real API (`NEXT_PUBLIC_API_URL` set) the
 * page never asks for it and greys it "Waiting on the server". Once a slice
 * is live, a one-line admin PR makes its gate true.
 */
export function notesReady(): boolean {
  return !isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL);
}

export function photosReady(): boolean {
  return !isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL);
}
