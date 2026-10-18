import {
  toSupportMessageFailureCode,
  type SupportMessageFailureCode,
} from "@gogocash/analytics-schema";
import {
  SUPPORT_CHAT_SYSTEM_CODES,
  SUPPORT_CONTEXT_TYPES,
  SUPPORT_MESSAGE_KINDS,
  SUPPORT_SELF_SERVE_OUTCOMES,
  SUPPORT_TOPICS,
  type SupportChatContextSnapshot,
  type SupportChatHome,
  type SupportChatHours,
  type SupportChatMemberMessage,
  type SupportChatMessagesPage,
  type SupportChatSendResult,
  type SupportContextType,
  type SupportSelfServeOutcome,
  type SupportTopic,
} from "@gogocash/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import { ApiError, type MobileApiRequestOptions } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  classifyChatResourceError,
  feedLocale,
  useChatMemberSession,
} from "@mobile/chat/campaignUpdatesResource";
import { SUPPORT_CHAT_QUERY_ROOT } from "@mobile/chat/chatQueryKeys";
import {
  trackSupportMessageFailed,
  trackSupportMessageSent,
} from "@mobile/chat/supportChatTelemetry";
import { parseSupportChatSummary } from "@mobile/chat/supportChatSummaryResource";
import { useRefetchOnLiveResume } from "@mobile/hooks/useRefetchOnLiveResume";
import { useActiveLocale } from "@mobile/i18n/useCopy";
import { secureRandomUUID } from "@mobile/security/secureRandomId";

/*
 * The member's own support thread at `/wallet/support` (in-app support chat
 * plan §5.3, §6.1, §10.4; S12, against the S10 API).
 *
 * - Every response is untrusted: parsed field by field, a malformed message is
 *   dropped, a malformed page is an error. Nothing is persisted: the thread,
 *   the outbox and the draft live in memory for this screen only (T13).
 * - Polling ladder while the thread is focused and the app is visible: 4s for
 *   60s after a send or an incoming message, then 10s, then 30s after 5 idle
 *   minutes. It stops when the screen is unfocused or the app backgrounds.
 * - Sending is optimistic and idempotent: each message gets one UUIDv4
 *   `client_message_id` and every retry reuses it, so the server answers a
 *   replay with the same message instead of a duplicate.
 * - The outbox sends strictly in order, one at a time. A network failure keeps
 *   the message queued ("sending") and stops the run; the next successful poll
 *   sends the queue again. Any other failure marks the message failed for the
 *   member to retry or delete; one that would refuse the next message too
 *   (429, 5xx, a paused account, an unknown refusal) also holds every message
 *   behind it until the member does, so a later poll never sends past it.
 * - A send that gets no answer (React Native sets no socket timeouts, so a
 *   half-open connection can hang for good) is aborted after
 *   `SUPPORT_SEND_TIMEOUT_MS` and marked failed (`NETWORK_ERROR`, text kept,
 *   Retry reuses its key); the queue moves on. A poll waits for a send in
 *   flight at most `SUPPORT_POLL_FLUSH_WAIT_MS`, so replies keep arriving.
 */

const SUPPORT_CHAT_HOME_ENDPOINT = "/support/chat";
const SUPPORT_CHAT_MESSAGES_ENDPOINT = "/support/chat/messages";
const SUPPORT_CHAT_READ_ENDPOINT = "/support/chat/read";

/** Newest messages loaded on open, and re-read to refresh "Seen" marks. */
const SUPPORT_CHAT_HEAD_LIMIT = 30;
/** One poll reads at most this many newer messages; a full page polls again at once. */
const SUPPORT_CHAT_AFTER_LIMIT = 50;
/** A send with no answer by then is aborted and offered for Retry. */
const SUPPORT_SEND_TIMEOUT_MS = 20_000;
/**
 * A poll lets a send in flight answer first (so its own message does not show
 * twice), but waits no longer than this: a hung send must not stop replies.
 */
const SUPPORT_POLL_FLUSH_WAIT_MS = 3_000;

// ── Parsing ──────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function oneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (list as readonly string[]).includes(value);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function parseHours(value: unknown): SupportChatHours | null {
  if (!isRecord(value)) return null;
  const { open_now: openNow, next_open_at: nextOpenAt, label } = value;
  if (typeof openNow !== "boolean" || !nonEmptyString(label)) return null;
  if (nextOpenAt !== null && !isIsoDate(nextOpenAt)) return null;
  return { open_now: openNow, next_open_at: nextOpenAt, label };
}

