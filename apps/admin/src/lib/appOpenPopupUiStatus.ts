/**
 * Admin badge styling for app-open popup UI status.
 * Status labels come from `@gogocash/contracts` so admin matches the public feed.
 */

import {
  APP_OPEN_POPUP_TIMEZONE,
  countryTimezone,
  getAppOpenPopupUiStatus,
  normalizeAppOpenPopupPlatforms,
  popupUtcOffsetMinutes,
  type AppOpenPopup,
  type AppOpenPopupPlatform,
  type AppOpenPopupUiStatus,
} from "@gogocash/contracts";
import { STATUS_BADGE_BASE } from "@/lib/statusBadge";

export type { AppOpenPopupUiStatus };

const BADGE_CLASSES: Record<AppOpenPopupUiStatus, string> = {
  Active: `${STATUS_BADGE_BASE} bg-emerald-100 text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200`,
  Scheduled: `${STATUS_BADGE_BASE} bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200`,
  "Needs image": `${STATUS_BADGE_BASE} bg-rose-100 text-rose-800 dark:bg-rose-950/50 dark:text-rose-200`,
  Ended: `${STATUS_BADGE_BASE} bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300`,
  Disabled: `${STATUS_BADGE_BASE} bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200`,
};

export function popupTimezoneForAdminMarket(market?: string): string {
  return countryTimezone(market);
}

export function popupTimezoneLabel(timezone: string): string {
  const hours = popupUtcOffsetMinutes(timezone) / 60;
  const sign = hours >= 0 ? "+" : "";
  return `${timezone} (UTC${sign}${hours})`;
}

export function appOpenPopupUiStatusBadgeClass(
  status: AppOpenPopupUiStatus,
): string {
  return BADGE_CLASSES[status];
}

export function resolveAppOpenPopupUiStatus(
  popup: AppOpenPopup,
  now: Date = new Date(),
  timezone: string = APP_OPEN_POPUP_TIMEZONE,
): { status: AppOpenPopupUiStatus; badgeClass: string } {
  const status = getAppOpenPopupUiStatus(popup, now, timezone);
  return { status, badgeClass: appOpenPopupUiStatusBadgeClass(status) };
}

export function summarizeAppOpenPopupStatuses(
  popups: readonly AppOpenPopup[],
  now: Date = new Date(),
  timezone: string = APP_OPEN_POPUP_TIMEZONE,
): { active: number; needsImage: number; scheduled: number } {
  return popups.reduce(
    (summary, popup) => {
      const status = getAppOpenPopupUiStatus(popup, now, timezone);
      if (status === "Active") summary.active += 1;
      if (status === "Needs image") summary.needsImage += 1;
      if (status === "Scheduled") summary.scheduled += 1;
      return summary;
    },
    { active: 0, needsImage: 0, scheduled: 0 },
  );
}

/** #5117 — operator words for each popup platform. */
export const APP_OPEN_POPUP_PLATFORM_LABELS: Record<
  AppOpenPopupPlatform,
  string
> = {
  web: "Web",
  ios: "iOS",
  android: "Android",
};

/**
 * Where a popup shows, for lists: "Web, iOS", or "none". Lines prefix it as
 * "Shows on: …"; the status table puts it under a Shows on column. A popup
 * saved before #5117 has no list and reads as every platform, the same rule
 * the public feed applies.
 */
export function appOpenPopupPlatformsLabel(platforms: unknown): string {
  const list = normalizeAppOpenPopupPlatforms(platforms);
  if (list.length === 0) return "none";
  return list
    .map((platform) => APP_OPEN_POPUP_PLATFORM_LABELS[platform])
    .join(", ");
}
