/**
 * API RUNTIME MIRROR of packages/contracts/src/app-open-popup.ts.
 *
 * The canonical definition — including the full rationale for evaluating the
 * active window in the country's timezone rather than UTC — lives in the
 * contracts package. The API's SWC build cannot load that source-consumed
 * package at runtime (same constraint that forced the duplicate in
 * apps/api/src/withdraw/conversion-user-id.util.ts), so the logic lives twice.
 *
 * Drift is fenced by app-open-popup.contract-parity.spec.ts, which imports both
 * copies and compares behaviour. Change one, change the other.
 */

/** Hard cap on the popup set. Matches the admin form's MAX_MODAL_POPUPS. */
export const MAX_APP_OPEN_POPUPS = 3;

/** Auto-dismiss seconds, or wait for the user to close it. */
export const APP_OPEN_POPUP_DURATIONS = ['3', '5', 'until_close'] as const;

export type AppOpenPopupDuration = (typeof APP_OPEN_POPUP_DURATIONS)[number];

/**
 * #5117 — where a popup may show. `web` is every browser runtime, including
 * the LINE mini-app and in-app browsers; `ios` and `android` are the native
 * apps. The order here is the order lists are stored and shown in.
 */
export const APP_OPEN_POPUP_PLATFORMS = ['web', 'ios', 'android'] as const;

export type AppOpenPopupPlatform = (typeof APP_OPEN_POPUP_PLATFORMS)[number];

/** Fallback timezone when the country is TH, untagged, or unknown. */
export const APP_OPEN_POPUP_TIMEZONE = 'Asia/Bangkok';

/** Asia/Bangkok is a fixed UTC+07:00 — no DST, ever. */
export const APP_OPEN_POPUP_UTC_OFFSET_MINUTES = 420;

/**
 * Fixed UTC offsets for IANA names this programme uses. None of these zones
 * observe DST. Unknown names fail closed to Bangkok rather than throwing.
 */
export const POPUP_TIMEZONE_UTC_OFFSET_MINUTES: Readonly<
  Record<string, number>
> = {
  'Asia/Bangkok': 420,
  'Asia/Ho_Chi_Minh': 420,
  'Asia/Vientiane': 420,
  'Asia/Jakarta': 420,
  'Asia/Manila': 480,
  'Asia/Singapore': 480,
  'Asia/Kuala_Lumpur': 480,
  'Asia/Yangon': 390,
};

export function popupUtcOffsetMinutes(timezone: string | undefined): number {
  if (!timezone) return APP_OPEN_POPUP_UTC_OFFSET_MINUTES;
  return (
    POPUP_TIMEZONE_UTC_OFFSET_MINUTES[timezone] ??
    APP_OPEN_POPUP_UTC_OFFSET_MINUTES
  );
}

export interface AppOpenPopup {
  id: string;
  order: number;
  imageDesktop: string;
  imageMobile: string;
  link: string;
  duration: AppOpenPopupDuration;
  startDate: string;
  endForever: boolean;
  endDate: string;
  enabled: boolean;
  /** Platforms this popup may show on, in APP_OPEN_POPUP_PLATFORMS order. */
  platforms: AppOpenPopupPlatform[];
}

export interface AppOpenPopupSetResponse {
  popups: AppOpenPopup[];
}

export interface AppOpenPopupMediaUploadResponse {
  url: string;
}

export function isAppOpenPopupPlatform(
  value: unknown,
): value is AppOpenPopupPlatform {
  return (
    typeof value === 'string' &&
    (APP_OPEN_POPUP_PLATFORMS as readonly string[]).includes(value)
  );
}

/**
 * A stored or received platform list in its canonical form.
 *
 * Only a missing field (`undefined`: rows saved before #5117) means every
 * platform. A lone known platform string (a hand-edited `"web"`) is a one-item
 * list. A list keeps each known platform once, in APP_OPEN_POPUP_PLATFORMS
 * order, and drops anything else. Any other value (`null`, an unknown string, a
 * number, an object) reaches no platform: unknown data fails closed rather than
 * showing everywhere.
 */
export function normalizeAppOpenPopupPlatforms(
  value: unknown,
): AppOpenPopupPlatform[] {
  if (value === undefined) return [...APP_OPEN_POPUP_PLATFORMS];
  if (isAppOpenPopupPlatform(value)) return [value];
  if (!Array.isArray(value)) return [];
  const listed: readonly unknown[] = value;
  return APP_OPEN_POPUP_PLATFORMS.filter((platform) =>
    listed.includes(platform),
  );
}

const CALENDAR_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const MS_PER_MINUTE = 60_000;

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/**
 * The `YYYY-MM-DD` calendar day `now` falls on in `timezone`.
 *
 * Shifts the instant by the fixed offset and then reads UTC parts, so the
 * host's own timezone never enters the calculation — a Railway container on
 * UTC and a dev laptop on ICT return the same day for the same instant.
 * Unknown IANA names use Asia/Bangkok rather than throwing.
 */