/** `GET /support/chat`. Unknown topics are dropped; malformed hours show no hours. */
export function parseSupportChatHome(payload: unknown): SupportChatHome | null {
  if (!isRecord(payload)) return null;
  const summary = parseSupportChatSummary(payload);
  if (!summary) return null;
  const topics: SupportTopic[] = [];
  if (Array.isArray(payload.topics)) {
    for (const topic of payload.topics) {
      if (oneOf(SUPPORT_TOPICS, topic) && !topics.includes(topic)) topics.push(topic);
    }
  }
  return {
    thread: summary.thread,
    topics,
    support_hours: parseHours(payload.support_hours),
    attachments_enabled: payload.attachments_enabled === true,
  };
}

function parseSnapshot(value: unknown): SupportChatContextSnapshot | null {
  if (!isRecord(value)) return null;
  const amount = value.amount_minor;
  return {
    shop_name: stringOrNull(value.shop_name),
    source_status: stringOrNull(value.source_status),
    amount_minor: typeof amount === "number" && Number.isSafeInteger(amount) ? amount : null,
    currency: stringOrNull(value.currency),
    occurred_at: isIsoDate(value.occurred_at) ? value.occurred_at : null,
  };
}

export function parseSupportChatMessage(raw: unknown): SupportChatMemberMessage | null {
  if (!isRecord(raw)) return null;
  const { id, author, kind, created_at: createdAt, delivery } = raw;
  if (!nonEmptyString(id)) return null;
  if (author !== "me" && author !== "support" && author !== "system") return null;
  if (!oneOf(SUPPORT_MESSAGE_KINDS, kind)) return null;
  if (!isIsoDate(createdAt)) return null;
  if (delivery !== "sent" && delivery !== "seen") return null;
  const message: SupportChatMemberMessage = {
    id,
    author,
    kind,
    created_at: createdAt,
    delivery,
  };
  if (raw.body !== undefined) {
    if (typeof raw.body !== "string") return null;
    message.body = raw.body;
  }
  if (oneOf(SUPPORT_CHAT_SYSTEM_CODES, raw.system_code)) message.system_code = raw.system_code;
  if (oneOf(SUPPORT_TOPICS, raw.topic)) message.topic = raw.topic;
  if (oneOf(SUPPORT_SELF_SERVE_OUTCOMES, raw.outcome)) message.outcome = raw.outcome;
  if (isRecord(raw.context)) {
    const { type, ref_id: refId } = raw.context;
    if (oneOf(SUPPORT_CONTEXT_TYPES, type) && nonEmptyString(refId)) {
      message.context = { type, ref_id: refId, snapshot: parseSnapshot(raw.context.snapshot) };
    }
  }
  return message;
}

/** `GET /support/chat/messages`: oldest first. Malformed items are dropped. */
export function parseSupportChatMessagesPage(payload: unknown): SupportChatMessagesPage | null {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return null;
  const { next_before: nextBefore, latest } = payload;
  if (nextBefore !== null && !nonEmptyString(nextBefore)) return null;
  if (latest !== null && !nonEmptyString(latest)) return null;
  const items: SupportChatMemberMessage[] = [];
  for (const raw of payload.items) {
    const message = parseSupportChatMessage(raw);
    if (message) items.push(message);
  }
  return { items, next_before: nextBefore, latest };
}

export function parseSupportChatSendResult(payload: unknown): SupportChatSendResult | null {
  if (!isRecord(payload)) return null;
  const message = parseSupportChatMessage(payload.message);
  const summary = parseSupportChatSummary(payload);
  if (!message || !summary?.thread) return null;
  return { message, thread: summary.thread };
}

// ── Paths ────────────────────────────────────────────────────────────────

export function supportChatHomePath(locale: string): string {
  return `${SUPPORT_CHAT_HOME_ENDPOINT}?locale=${feedLocale(locale)}`;
}

export function supportChatMessagesPath({
  after,
  before,
  limit,
  locale,
}: {
  readonly after?: string | null;
  readonly before?: string | null;
  readonly limit: number;
  readonly locale: string;
}): string {
  const query = [`locale=${feedLocale(locale)}`, `limit=${limit}`];
  // Never both: the API refuses that with CURSOR_CONFLICT.
  if (after) query.push(`after=${encodeURIComponent(after)}`);
  else if (before) query.push(`before=${encodeURIComponent(before)}`);
  return `${SUPPORT_CHAT_MESSAGES_ENDPOINT}?${query.join("&")}`;
}

// ── Polling ladder ───────────────────────────────────────────────────────

const POLL_FAST_MS = 4_000;
const POLL_MEDIUM_MS = 10_000;
const POLL_SLOW_MS = 30_000;
const POLL_FAST_WINDOW_MS = 60_000;
const POLL_IDLE_AFTER_MS = 5 * 60_000;

/**
 * The next poll delay (plan §6.1): 4s for 60s after the last activity (open,
 * send, incoming message), then 10s, then 30s after 5 idle minutes. `false`
 * while the thread is not focused or the app is not visible: no polling.
 */
