import {
  isChatEntryPoint,
  type ChatEntryPoint,
} from "@gogocash/analytics-schema";
import type {
  CampaignUpdateItem,
  CampaignUpdatesSummary,
  HiddenLiveFeatureState,
  MemberThreadState,
  SupportChatThreadSummary,
} from "@gogocash/contracts";

import type { ChatSummaryState } from "@mobile/chat/campaignUpdatesResource";
import { dateLocaleFor } from "@mobile/i18n/dateLocale";
import { findRouteByNativePath } from "@mobile/navigation/routes";
import { WALLET_REPORTING_TIMEZONE } from "@mobile/wallet/transactionDateFilter";

/*
 * The v2 Message module (owner decisions 2026-09-27 and 2026-09-28, in-app
 * support chat plan §10.2 / §10.3): tabs "Messages" | "Promos" | "Activity",
 * the Messages rows, and the "GoGoCash updates" feed. Pure: no React, no
 * network.
 *
 * Product truth: every count and time here comes from the server. A count the
 * server has not given is `null` and renders as nothing, never as 0.
 */

// ── Tabs and the URL ─────────────────────────────────────────────────────

/**
 * Tab order on the control. The ids are the `?tab=` values, which pushes, the
 * support thread's Back and the login round trip already carry
 * (`?tab=messages`).
 */
export const ACTIVITY_HUB_SEGMENTS = ["messages", "promos", "activity"] as const;
export type ActivityHubSegment = (typeof ACTIVITY_HUB_SEGMENTS)[number];

export const ACTIVITY_HUB_TAB_PARAM = "tab";
export const ACTIVITY_HUB_MESSAGES_TAB = "messages";

export const WALLET_UPDATES_PATH = "/wallet/updates";
export const WALLET_SUPPORT_PATH = "/wallet/support";

function firstParam(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
}

function isActivityHubSegment(value: string | undefined): value is ActivityHubSegment {
  return (ACTIVITY_HUB_SEGMENTS as readonly (string | undefined)[]).includes(value);
}

/**
 * `?tab=messages|promos|activity` selects that tab; anything else is the
 * host's own tab. A bare `/wallet` is Activity, because every older link to
 * it means cashback history; v2 `/coupons` passes `promos`.
 */
export function parseActivityHubTab(
  value: unknown,
  fallback: ActivityHubSegment = "activity",
): ActivityHubSegment {
  const raw = firstParam(value);
  return isActivityHubSegment(raw) ? raw : fallback;
}

/** The `?tab=` to write for a tab on its host: none for the host's own tab. */
export function activityHubTabParam(
  segment: ActivityHubSegment,
  hostDefault: ActivityHubSegment,
): ActivityHubSegment | undefined {
  return segment === hostDefault ? undefined : segment;
}

// ── Names ────────────────────────────────────────────────────────────────

/** English labels of the module's tabs (translated with `tc`). */
export const ACTIVITY_HUB_SEGMENT_LABELS: Readonly<Record<ActivityHubSegment, string>> = {
  messages: "Messages",
  promos: "Promos",
  activity: "Activity",
};

/**
 * The module's name, on the bottom bar and as its title: "Message", or
 * "Activity" when the market has no Messages (chat flags off, as in
 * production, or both rows switched off), so nothing points at a Messages tab
 * that is not there. Pending counts as Messages: the build has the flag on.
 */
export function messageModuleLabel(chats: ChatsAvailability): "Message" | "Activity" {
  return chats === "hidden" ? "Activity" : "Message";
}

/** The label of the module's tab control, for screen readers. */
export function messageModuleSectionsLabel(chats: ChatsAvailability): string {
  return chats === "hidden" ? "Activity sections" : "Message sections";
}

/**
 * The page title. A guest, or anyone before the session is ready, has only
 * the public Promos list (v2 `/coupons`), so the page is Promos; a member
 * sees the module under its bar name.
 */
