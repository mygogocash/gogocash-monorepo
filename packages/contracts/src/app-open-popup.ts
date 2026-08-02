/**
 * App-open modal popup contract shared by the API response DTO, the admin
 * settings form, and the customer app renderer.
 *
 * ## Why the active window is Asia/Bangkok and not UTC
 *
 * `startDate` / `endDate` are CALENDAR DAYS, not instants. An operator in
 * Bangkok who types `endDate = 2026-07-26` means "through the end of the 26th,
 * my time". Comparing against the UTC calendar day would keep that popup alive
 * until 07:00 Bangkok on the 27th — seven hours of a campaign the operator
 * believed had ended. GoGoCash is a Thailand-facing product, so the customer's
 * calendar day IS the Bangkok calendar day.
 *
 * Asia/Bangkok is a fixed UTC+07:00 with no DST (and none since 1976), so a
 * constant offset is exact here — no Intl/tzdata dependency, which also keeps
 * this file safe for Metro/Hermes on older Android. The offset is applied
 * EXPLICITLY: nothing in this module reads the host's local timezone, so a
 * server accidentally deployed on UTC and a dev laptop on ICT agree.
 *
 * Precedent: `couponBangkokBoundary` in apps/api/src/offer/offer.service.ts
 * already pins public coupon windows to the same +07:00 offset.
 *
 * ## Runtime duplication
 *
 * The API's SWC runtime cannot load this source-consumed package, so
 * apps/api/src/app-open-popup/app-open-popup.contract.ts keeps a byte-for-byte
 * copy of the logic below, fenced by
 * apps/api/src/app-open-popup/app-open-popup.contract-parity.spec.ts. Admin and
 * the customer app import THIS file directly and must not reimplement it.
 */

/** Hard cap on the popup set. Matches the admin form's MAX_MODAL_POPUPS. */
export const MAX_APP_OPEN_POPUPS = 3;

/** Auto-dismiss seconds, or wait for the user to close it. */
export const APP_OPEN_POPUP_DURATIONS = ["3", "5", "until_close"] as const;

export type AppOpenPopupDuration = (typeof APP_OPEN_POPUP_DURATIONS)[number];

/** The single timezone the active window is evaluated in. */
export const APP_OPEN_POPUP_TIMEZONE = "Asia/Bangkok";

/** Asia/Bangkok is a fixed UTC+07:00 — no DST, ever. */
export const APP_OPEN_POPUP_UTC_OFFSET_MINUTES = 420;

/**
 * One popup as it travels over the wire, in BOTH directions:
 * `GET/PUT /admin/app-open-popups` and `GET /app-open-popups`.
 *
 * Every string field is always present — empty string, never null/undefined —
 * so consumers never have to branch on absence.
 */
export interface AppOpenPopup {
  /** Stable identifier; survives edits so the app can remember "seen". */
  id: string;
  /** 1-based display sequence, 1..MAX_APP_OPEN_POPUPS. Server-assigned. */
  order: number;
  /** Absolute public R2 URL for the desktop/wide artwork. "" = none. */
  imageDesktop: string;
  /** Absolute public R2 URL for the mobile/portrait artwork. "" = none. */
  imageMobile: string;
  /** Absolute destination URL. "" = the popup is not clickable. */
  link: string;
  duration: AppOpenPopupDuration;
  /** Inclusive first Bangkok day, `YYYY-MM-DD`. "" = no fixed start. */
  startDate: string;
  /** When true the popup never expires and `endDate` is ignored. */
  endForever: boolean;
  /** Inclusive last Bangkok day, `YYYY-MM-DD`. Used only when !endForever. */
  endDate: string;
  enabled: boolean;
}

/** What the admin form sends up; `order` comes from array position. */
export type AppOpenPopupInput = Omit<AppOpenPopup, "id" | "order"> & {
  /** Omit to have the server mint one. */
  id?: string;
};

/** Response body of every app-open-popup endpoint. */
export interface AppOpenPopupSetResponse {
  popups: AppOpenPopup[];
}

/** Request body of `PUT /admin/app-open-popups`. */
export interface AppOpenPopupReplaceSetRequest {
  popups: AppOpenPopupInput[];
}

/** Response body of `POST /admin/app-open-popups/media`. */
export interface AppOpenPopupMediaUploadResponse {
  /** Absolute public URL to drop straight into `imageDesktop`/`imageMobile`. */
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
 * host's own timezone never enters the calculation.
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
 * Is this popup inside its active window right now?
 *
 * ACTIVE = enabled AND (no start OR today >= startDate) AND
 *          (endForever OR today <= endDate). Both ends inclusive.
 *
 * Fails CLOSED: a malformed date, or `endForever: false` with no `endDate`,
 * makes the popup inactive rather than permanently visible.
 *
 * `YYYY-MM-DD` is lexicographically ordered, so plain string comparison is the
 * correct calendar-day comparison — no Date parsing, no off-by-one.
 */
export function isAppOpenPopupActive(popup: AppOpenPopup, now: Date): boolean {
  if (!popup.enabled) return false;

  const today = bangkokCalendarDay(now);

  const rawStart = popup.startDate.trim();
  if (rawStart !== "") {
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
  popup: Pick<AppOpenPopup, "imageDesktop" | "imageMobile">,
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
  "Disabled",
  "Needs image",
  "Scheduled",
  "Active",
  "Ended",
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
  if (!popup.enabled) return "Disabled";
  if (!hasAppOpenPopupArtwork(popup)) return "Needs image";

  const today = bangkokCalendarDay(now);
  const start = calendarDayOrNull(popup.startDate.trim());
  if (start !== null && today < start) return "Scheduled";

  if (!popup.endForever) {
    const end = calendarDayOrNull(popup.endDate);
    if (end === null || today > end) return "Ended";
  }

  return "Active";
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