export function supportChatPollIntervalMs(idleMs: number, live: boolean): number | false {
  if (!live) return false;
  const idle = Number.isFinite(idleMs) && idleMs > 0 ? idleMs : 0;
  if (idle < POLL_FAST_WINDOW_MS) return POLL_FAST_MS;
  if (idle < POLL_IDLE_AFTER_MS) return POLL_MEDIUM_MS;
  return POLL_SLOW_MS;
}

// ── Timeline ─────────────────────────────────────────────────────────────

/** Both copies came through `parseSupportChatMessage`, so equal content serializes equally. */
function sameSupportMessage(a: SupportChatMemberMessage, b: SupportChatMemberMessage): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Oldest first, each server message once (a later copy replaces an earlier
 * one). A copy identical to the one on screen keeps the existing object, and
 * a page that changes nothing returns `existing` itself: `after` polls repeat
 * the messages just behind their cursor, and a repeat must not re-render.
 */
export function mergeSupportMessages(
  existing: readonly SupportChatMemberMessage[],
  incoming: readonly SupportChatMemberMessage[],
): SupportChatMemberMessage[] {
  if (incoming.length === 0) return existing as SupportChatMemberMessage[];
  const byId = new Map<string, SupportChatMemberMessage>();
  for (const message of existing) byId.set(message.id, message);
  let changed = false;
  for (const message of incoming) {
    const current = byId.get(message.id);
    if (current && sameSupportMessage(current, message)) continue;
    byId.set(message.id, message);
    changed = true;
  }
  if (!changed) return existing as SupportChatMemberMessage[];
  return [...byId.values()].sort((a, b) => {
    const delta = Date.parse(a.created_at) - Date.parse(b.created_at);
    if (delta !== 0) return delta;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export type SupportThreadTimeline = {
  readonly items: readonly SupportChatMemberMessage[];
  /** Cursor for the next older page; null when the oldest is loaded. */
  readonly nextBefore: string | null;
  /** Cursor of the newest message seen; polls read what is newer. */
  readonly latest: string | null;
  readonly loaded: boolean;
};

export const EMPTY_SUPPORT_TIMELINE: SupportThreadTimeline = {
  items: [],
  nextBefore: null,
  latest: null,
  loaded: false,
};

export type SupportPageMode = "head" | "after" | "before";

/**
 * Folds one messages page into the timeline.
 * - `head` (no cursor): the newest page. The first one sets both cursors; a
 *   later one only refreshes delivery marks, and moves `latest` only when it
 *   overlaps what is already loaded, so a burst of more than a page of new
 *   messages is still read in full by the next `after` poll.
 * - `after`: newer messages; `latest` follows the server.
 * - `before`: an older page; only `nextBefore` moves.
 */
export function applySupportMessagesPage(
  timeline: SupportThreadTimeline,
  page: SupportChatMessagesPage,
  mode: SupportPageMode,
): SupportThreadTimeline {
  const items = mergeSupportMessages(timeline.items, page.items);
  if (mode === "before") return { ...timeline, items, nextBefore: page.next_before };
  if (mode === "after") return { ...timeline, items, latest: page.latest ?? timeline.latest };
  if (!timeline.loaded) {
    return { items, nextBefore: page.next_before, latest: page.latest, loaded: true };
  }
  const known = new Set(timeline.items.map((message) => message.id));
  const overlaps =
    timeline.items.length === 0 || page.items.some((message) => known.has(message.id));
  return {
    ...timeline,
    items,
    latest: overlaps ? (page.latest ?? timeline.latest) : timeline.latest,
  };
}

/**
 * After an `after` poll sent with `cursor`: true when the page held a full
 * page of messages the timeline did not have and the cursor moved, so more
 * are likely waiting. The API's repeats from just behind the cursor never
 * count: 50+ messages inside that window would otherwise hold polling at the
 * fastest rung for good.
 */
export function supportAfterPageFull(
  timeline: SupportThreadTimeline,
  page: SupportChatMessagesPage,
  cursor: string | null,
): boolean {
  if (page.latest === null || page.latest === cursor) return false;
  const known = new Set(timeline.items.map((message) => message.id));
  let fresh = 0;
  for (const message of page.items) if (!known.has(message.id)) fresh += 1;
  return fresh >= SUPPORT_CHAT_AFTER_LIMIT;
}

/** Newest message not written by the member, or null. */
export function newestIncomingMessageId(
  items: readonly SupportChatMemberMessage[],
): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const message = items[index];
    if (message && message.author !== "me") return message.id;
  }
  return null;
}

/**
 * A head refresh is due when one of the member's own recent messages still
 * reads "sent" (only a head page carries fresh "Seen" marks), at most once per
 * `SEEN_REFRESH_MS`. `after` polls stay the cheap default.
 */
const SEEN_REFRESH_MS = 30_000;

export function supportHeadRefreshDue(
  items: readonly SupportChatMemberMessage[],
  lastHeadAt: number,
  now: number,
): boolean {
  if (!(now - lastHeadAt >= SEEN_REFRESH_MS)) return false;
  const recent = items.slice(-SUPPORT_CHAT_HEAD_LIMIT);
  return recent.some((message) => message.author === "me" && message.delivery === "sent");
}

// ── Outbox ───────────────────────────────────────────────────────────────

export type SupportOutboxPayload =
  | { readonly kind: "text"; readonly body: string }
  | { readonly kind: "topic"; readonly topic: SupportTopic }
  | {
      readonly kind: "context";
      readonly context: { readonly type: SupportContextType; readonly ref_id: string };
    }
  | { readonly kind: "self_serve_outcome"; readonly outcome: SupportSelfServeOutcome };

export type SupportOutboxEntry = {
  /** UUIDv4, generated once and reused by every retry (idempotency key). */
  readonly clientMessageId: string;
  readonly payload: SupportOutboxPayload;
  /**
   * `queued` and `sending` both render as sending, except a `queued` one held
   * behind a failure that stops the queue (it reads "Waiting to send");
   * `failed` offers Retry / Delete.
   */
  readonly status: "queued" | "sending" | "failed";
  /** Send attempts so far; a later attempt is a retry (same key). */
  readonly attempts: number;
  /** Local time it was written, for its place and clock in the thread. */
  readonly createdAt: number;
  readonly errorCode: SupportMessageFailureCode | null;
};

export type SupportOutboxAction =
  | {
      readonly type: "enqueue";
      readonly clientMessageId: string;
      readonly payload: SupportOutboxPayload;
      readonly now: number;
    }
  | { readonly type: "sending"; readonly clientMessageId: string }
  | { readonly type: "sent"; readonly clientMessageId: string }
  | { readonly type: "requeue"; readonly clientMessageId: string }
  | {
      readonly type: "failed";
      readonly clientMessageId: string;
      readonly code: SupportMessageFailureCode;
    }
  | { readonly type: "retry"; readonly clientMessageId: string }
  | { readonly type: "discard"; readonly clientMessageId: string };

/** Insertion order is send order. Pure: every action returns a new list. */
export function supportOutboxReducer(
  outbox: readonly SupportOutboxEntry[],
  action: SupportOutboxAction,
): readonly SupportOutboxEntry[] {
  const update = (patch: (entry: SupportOutboxEntry) => SupportOutboxEntry) =>
    outbox.map((entry) =>
      entry.clientMessageId === action.clientMessageId ? patch(entry) : entry,
    );
  switch (action.type) {
    case "enqueue":
      if (outbox.some((entry) => entry.clientMessageId === action.clientMessageId)) {
        return outbox;
      }
      return [
        ...outbox,
        {
          clientMessageId: action.clientMessageId,
          payload: action.payload,
          status: "queued",
          attempts: 0,
          createdAt: action.now,
          errorCode: null,
        },
      ];
    case "sending":
      return update((entry) => ({
        ...entry,
        status: "sending",
        attempts: entry.attempts + 1,
        errorCode: null,
      }));
    case "requeue":
      return update((entry) => ({ ...entry, status: "queued" }));
    case "failed":
      return update((entry) => ({ ...entry, status: "failed", errorCode: action.code }));
    case "retry":
      return update((entry) =>
        entry.status === "failed" ? { ...entry, status: "queued", errorCode: null } : entry,
      );
    case "sent":
    case "discard":
      return outbox.filter((entry) => entry.clientMessageId !== action.clientMessageId);
  }
}

/**
 * Refusals that would refuse the next message too (too fast, a server fault, a
 * paused account, an unknown refusal): the rest of the queue waits behind the
 * failed message until the member retries or deletes it, so nothing is sent
 * out of order and no request is spent per queued message.
 */
const SUPPORT_QUEUE_STOP_CODES: ReadonlySet<SupportMessageFailureCode> = new Set([
  "RATE_LIMITED",
  "SERVER_ERROR",
  "SUPPORT_CHAT_PAUSED",
  "UNKNOWN_ERROR",
]);

/** A failed message whose refusal holds every message after it. */
export function supportEntryStopsQueue(entry: SupportOutboxEntry): boolean {
  return entry.status === "failed" && entry.errorCode !== null && SUPPORT_QUEUE_STOP_CODES.has(entry.errorCode);
}

/**
 * The next message to send: the first queued one. A failed message waits for
 * Retry; one whose failure stops the queue holds every message after it too.
 */
export function nextQueuedSupportMessage(
  outbox: readonly SupportOutboxEntry[],
): SupportOutboxEntry | null {
  for (const entry of outbox) {
    if (entry.status === "queued") return entry;
    if (supportEntryStopsQueue(entry)) return null;
  }
  return null;
}

/**
 * The POST body: an allowlist per kind, so nothing but the DTO's own fields
 * (and never an attachment) leaves the app.
 */
export function supportSendBody(entry: SupportOutboxEntry): Record<string, unknown> {
  const { payload } = entry;
  const base = { client_message_id: entry.clientMessageId, kind: payload.kind };
  switch (payload.kind) {
    case "text":
      return { ...base, body: payload.body };
    case "topic":
      return { ...base, topic: payload.topic };
    case "context":
      return { ...base, context: { type: payload.context.type, ref_id: payload.context.ref_id } };
    case "self_serve_outcome":
      return { ...base, outcome: payload.outcome };
  }
}

export type SupportSendFailure =
  /** No connection: keep it queued and send it when the connection is back. */
  | { readonly kind: "offline" }
  /** The API switched support chat off (404): leave the thread. */
  | { readonly kind: "disabled" }
  /**
   * Show "Not sent · Tap to retry"; `stop` pauses the rest of the queue until
   * that message is retried or deleted (see `nextQueuedSupportMessage`).
   */
  | { readonly kind: "failed"; readonly code: SupportMessageFailureCode; readonly stop: boolean };

function failedSend(code: SupportMessageFailureCode): SupportSendFailure {
  return { kind: "failed", code, stop: SUPPORT_QUEUE_STOP_CODES.has(code) };
}

export function classifySupportSendError(error: unknown): SupportSendFailure {
  if (!(error instanceof ApiError)) return failedSend("UNKNOWN_ERROR");
  if (error.status === 0 || error.code === "NETWORK_ERROR") return { kind: "offline" };
  if (error.status === 404 && (error.code === undefined || error.code === "SUPPORT_CHAT_DISABLED")) {
    return { kind: "disabled" };
  }
  if (error.status === 429) return failedSend("RATE_LIMITED");
  if (error.status >= 500) return failedSend("SERVER_ERROR");
  // A paused account refuses every message, and an unknown refusal may too.
  return failedSend(toSupportMessageFailureCode(error.code));
}

// ── Query keys ───────────────────────────────────────────────────────────

function supportChatHomeQueryKey(scope: string, apiUrl: string, locale: string) {
  return [SUPPORT_CHAT_QUERY_ROOT, scope, "home", apiUrl, locale] as const;
}

function supportChatThreadQueryKey(scope: string, apiUrl: string, locale: string) {
  return [SUPPORT_CHAT_QUERY_ROOT, scope, "thread", apiUrl, locale] as const;
}

// ── Hook ─────────────────────────────────────────────────────────────────

type ChatClient = {
  get(path: string, requestOptions?: MobileApiRequestOptions): Promise<unknown>;
  post(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<unknown>;
};

async function requireChatClient(apiUrl: string): Promise<ChatClient> {
  const client = await getSharedMobileApiClient(apiUrl);
  if (!client) throw new Error("SESSION_STORE_UNAVAILABLE");
  return client;
}

class MalformedSupportPayloadError extends Error {
  constructor() {
    super("The response did not match the expected shape.");
    this.name = "MalformedSupportPayloadError";
  }
}

class SupportSendTimeoutError extends Error {
  constructor() {
    super("The send got no answer in time.");
    this.name = "SupportSendTimeoutError";
  }
}

/**
 * Runs one send attempt with a deadline: after `ms` the request is aborted
 * and this rejects with `SupportSendTimeoutError`, whether or not the
 * transport honours the abort.
 */
async function withSendDeadline<T>(ms: number, attempt: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new SupportSendTimeoutError());
    }, ms);
  });
  const work = attempt(controller.signal);
  // Once the deadline wins, a late rejection (the abort itself) is expected.
  work.catch(() => undefined);
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Resolves when `work` settles or after `ms`, whichever is first. Never rejects. */
async function settledOrAfter(work: Promise<unknown> | null, ms: number): Promise<void> {
  if (!work) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      work.then(
        () => undefined,
        () => undefined,
      ),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export type SupportThreadStatus = "off" | "loading" | "disabled" | "offline" | "error" | "ready";

export type SupportChatThread = {
  readonly status: SupportThreadStatus;
  /** Topics, hours and the member's thread state; null until loaded (or on a failed read). */
  readonly home: SupportChatHome | null;
  readonly items: readonly SupportChatMemberMessage[];
  readonly outbox: readonly SupportOutboxEntry[];
  /** The last request found no connection; queued messages send when it is back. */
  readonly offline: boolean;
  /** The server's unread count when the thread opened (for "Unread messages below"). */
  readonly unreadAtOpen: number | null;
  /** Server ids of messages this screen sent: already on screen, so they do not animate in again. */
  readonly sentIds: ReadonlySet<string>;
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
  readonly loadOlderFailed: boolean;
  readonly loadOlder: () => Promise<void>;
  readonly send: (payload: SupportOutboxPayload) => void;
  readonly retry: (clientMessageId: string) => void;
  readonly discard: (clientMessageId: string) => void;
  readonly reload: () => Promise<void>;
};

type PollResult = { readonly mode: SupportPageMode; readonly at: number };

/**
 * State and actions for the thread screen. `live` is true only while the
 * screen is focused and the app is visible: polling, read marking and the
 * resume refetch all stop without it.
 */
export function useSupportChatThread({
  enabled,
  live,
}: {
  readonly enabled: boolean;
  readonly live: boolean;
}): SupportChatThread {
  const session = useChatMemberSession();
  const locale = feedLocale(useActiveLocale());
  const queryClient = useQueryClient();
  const active = enabled && session.active;
  const { apiUrl, identity, scope } = session;
  const expectedSessionIdentity = identity ?? undefined;

  const [, rerender] = useReducer((count: number) => count + 1, 0);
  const timelineRef = useRef<SupportThreadTimeline>(EMPTY_SUPPORT_TIMELINE);
  const outboxRef = useRef<readonly SupportOutboxEntry[]>([]);
  const lastActivityRef = useRef(Date.now());
  const lastHeadAtRef = useRef(0);
  const flushRef = useRef<Promise<void> | null>(null);
  const sentIdsRef = useRef<Set<string>>(new Set());
  const [offline, setOffline] = useState(false);
  const [disabledBySend, setDisabledBySend] = useState(false);
  const [olderState, setOlderState] = useState<"idle" | "loading" | "failed">("idle");
  const [unreadAtOpen, setUnreadAtOpen] = useState<number | null>(null);

  const setTimeline = useCallback((next: SupportThreadTimeline) => {
    if (next === timelineRef.current) return;
    timelineRef.current = next;
    rerender();
  }, []);
  const dispatchOutbox = useCallback((action: SupportOutboxAction) => {
    const next = supportOutboxReducer(outboxRef.current, action);
    if (next === outboxRef.current) return;
    outboxRef.current = next;
    rerender();
  }, []);

  const homeKey = useMemo(
    () => supportChatHomeQueryKey(scope, apiUrl, locale),
    [apiUrl, locale, scope],
  );
  const homeQuery = useQuery<SupportChatHome, Error>({
    enabled: active,
    queryFn: async () => {
      const client = await requireChatClient(apiUrl);
      const parsed = parseSupportChatHome(
        await client.get(supportChatHomePath(locale), { expectedSessionIdentity }),
      );
      if (!parsed) throw new MalformedSupportPayloadError();
      return parsed;
    },
    queryKey: homeKey,
    // The screen owns its data: every open reads the server, nothing outlives it.
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: 0,
  });

  const pollQuery = useQuery<PollResult, Error>({
    enabled: active,
    queryFn: async () => {
      // A send in flight answers first (its message must not show twice),
      // but a send that hangs holds the poll back only briefly.
      await settledOrAfter(flushRef.current, SUPPORT_POLL_FLUSH_WAIT_MS);
      const client = await requireChatClient(apiUrl);
      const before = timelineRef.current;
      const now = Date.now();
      const mode: SupportPageMode =
        !before.loaded || !before.latest || supportHeadRefreshDue(before.items, lastHeadAtRef.current, now)
          ? "head"
          : "after";
      const path =
        mode === "head"
          ? supportChatMessagesPath({ limit: SUPPORT_CHAT_HEAD_LIMIT, locale })
          : supportChatMessagesPath({ after: before.latest, limit: SUPPORT_CHAT_AFTER_LIMIT, locale });
      const page = parseSupportChatMessagesPage(await client.get(path, { expectedSessionIdentity }));
      if (!page) throw new MalformedSupportPayloadError();
      if (mode === "head") lastHeadAtRef.current = now;
      const current = timelineRef.current;
      const incomingBefore = newestIncomingMessageId(current.items);
      const moreWaiting = mode === "after" && supportAfterPageFull(current, page, before.latest);
      setTimeline(applySupportMessagesPage(current, page, mode));
      const incomingAfter = newestIncomingMessageId(timelineRef.current.items);
      if (before.loaded && incomingAfter !== incomingBefore) {
        lastActivityRef.current = Date.now();
        // A reply can move the thread (waiting for you, closed): re-read it.
        void queryClient.invalidateQueries({ queryKey: homeKey });
      }
      if (moreWaiting) {
        // More are waiting: read on at the fastest rung.
        lastActivityRef.current = Date.now();
      }
      return { mode, at: now };
    },
    queryKey: supportChatThreadQueryKey(scope, apiUrl, locale),
    refetchInterval: () =>
      active ? supportChatPollIntervalMs(Date.now() - lastActivityRef.current, live) : false,
    refetchIntervalInBackground: false,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: 0,
  });
  useRefetchOnLiveResume(homeQuery, active && live);
  useRefetchOnLiveResume(pollQuery, active && live);

  const flush = useCallback(async (): Promise<void> => {
    if (flushRef.current) return flushRef.current;
    let sentAny = false;
    const run = (async () => {
      for (;;) {
        const entry = nextQueuedSupportMessage(outboxRef.current);
        if (!entry) return;
        const isRetry = entry.attempts > 0;
        dispatchOutbox({ type: "sending", clientMessageId: entry.clientMessageId });
        try {
          const result = parseSupportChatSendResult(
            await withSendDeadline(SUPPORT_SEND_TIMEOUT_MS, async (signal) => {
              const client = await requireChatClient(apiUrl);
              return client.post(SUPPORT_CHAT_MESSAGES_ENDPOINT, supportSendBody(entry), undefined, {
                expectedSessionIdentity,
                signal,
              });
            }),
          );
          // A success we cannot read is retried with the same key (a replay).
          if (!result) throw new MalformedSupportPayloadError();
          sentAny = true;
          sentIdsRef.current.add(result.message.id);
          lastActivityRef.current = Date.now();
          setOffline(false);
          setTimeline({
            ...timelineRef.current,
            items: mergeSupportMessages(timelineRef.current.items, [result.message]),
          });
          dispatchOutbox({ type: "sent", clientMessageId: entry.clientMessageId });
          queryClient.setQueryData<SupportChatHome>(homeKey, (home) =>
            home ? { ...home, thread: result.thread } : home,
          );
          trackSupportMessageSent({ payload: entry.payload, isRetry });
        } catch (error) {
          if (error instanceof SupportSendTimeoutError) {
            // No answer: offered for Retry under the same key (a replay if it
            // did land), and the rest of the queue goes on without it.
            dispatchOutbox({
              type: "failed",
              clientMessageId: entry.clientMessageId,
              code: "NETWORK_ERROR",
            });
            trackSupportMessageFailed("NETWORK_ERROR");
            continue;
          }
          const failure = classifySupportSendError(error);
          if (failure.kind === "offline") {
            dispatchOutbox({ type: "requeue", clientMessageId: entry.clientMessageId });
            setOffline(true);
            return;
          }
          if (failure.kind === "disabled") {
            dispatchOutbox({ type: "requeue", clientMessageId: entry.clientMessageId });
            setDisabledBySend(true);
            return;
          }
          dispatchOutbox({
            type: "failed",
            clientMessageId: entry.clientMessageId,
            code: failure.code,
          });
          trackSupportMessageFailed(failure.code);
          if (failure.stop) return;
        }
      }
    })();
    const tracked = run.finally(() => {
      flushRef.current = null;
    });
    flushRef.current = tracked;
    await tracked;
    // Pick up the free auto-reply the server wrote with the message.
    if (sentAny) void pollQuery.refetch();
  }, [apiUrl, dispatchOutbox, homeKey, pollQuery.refetch, queryClient, expectedSessionIdentity, setTimeline]);

  const send = useCallback(
    (payload: SupportOutboxPayload) => {
      if (!active) return;
      dispatchOutbox({
        type: "enqueue",
        clientMessageId: secureRandomUUID(),
        payload,
        now: Date.now(),
      });
      lastActivityRef.current = Date.now();
      void flush();
    },
    [active, dispatchOutbox, flush],
  );
  const retry = useCallback(
    (clientMessageId: string) => {
      dispatchOutbox({ type: "retry", clientMessageId });
      void flush();
    },
    [dispatchOutbox, flush],
  );
  const discard = useCallback(
    (clientMessageId: string) => {
      dispatchOutbox({ type: "discard", clientMessageId });
      // Deleting a message that held the queue releases the ones behind it.
      void flush();
    },
    [dispatchOutbox, flush],
  );

  // Connection state follows the polls: a network failure is "offline"; the
  // next good answer clears it and sends whatever waited in the queue.
  const pollFailure = pollQuery.isError ? classifyChatResourceError(pollQuery.error) : null;
  const pollUpdatedAt = pollQuery.dataUpdatedAt;
  useEffect(() => {
    if (pollFailure === "offline") setOffline(true);
  }, [pollFailure, pollQuery.errorUpdatedAt]);
  // Effects below re-run on their triggers only, never on a new `flush`
  // identity: a queue stopped by a lost connection must not resend per render.
  const flushLatestRef = useRef(flush);
  flushLatestRef.current = flush;
  useEffect(() => {
    if (!pollUpdatedAt) return;
    setOffline(false);
    if (nextQueuedSupportMessage(outboxRef.current)) void flushLatestRef.current();
  }, [pollUpdatedAt]);
  useEffect(() => {
    if (active && live && nextQueuedSupportMessage(outboxRef.current)) {
      void flushLatestRef.current();
    }
  }, [active, live]);

  // "Unread messages below": the server's count when this screen opened. A
  // failed home read still opens the thread (status "ready"), so it counts as
  // nothing unread rather than holding back the read cursor below forever.
  const home = homeQuery.data ?? null;
  const homeFailed = homeQuery.isError;
  const timeline = timelineRef.current;
  useEffect(() => {
    if (unreadAtOpen !== null || !timeline.loaded || (!home && !homeFailed)) return;
    setUnreadAtOpen(home?.thread?.unread_count ?? 0);
  }, [home, homeFailed, timeline.loaded, unreadAtOpen]);

  // Read cursor: while the member is looking at the thread, mark read through
  // the newest message whenever a reply arrives that has not been marked.
  const markedIncomingRef = useRef<string | null>(null);
  const markingRef = useRef(false);
  // Bumped when a mark settles, so a reply that arrived meanwhile is marked too.
  const [markTick, bumpMarkTick] = useReducer((count: number) => count + 1, 0);
  const newestIncoming = newestIncomingMessageId(timeline.items);
  const latest = timeline.latest;
  useEffect(() => {
    if (!active || !live || unreadAtOpen === null || !latest || !newestIncoming) return;
    if (markedIncomingRef.current === newestIncoming || markingRef.current) return;
    markingRef.current = true;
    const target = newestIncoming;
    void (async () => {
      try {
        const client = await requireChatClient(apiUrl);
        await client.post(SUPPORT_CHAT_READ_ENDPOINT, { through: latest }, undefined, { expectedSessionIdentity });
        markedIncomingRef.current = target;
        await queryClient.invalidateQueries({
          queryKey: [SUPPORT_CHAT_QUERY_ROOT, scope, "summary"],
        });
      } catch {
        // Left for the next reply or the next open; the badge simply stays.
      } finally {
        markingRef.current = false;
        if (newestIncomingMessageId(timelineRef.current.items) !== target) bumpMarkTick();
      }
    })();
  }, [active, apiUrl, expectedSessionIdentity, latest, live, markTick, newestIncoming, queryClient, scope, unreadAtOpen]);

  const loadOlder = useCallback(async () => {
    const cursor = timelineRef.current.nextBefore;
    if (!active || !cursor || olderState === "loading") return;
    setOlderState("loading");
    try {
      const client = await requireChatClient(apiUrl);
      const page = parseSupportChatMessagesPage(
        await client.get(
          supportChatMessagesPath({ before: cursor, limit: SUPPORT_CHAT_HEAD_LIMIT, locale }),
          { expectedSessionIdentity },
        ),
      );
      if (!page) throw new MalformedSupportPayloadError();
      setTimeline(applySupportMessagesPage(timelineRef.current, page, "before"));
      setOlderState("idle");
    } catch {
      setOlderState("failed");
    }
  }, [active, apiUrl, locale, olderState, expectedSessionIdentity, setTimeline]);

  const reload = useCallback(async () => {
    if (!active) return;
    await Promise.allSettled([homeQuery.refetch(), pollQuery.refetch()]);
  }, [active, homeQuery.refetch, pollQuery.refetch]);

  const homeFailure = homeQuery.isError ? classifyChatResourceError(homeQuery.error) : null;
  let status: SupportThreadStatus;
  if (!enabled) status = "off";
  else if (!session.active) status = session.pending ? "loading" : "off";
  else if (disabledBySend || pollFailure === "disabled" || homeFailure === "disabled") {
    status = "disabled";
  } else if (timeline.loaded && (home || homeQuery.isError)) status = "ready";
  else if (pollQuery.isError && !timeline.loaded) status = pollFailure === "offline" ? "offline" : "error";
  else status = "loading";

  return {
    status,
    home,
    items: timeline.items,
    outbox: outboxRef.current,
    offline,
    unreadAtOpen,
    sentIds: sentIdsRef.current,
    hasOlder: timeline.nextBefore !== null,
    loadingOlder: olderState === "loading",
    loadOlderFailed: olderState === "failed",
    loadOlder,
    send,
    retry,
    discard,
    reload,
  };
}