export function messageModuleTitle({
  chats,
  signedIn,
}: {
  readonly chats: ChatsAvailability;
  readonly signedIn: boolean;
}): string {
  return signedIn ? messageModuleLabel(chats) : "Promos";
}

/**
 * The `?src=` value a link carries, mapped onto the analytics enum. Never the
 * raw string: anything outside `CHAT_ENTRY_POINTS` falls back.
 */
export function resolveChatEntryPoint(
  src: unknown,
  fallback: ChatEntryPoint,
): ChatEntryPoint {
  const value = firstParam(src);
  return isChatEntryPoint(value) ? value : fallback;
}

/** Row → screen links carry their origin so the screen can report it. */
export function chatSurfaceHref(path: string, src: ChatEntryPoint): string {
  return `${path}?src=${src}`;
}

// ── Gates ────────────────────────────────────────────────────────────────

/**
 * `pending` only while the market's chrome has not answered yet: the compiled
 * default for chat is Off, so reading it before the GET settles would bounce a
 * deep link that the market has turned on.
 */
export type ChatGate = "on" | "off" | "pending";

export function resolveChatGate(
  flagEnabled: boolean,
  feature: HiddenLiveFeatureState | undefined,
  settled: boolean,
): ChatGate {
  if (!flagEnabled) return "off";
  if (feature === "live") return "on";
  return settled ? "off" : "pending";
}

/**
 * The support row may only render once the thread screen exists. S12 adds the
 * `/wallet/support` route (and its registry entry, which the route-file test
 * ties to a real file); until then the row stays hidden rather than open a
 * dead end.
 */
export function isSupportThreadRouteAvailable(): boolean {
  return findRouteByNativePath(WALLET_SUPPORT_PATH) !== undefined;
}

// ── Module view ──────────────────────────────────────────────────────────

/** A row is visible unless its gate is closed or the API said it is off. */
export function isMessagesRowHidden(state: ChatSummaryState<unknown>): boolean {
  return state.kind === "off" || state.kind === "disabled";
}

/** `pending`: the market's chrome has not answered yet (see `ChatGate`). */
export type ChatsAvailability = "available" | "pending" | "hidden";

/**
 * The Messages tab exists with the flag and the market slot on and at least
 * one row the API has not switched off. A guest has no rows to ask about (the
 * summaries need a member session), so for a guest the gate alone decides:
 * the bar keeps one name before and after sign-in.
 */
export function resolveChatsAvailability({
  gate,
  signedIn,
  updates,
  support,
}: {
  readonly gate: ChatGate;
  readonly signedIn: boolean;
  readonly updates: ChatSummaryState<unknown>;
  readonly support: ChatSummaryState<unknown>;
}): ChatsAvailability {
  if (gate === "off") return "hidden";
  if (gate === "pending") return "pending";
  if (!signedIn) return "available";
  return isMessagesRowHidden(updates) && isMessagesRowHidden(support) ? "hidden" : "available";
}

export type ActivityHubView = {
  /** The tabs on the control, in order. */
  readonly tabs: readonly ActivityHubSegment[];
  /** `pending`: Messages was asked for and the market has not answered. */
  readonly segment: ActivityHubSegment | "pending";
};

/**
 * - No Messages (flag, slot or both rows off): Promos | Activity, and
 *   `?tab=messages` opens Activity, as it did before the module.
 * - A guest, or anyone before the session is ready (only v2 `/coupons` is
 *   public), gets the Promos list alone: one tab, so no control, and no tab
 *   that could only send them to sign in.
 */
export function resolveActivityHubView({
  chats,
  requested,
  signedIn,
}: {
  readonly chats: ChatsAvailability;
  readonly requested: ActivityHubSegment;
  readonly signedIn: boolean;
}): ActivityHubView {
  if (!signedIn) return { tabs: ["promos"], segment: "promos" };
  const tabs = ACTIVITY_HUB_SEGMENTS.filter(
    (id) => id !== "messages" || chats === "available",
  );
  if (requested === "messages" && chats !== "available") {
    return { tabs, segment: chats === "pending" ? "pending" : "activity" };
  }
  return { tabs, segment: requested };
}

