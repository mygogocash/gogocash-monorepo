import type { GoGoTrackMode } from "@mobile/config/featureFlags";
import {
  findGoGoTrackMerchant,
  type GoGoTrackMerchant,
} from "@mobile/gototrack/useGoGoTrackMerchants";
import { resolveMessageTimestamp } from "@mobile/screens/v2/activity/messages/activityMessagesModel";

/**
 * The GoGoTrack page (design approved 2026-10-23): what it shows, worked out
 * from facts the screen reads. The four drawn boards are off, on (the allow
 * sheet sits over off) and catalog; loading and unavailable are the states
 * the boards imply.
 */
export type GoGoTrackPageState = "loading" | "error" | "unavailable" | "off" | "on" | "catalog";

export type GoGoTrackPageInput = {
  /** The build's GoGoTrack mode; "hidden" never reaches the page (the route redirects). */
  mode: Exclude<GoGoTrackMode, "hidden">;
  /** The native detector exists here (Android with the module); web and other builds cannot turn it on. */
  detectorSupported: boolean;
  /** The member's settings are the server's answer, not placeholders. */
  settingsKnown: boolean;
  /** Loading the member's settings failed: offer a retry, never the defaults as their choice. */
  settingsFailed: boolean;
  /** The server kill switch (`feature_enabled`). */
  featureEnabled: boolean;
  /** The member's server opt-in (`enabled`): detect refuses without it. */
  optedIn: boolean;
  /** Android Usage Access; null until it has been checked. */
  usageAccess: boolean | null;
};

export function resolveGoGoTrackPageState(input: GoGoTrackPageInput): GoGoTrackPageState {
  if (input.mode === "catalog" || !input.detectorSupported) return "catalog";
  if (input.settingsFailed) return "error";
  if (!input.settingsKnown) return "loading";
  if (!input.featureEnabled) return "unavailable";
  if (input.usageAccess === null) return "loading";
  // On needs both: the opt-in alone detects nothing without Usage Access, and
  // Usage Access alone is refused by the server (detect 400s without the opt-in).
  return input.optedIn && input.usageAccess ? "on" : "off";
}

/**
 * "Remind me with a notification" shows the real state: the saved preference,
 * unless the phone blocks GoGoCash's notifications (the native monitor cannot
 * post then, and switches itself off). Unknown permission trusts the preference.
 */
export function resolveGoGoTrackReminderOn(input: {
  preference: boolean;
  notifications: boolean | null;
}): boolean {
  return input.preference && input.notifications !== false;
}

export type GoGoTrackShop = {
  id: string;
  /** The first letter, drawn when the shop has no brand logo. */
  mark: string;
  logoUrl?: string | null;
  name: string;
  rate: string | null;
};

function shopMark(name: string): string {
  return name.trim().charAt(0).toUpperCase();
}

/**
 * The shops the page lists. With automatic reminders, only enabled shops
 * GoGoTrack can spot (they carry an Android app); in a store build every
 * enabled shop, since GoGoLink works for all of them. A to Z.
 */
export function supportedGoGoTrackShops(
  merchants: readonly GoGoTrackMerchant[],
  presentation: "automatic" | "catalog",
): GoGoTrackShop[] {
  return merchants
    .filter((merchant) => merchant.enabled && (presentation === "catalog" || merchant.androidPackages.length > 0))
    .map((merchant) => ({
      id: merchant.id,
      ...(merchant.logoUrl ? { logoUrl: merchant.logoUrl } : {}),
      mark: shopMark(merchant.name),
      name: merchant.name,
      rate: merchant.cashbackRate ?? null,
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export function filterGoGoTrackShops(shops: readonly GoGoTrackShop[], query: string): readonly GoGoTrackShop[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return shops;
  return shops.filter((shop) => shop.name.toLowerCase().includes(needle));
}

export type GoGoTrackRecentActivation = {
  /** When it was activated, as the API sent it (ISO). */
  at: string;
  id: string;
  logoUrl?: string | null;
  mark: string;
  name: string;
};

function asRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
    : [];
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * "Recently activated" from GET /gototrack/timeline (getMemberTimeline:
 * `{ detections, activations }`, lean rows). Only GoGoTrack's own activations
 * (`gototrack*` sources; Shop Now click receipts share the collection). An
 * activation row has no shop name, so it takes the matched detection's, else
 * the shop list's; a row with neither is left out rather than shown as an id.
 * Newest first, at most `limit`.
 */
export function resolveRecentGoGoTrackActivations(
  timeline: unknown,
  merchants: GoGoTrackMerchant[],
  limit = 3,
): GoGoTrackRecentActivation[] {
  const record = timeline && typeof timeline === "object" ? (timeline as Record<string, unknown>) : {};
  const detectionNames = new Map<string, string>();
  for (const detection of asRecords(record.detections)) {
    const id = asText(detection._id);
    const name = asText(detection.merchant_name);
    if (id && name) detectionNames.set(id, name);
  }
  const rows: GoGoTrackRecentActivation[] = [];
  for (const activation of asRecords(record.activations)) {
    const source = asText(activation.source);
    const at = asText(activation.createdAt);
    const id = asText(activation._id);
    if (!source?.startsWith("gototrack") || !at || !Number.isFinite(Date.parse(at)) || !id) continue;
    const detectionId = asText(activation.detection_event_id);
    const matchedMerchant = findGoGoTrackMerchant(
      merchants,
      asText(activation.merchant_id) ?? undefined,
    );
    const name =
      (detectionId ? detectionNames.get(detectionId) : undefined) ??
      matchedMerchant?.name ??
      null;
    if (!name) continue;
    const logoUrl =
      matchedMerchant?.logoUrl ??
      findGoGoTrackMerchant(merchants, name)?.logoUrl;
    rows.push({
      at,
      id,
      ...(logoUrl ? { logoUrl } : {}),
      mark: shopMark(name),
      name,
    });
  }
  return rows.sort((left, right) => Date.parse(right.at) - Date.parse(left.at)).slice(0, limit);
}

export type GoGoTrackActivationTime =
  | { kind: "today"; time: string }
  | { kind: "yesterday"; time: string }
  | { kind: "date"; text: string };

/**
 * "Today, 12:01", "Yesterday, 09:10", else "20 Oct": Bangkok time, as the
 * Activity rows read it. An unreadable time shows nothing.
 */
export function resolveGoGoTrackActivationTime(
  iso: string,
  nowMs: number,
  locale: string,
): GoGoTrackActivationTime | null {
  const stamp = resolveMessageTimestamp(iso, nowMs, locale);
  if (stamp.kind === "time") return { kind: "today", time: stamp.text };
  if (stamp.kind === "date") return { kind: "date", text: stamp.text };
  if (stamp.kind === "none") return null;
  // Yesterday: the same helper prints the clock time for a moment on its own day.
  const clock = resolveMessageTimestamp(iso, Date.parse(iso), locale);
  return clock.kind === "time" ? { kind: "yesterday", time: clock.text } : null;
}