export function calendarDayIn(
  now: Date,
  timezone: string = APP_OPEN_POPUP_TIMEZONE,
): string {
  const shifted = new Date(
    now.getTime() + popupUtcOffsetMinutes(timezone) * MS_PER_MINUTE,
  );
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(
    shifted.getUTCDate(),
  )}`;
}

/** Asia/Bangkok calendar day. Kept so TH/untagged callers stay explicit. */
export function bangkokCalendarDay(now: Date): string {
  return calendarDayIn(now, APP_OPEN_POPUP_TIMEZONE);
}

function calendarDayOrNull(value: string): string | null {
  const trimmed = value.trim();
  return CALENDAR_DAY_PATTERN.test(trimmed) ? trimmed : null;
}

/**
 * ACTIVE = enabled AND (no start OR today >= startDate) AND
 *          (endForever OR today <= endDate). Both ends inclusive.
 *
 * Fails CLOSED: a malformed date, or `endForever: false` with no `endDate`,
 * makes the popup inactive rather than permanently visible.
 */
export function isAppOpenPopupActive(
  popup: AppOpenPopup,
  now: Date,
  timezone: string = APP_OPEN_POPUP_TIMEZONE,
): boolean {
  if (!popup.enabled) return false;

  const today = calendarDayIn(now, timezone);

  const rawStart = popup.startDate.trim();
  if (rawStart !== '') {
    const start = calendarDayOrNull(rawStart);
    if (start === null || today < start) return false;
  }

  if (popup.endForever) return true;

  const end = calendarDayOrNull(popup.endDate);
  if (end === null) return false;
  return today <= end;
}

/**
 * True when at least one artwork URL is present. The customer app skips a
 * popup with neither image, so schedule-active alone is not enough to show.
 */
export function hasAppOpenPopupArtwork(
  popup: Pick<AppOpenPopup, 'imageDesktop' | 'imageMobile'>,
): boolean {
  return (
    popup.imageDesktop.trim().length > 0 || popup.imageMobile.trim().length > 0
  );
}

/**
 * What a cold-start client can actually render: in the active window AND with
 * artwork. Public `GET /app-open-popups` must use this, not schedule-only.
 */
export function isAppOpenPopupCustomerVisible(
  popup: AppOpenPopup,
  now: Date,
  timezone: string = APP_OPEN_POPUP_TIMEZONE,
): boolean {
  return (
    isAppOpenPopupActive(popup, now, timezone) && hasAppOpenPopupArtwork(popup)
  );
}

/** Admin badge vocabulary — aligned with banner slot statuses. */
export const APP_OPEN_POPUP_UI_STATUSES = [
  'Disabled',
  'Needs image',
  'Scheduled',
  'Active',
  'Ended',
] as const;

export type AppOpenPopupUiStatus = (typeof APP_OPEN_POPUP_UI_STATUSES)[number];

/**
 * Operator-facing status for one popup. "Needs image" wins over schedule when
 * enabled so a silent empty campaign never reads as Active.
 */
export function getAppOpenPopupUiStatus(
  popup: AppOpenPopup,
  now: Date,
  timezone: string = APP_OPEN_POPUP_TIMEZONE,
): AppOpenPopupUiStatus {
  if (!popup.enabled) return 'Disabled';
  if (!hasAppOpenPopupArtwork(popup)) return 'Needs image';

  const today = calendarDayIn(now, timezone);
  const start = calendarDayOrNull(popup.startDate.trim());
  if (start !== null && today < start) return 'Scheduled';

  if (!popup.endForever) {
    const end = calendarDayOrNull(popup.endDate);
    if (end === null || today > end) return 'Ended';
  }

  return 'Active';
}

/**
 * The popups a client should show right now: customer-visible only, marked for
 * `platform` when one is given (#5117), ordered by `order` ascending, capped at
 * MAX_APP_OPEN_POPUPS. No platform means every platform: a browser, or a
 * caller the public route cannot place by query or User-Agent. The cap runs
 * last, so a popup for another platform never takes a slot.
 */
export function selectActiveAppOpenPopups(
  popups: readonly AppOpenPopup[],
  now: Date,
  timezone: string = APP_OPEN_POPUP_TIMEZONE,
  platform?: AppOpenPopupPlatform,
): AppOpenPopup[] {
  // `filter` already returns a fresh array, so the sort never mutates the input.
  return popups
    .filter((popup) => isAppOpenPopupCustomerVisible(popup, now, timezone))
    .filter(
      (popup) =>
        platform === undefined ||
        normalizeAppOpenPopupPlatforms(popup.platforms).includes(platform),
    )
    .sort((a, b) => a.order - b.order)
    .slice(0, MAX_APP_OPEN_POPUPS);
}