// ── Unread ───────────────────────────────────────────────────────────────

/** Unread pills stop at "99+" (the server caps the updates count at 99). */
export const UNREAD_DISPLAY_CAP = 99;

export function formatUnreadCount(count: number, hasMore = false): string {
  if (hasMore || count > UNREAD_DISPLAY_CAP) return `${UNREAD_DISPLAY_CAP}+`;
  return String(Math.max(0, Math.floor(count)));
}

/** The server's updates count, or null when it has not answered. */
export function updatesUnreadCount(
  state: ChatSummaryState<CampaignUpdatesSummary>,
): number | null {
  return state.kind === "ready" ? state.data.unread_count : null;
}

export type SupportChatSummary = {
  readonly thread: SupportChatThreadSummary | null;
};

/** No thread yet is a real 0 from the server; anything unloaded is null. */
export function supportUnreadCount(
  state: ChatSummaryState<SupportChatSummary>,
): number | null {
  if (state.kind !== "ready") return null;
  return state.data.thread?.unread_count ?? 0;
}

/**
 * The Messages pill carries support + updates unread ("Messages 3"). Only
 * counts the server reported add up; when neither is known there is no count.
 */
export function messagesUnreadTotal(
  updates: ChatSummaryState<CampaignUpdatesSummary>,
  support: ChatSummaryState<SupportChatSummary>,
): { readonly count: number; readonly hasMore: boolean } | null {
  const updatesCount = updatesUnreadCount(updates);
  const supportCount = supportUnreadCount(support);
  if (updatesCount === null && supportCount === null) return null;
  return {
    count: (updatesCount ?? 0) + (supportCount ?? 0),
    hasMore: updates.kind === "ready" && updates.data.has_more_unread,
  };
}

// ── Support row copy ─────────────────────────────────────────────────────

export const SUPPORT_ROW_PROMPT =
  "Ask about missing cashback, withdrawals or coupons";

/**
 * English copy (translated at render) for the support row preview. The member
 * thread summary carries no message text, so the preview states where the
 * conversation is, from the server's own state.
 */
export function supportRowPreview(thread: SupportChatThreadSummary | null): string {
  const state: MemberThreadState | null =
    thread && thread.last_message_at ? thread.state : null;
  switch (state) {
    case "with_team":
      return "Our team will reply here";
    case "waiting_for_you":
      return "GoGoCash Support replied";
    case "closed":
      return "Conversation closed";
    default:
      return SUPPORT_ROW_PROMPT;
  }
}

// ── Times (Asia/Bangkok) ─────────────────────────────────────────────────

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function parseIso(value: string | null | undefined): number | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function bangkokDayStart(ms: number): number {
  const shifted = new Date(ms + BANGKOK_OFFSET_MS);
  return (
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate(),
    ) - BANGKOK_OFFSET_MS
  );
}

function formatBangkok(
  ms: number,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): string {
  try {
    return new Date(ms).toLocaleString(dateLocaleFor(locale), {
      ...options,
      timeZone: WALLET_REPORTING_TIMEZONE,
    });
  } catch {
    return "";
  }
}

/** "3 Jul" in Bangkok time. */
export function formatBangkokShortDate(ms: number, locale: string): string {
  return formatBangkok(ms, locale, { day: "numeric", month: "short" });
}

export type MessageTimestamp =
  | { readonly kind: "time"; readonly text: string }
  | { readonly kind: "yesterday" }
  | { readonly kind: "date"; readonly text: string }
  | { readonly kind: "none" };

/**
 * Row and card time: today's clock time, "Yesterday", else the short date. A
 * missing or unreadable time shows nothing, never a made-up one.
 */
