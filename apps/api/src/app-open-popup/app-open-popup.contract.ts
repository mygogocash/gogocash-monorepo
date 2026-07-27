/**
 * API RUNTIME MIRROR of packages/contracts/src/app-open-popup.ts.
 *
 * The canonical definition — including the full rationale for evaluating the
 * active window in Asia/Bangkok rather than UTC — lives in the contracts
 * package. The API's SWC build cannot load that source-consumed package at
 * runtime (same constraint that forced the duplicate in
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

/** The single timezone the active window is evaluated in. */
export const APP_OPEN_POPUP_TIMEZONE = 'Asia/Bangkok';

/** Asia/Bangkok is a fixed UTC+07:00 — no DST, ever. */
export const APP_OPEN_POPUP_UTC_OFFSET_MINUTES = 420;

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
}

export interface AppOpenPopupSetResponse {
  popups: AppOpenPopup[];
}

export interface AppOpenPopupMediaUploadResponse {
  url: string;
}

const CALENDAR_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const MS_PER_MINUTE = 60_000;

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/**
 * The `YYYY-MM-DD` calendar day `now` falls on in Asia/Bangkok.
 *
 * Shifts the instant by the fixed offset and then reads UTC parts, so the
 * host's own timezone never enters the calculation — a Railway container on
 * UTC and a dev laptop on ICT return the same day for the same instant.
 */
export function bangkokCalendarDay(now: Date): string {
  const shifted = new Date(
    now.getTime() + APP_OPEN_POPUP_UTC_OFFSET_MINUTES * MS_PER_MINUTE,
  );
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(
    shifted.getUTCDate(),
  )}`;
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
export function isAppOpenPopupActive(popup: AppOpenPopup, now: Date): boolean {
  if (!popup.enabled) return false;

  const today = bangkokCalendarDay(now);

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
): boolean {
  return isAppOpenPopupActive(popup, now) && hasAppOpenPopupArtwork(popup);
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
): AppOpenPopupUiStatus {
  if (!popup.enabled) return 'Disabled';
  if (!hasAppOpenPopupArtwork(popup)) return 'Needs image';

  const today = bangkokCalendarDay(now);
  const start = calendarDayOrNull(popup.startDate.trim());
  if (start !== null && today < start) return 'Scheduled';

  if (!popup.endForever) {
    const end = calendarDayOrNull(popup.endDate);
    if (end === null || today > end) return 'Ended';
  }

  return 'Active';
}

/**
 * The popups a client should show right now: customer-visible only, ordered by
 * `order` ascending, capped at MAX_APP_OPEN_POPUPS.
 */
export function selectActiveAppOpenPopups(
  popups: readonly AppOpenPopup[],
  now: Date,
): AppOpenPopup[] {
  // `filter` already returns a fresh array, so the sort never mutates the input.
  return popups
    .filter((popup) => isAppOpenPopupCustomerVisible(popup, now))
    .sort((a, b) => a.order - b.order)
    .slice(0, MAX_APP_OPEN_POPUPS);
}
