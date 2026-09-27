import type { ChatEntryPoint, PushNotificationType } from "@gogocash/analytics-schema";

import {
  WALLET_SUPPORT_PATH,
  WALLET_UPDATES_PATH,
} from "@mobile/screens/v2/activity/messages/activityMessagesModel";

function isSuccessfulPushRefresh(outcome: unknown): boolean {
  return outcome === "registered" || outcome === "already-granted-registered";
}

export async function reconcileAuthenticatedPushRegistration(args: {
  authenticated: boolean;
  clientEnabled: boolean;
  readPreference: () => Promise<boolean>;
  refresh: () => Promise<unknown>;
}): Promise<boolean> {
  if (!args.authenticated || !args.clientEnabled) return false;
  try {
    if (!(await args.readPreference())) return false;
    return isSuccessfulPushRefresh(await args.refresh());
  } catch (error) {
    console.warn(
      "[push] reconcile failed:",
      error instanceof Error ? error.message : error,
    );
    return false;
  }
}

export function safeNotificationPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const path = value.trim();
  if (!/^\/(?!\/)/.test(path) || path.includes("\\")) return null;
  return path;
}

type NotificationLike = {
  request?: { identifier?: unknown; content?: { data?: unknown } };
} | null;

type NotificationData = Readonly<Record<string, unknown>>;

function asNotificationData(value: unknown): NotificationData | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as NotificationData)
    : null;
}

/** The `data` of an expo-notifications `Notification`; anything else is null. */
export function notificationContentData(notification: unknown): NotificationData | null {
  return asNotificationData((notification as NotificationLike)?.request?.content?.data);
}

function responseNotification(response: unknown): unknown {
  return (response as { notification?: unknown } | null)?.notification;
}

/** The tapped notification's `data`, from a notification response. */
export function notificationResponseData(response: unknown): NotificationData | null {
  return notificationContentData(responseNotification(response));
}

export function notificationResponsePath(response: unknown): string | null {
  return safeNotificationPath(notificationResponseData(response)?.path);
}

// ── In-app chat pushes (in-app support chat plan §9, S9) ─────────────────

/** A chat screen a push lands on: the updates feed or the support thread. */
type PushChatSurface = "updates" | "support";

export type PushClassification = {
  readonly type: PushNotificationType;
  /** Campaign pushes only, and only a well-formed ObjectId. */
  readonly campaignId: string | null;
  readonly surface: PushChatSurface | null;
};

const CAMPAIGN_ID_PATTERN = /^[a-f0-9]{24}$/i;

/** `/wallet/updates?focus=…` → `/wallet/updates`; null for an unsafe path. */
function pushPathname(value: unknown): string | null {
  const path = safeNotificationPath(value);
  if (!path) return null;
  const pathname = path.split(/[?#]/, 1)[0] ?? "";
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

/**
 * What kind of push this is, from its `data` only (never its title or body).
 *
 * - `campaign`: carries `campaign_id` (`campaignPushPayload`). It belongs to the
 *   updates feed when it opens `/wallet/updates` (an `inbox` campaign).
 * - `support_reply`: opens `/wallet/support` and is not a campaign. The API's
 *   dispatcher overwrites `data.tag` with an occurrence hash, so the path is
 *   the signal.
 * - `transactional`: everything else (the account notifications).
 */
export function classifyPushNotification(value: unknown): PushClassification {
  const data = asNotificationData(value);
  const rawCampaignId = data?.campaign_id;
  const campaignId =
    typeof rawCampaignId === "string" && CAMPAIGN_ID_PATTERN.test(rawCampaignId)
      ? rawCampaignId.toLowerCase()
      : null;
  const pathname = pushPathname(data?.path);
  if (campaignId) {
    return {
      type: "campaign",
      campaignId,
      surface: pathname === WALLET_UPDATES_PATH ? "updates" : null,
    };
  }
  if (pathname === WALLET_SUPPORT_PATH) {
    return { type: "support_reply", campaignId: null, surface: "support" };
  }
  return { type: "transactional", campaignId: null, surface: null };
}

/**
 * Plan §9 "Foreground": a support reply that arrives while the support thread
 * is on top shows no banner (and no tray entry); the thread refetches instead.
 * Every other push is shown as today, including a campaign update while the
 * updates feed is open: the received listener refetches the feed, and the
 * feed marks the new item read.
 */
export function shouldSuppressForegroundPush(
  data: unknown,
  currentPathname: string | null,
): boolean {
  const { surface } = classifyPushNotification(data);
  return surface === "support" && pushPathname(currentPathname) === WALLET_SUPPORT_PATH;
}

const PUSH_ENTRY_POINT: ChatEntryPoint = "push";

/**
 * The path a tap opens. A chat push (the updates feed or the support thread)
 * carries `src=push`, so the screen reports `entry_point: "push"` rather than
 * `deep_link`; any `src` already on the path is replaced, and every other
 * query parameter and the hash are kept as sent. Other pushes open their path
 * unchanged. The input has already passed `safeNotificationPath`.
 */
export function pushTapPath(
  path: string | null,
  push: Pick<PushClassification, "surface">,
): string | null {
  if (!path || !push.surface) return path;
  const hashAt = path.indexOf("#");
  const beforeHash = hashAt >= 0 ? path.slice(0, hashAt) : path;
  const hash = hashAt >= 0 ? path.slice(hashAt) : "";
  const queryAt = beforeHash.indexOf("?");
  const pathname = queryAt >= 0 ? beforeHash.slice(0, queryAt) : beforeHash;
  const query = queryAt >= 0 ? beforeHash.slice(queryAt + 1) : "";
  const params = query
    .split("&")
    .filter((param) => param.length > 0 && !/^src(=|$)/.test(param));
  params.push(`src=${PUSH_ENTRY_POINT}`);
  return `${pathname}?${params.join("&")}${hash}`;
}

/**
 * First sight of a notification response. A cold-start tap can reach the app
 * both through the live response listener and `getLastNotificationResponse`;
 * it must open the screen and count as one `push_opened`, not two. A response
 * without an identifier is always handled.
 */
export function createNotificationResponseGate(capacity = 20): (response: unknown) => boolean {
  const seen: string[] = [];
  return (response) => {
    const notification = responseNotification(response) as NotificationLike;
    const identifier = notification?.request?.identifier;
    if (typeof identifier !== "string" || identifier.length === 0) return true;
    const action = (response as { actionIdentifier?: unknown } | null)?.actionIdentifier;
    const key = `${identifier}:${typeof action === "string" ? action : ""}`;
    if (seen.includes(key)) return false;
    seen.push(key);
    if (seen.length > capacity) seen.shift();
    return true;
  };
}