export function resolveMessageTimestamp(
  iso: string | null | undefined,
  nowMs: number,
  locale: string,
): MessageTimestamp {
  const ms = parseIso(iso);
  if (ms === null) return { kind: "none" };
  const today = bangkokDayStart(nowMs);
  if (ms >= today) {
    const text = formatBangkok(ms, locale, {
      hour: "2-digit",
      hour12: false,
      minute: "2-digit",
    });
    return text ? { kind: "time", text } : { kind: "none" };
  }
  if (ms >= today - DAY_MS) return { kind: "yesterday" };
  const text = formatBangkokShortDate(ms, locale);
  return text ? { kind: "date", text } : { kind: "none" };
}

// ── Updates feed ─────────────────────────────────────────────────────────

export type UpdateExpiry =
  | { readonly kind: "none" }
  | { readonly kind: "ends_on"; readonly date: string }
  | { readonly kind: "ends_in_hours"; readonly hours: number }
  /** Under an hour left: "Ends in under 1h", never a rounded-up "1h". */
  | { readonly kind: "ends_soon" }
  | { readonly kind: "ended" };

/**
 * The server marks an item `expired`; a card read after its `expires_at` has
 * passed is ended too, so a stale feed never offers a button to an offer that
 * is over. Under a day left reads "Ends in {n}h" (whole hours, rounded
 * down); under an hour reads "Ends in under 1h", so a card never claims more
 * time than is left.
 */
export function resolveUpdateExpiry(
  item: Pick<CampaignUpdateItem, "expires_at" | "state">,
  nowMs: number,
  locale: string,
): UpdateExpiry {
  if (item.state === "expired") return { kind: "ended" };
  const ends = parseIso(item.expires_at);
  if (ends === null) return { kind: "none" };
  const left = ends - nowMs;
  if (left <= 0) return { kind: "ended" };
  if (left < HOUR_MS) return { kind: "ends_soon" };
  if (left < DAY_MS) {
    return { kind: "ends_in_hours", hours: Math.floor(left / HOUR_MS) };
  }
  const date = formatBangkokShortDate(ends, locale);
  return date ? { kind: "ends_on", date } : { kind: "none" };
}

/** An ended card keeps its copy but loses its button. */
export function updateCtaVisible(
  item: Pick<CampaignUpdateItem, "cta">,
  expiry: UpdateExpiry,
): boolean {
  return item.cta !== null && expiry.kind !== "ended";
}

/** Unread items are the newest ones, so a first page counts them exactly up to its size. */
export function countUnreadUpdates(items: readonly CampaignUpdateItem[]): number {
  return items.reduce((total, item) => total + (item.unread ? 1 : 0), 0);
}

/**
 * The `through_sent_at` to mark read on opening the feed: the newest loaded
 * `sent_at`, and only when something loaded is still unread.
 */
export function readThroughForFeed(
  items: readonly CampaignUpdateItem[],
): string | null {
  if (!items.some((item) => item.unread)) return null;
  let newest: { iso: string; ms: number } | null = null;
  for (const item of items) {
    const ms = parseIso(item.sent_at);
    if (ms === null) continue;
    if (!newest || ms > newest.ms) newest = { iso: item.sent_at, ms };
  }
  return newest ? newest.iso : null;
}

/** `?focus=<id>`: a campaign ObjectId, else nothing to focus. */
export function parseUpdateFocus(value: unknown): string | null {
  const raw = firstParam(value);
  return typeof raw === "string" && /^[a-f0-9]{24}$/i.test(raw) ? raw : null;
}

/** Pages the feed may load looking for a focused item before it gives up. */
export const UPDATE_FOCUS_MAX_PAGES = 3;

export function findUpdateIndex(
  items: readonly CampaignUpdateItem[],
  id: string | null,
): number {
  if (!id) return -1;
  return items.findIndex((item) => item.id === id);
}

/** Ids that became visible for the first time; `seen` is updated in place. */
export function takeNewlyViewed(
  seen: Set<string>,
  visibleIds: readonly string[],
): string[] {
  const fresh: string[] = [];
  for (const id of visibleIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    fresh.push(id);
  }
  return fresh;
}
