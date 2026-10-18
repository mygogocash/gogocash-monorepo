/**
 * Pure model for the Flash Sale admin editor: market clock, wall-clock <-> ISO
 * conversion, list status, draft validation and the wire body.
 *
 * Time rule: the operator types a date and a 24-hour time in the MARKET's
 * timezone (labelled on screen), and the body carries that instant with the
 * market's explicit UTC offset (`2026-09-28T10:00:00+07:00`). Nothing here
 * reads the browser's timezone, so an admin in another country schedules the
 * same instant a member in the market sees.
 *
 * Window and item rules come from `validateFlashSaleWindow` in
 * `@gogocash/contracts`, the same function the API runs. Overlap with another
 * enabled campaign needs the database and stays the server's check; its
 * message is shown verbatim.
 */

import {
  FLASH_SALE_MAX_ITEMS,
  FLASH_SALE_SUBTITLE_MAX_LENGTH,
  FLASH_SALE_TITLE_MAX_LENGTH,
  POPUP_TIMEZONE_UTC_OFFSET_MINUTES,
  countryTimezone,
  parseIsoInstantMs,
  validateFlashSaleWindow,
  validateFlashSaleAppearance,
  type FlashSaleAppearance,
  type FlashSaleAdminCampaign,
  type FlashSaleCampaignInput,
  type FlashSaleRefKind,
  type FlashSaleWindowInvalidReason,
} from "@gogocash/contracts";

const MS_PER_MINUTE = 60_000;
const FALLBACK_TIMEZONE = "Asia/Bangkok";

export interface FlashSaleMarketClock {
  market: string;
  /** IANA name the times are entered and shown in. */
  timezone: string;
  /** Fixed UTC offset; none of the programme's zones observe DST. */
  offsetMinutes: number;
  /** e.g. `Asia/Bangkok (UTC+7)`. */
  label: string;
}

/** One picked item. `label` is display-only and never sent. */
export interface FlashSaleDraftItem {
  kind: FlashSaleRefKind;
  refId: string;
  label?: string;
}

/** The editor's working copy: wall-clock strings in the market timezone. */
export interface FlashSaleDraft {
  appearance?: FlashSaleAppearance | null;
  title: string;
  subtitle: string;
  /** `YYYY-MM-DD` */
  startDate: string;
  /** `HH:MM`, 24-hour */
  startTime: string;
  endDate: string;
  endTime: string;
  enabled: boolean;
  items: FlashSaleDraftItem[];
}

export type FlashSaleAdminStatus = "live" | "scheduled" | "ended" | "disabled";

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function offsetHoursLabel(offsetMinutes: number): string {
  const sign = offsetMinutes < 0 ? "-" : "+";
  const abs = Math.abs(offsetMinutes);
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  return minutes === 0
    ? `UTC${sign}${hours}`
    : `UTC${sign}${hours}:${pad2(minutes)}`;
}

function offsetSuffix(offsetMinutes: number): string {
  const sign = offsetMinutes < 0 ? "-" : "+";
  const abs = Math.abs(offsetMinutes);
  return `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

/**
 * The market's clock. A zone missing from the fixed-offset table falls back to
 * Bangkok AND is labelled Bangkok, so the label always names the offset that
 * will actually be sent.
 */
export function flashSaleMarketClock(market: string): FlashSaleMarketClock {
  const zone = countryTimezone(market);
  const timezone =
    POPUP_TIMEZONE_UTC_OFFSET_MINUTES[zone] === undefined
      ? FALLBACK_TIMEZONE
      : zone;
  const offsetMinutes = POPUP_TIMEZONE_UTC_OFFSET_MINUTES[timezone] ?? 420;
  return {
    market,
    timezone,
    offsetMinutes,
    label: `${timezone} (${offsetHoursLabel(offsetMinutes)})`,
  };
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^\d{2}:\d{2}$/;

/** `YYYY-MM-DD` + `HH:MM` in a fixed offset -> ISO instant with that offset. */
export function wallClockToIsoInstant(
  date: string,
  time: string,
  offsetMinutes: number,
): string | null {
  if (!DATE_PATTERN.test(date) || !TIME_PATTERN.test(time)) return null;
  const iso = `${date}T${time}:00${offsetSuffix(offsetMinutes)}`;
  return parseIsoInstantMs(iso) === null ? null : iso;
}

/** An ISO instant read back as the wall clock in a fixed offset. */
export function isoInstantToWallClock(
  iso: string,
  offsetMinutes: number,
): { date: string; time: string } | null {
  const ms = parseIsoInstantMs(iso);
  if (ms === null) return null;
  const shifted = new Date(ms + offsetMinutes * MS_PER_MINUTE);
  return {
    date: `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`,
    time: `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}`,
  };
}

/** `YYYY-MM-DD HH:MM` in the market zone, for the list. */
export function formatMarketDateTime(
  iso: string,
  clock: FlashSaleMarketClock,
): string {
  const wall = isoInstantToWallClock(iso, clock.offsetMinutes);
  return wall ? `${wall.date} ${wall.time}` : "Invalid time";
}

/** Live from `startsAt` (inclusive) to `endsAt` (exclusive), on the given clock. */
export function flashSaleAdminStatus(
  campaign: Pick<FlashSaleAdminCampaign, "enabled" | "startsAt" | "endsAt">,
  nowMs: number,
): FlashSaleAdminStatus {
  if (!campaign.enabled) return "disabled";
  const start = parseIsoInstantMs(campaign.startsAt);
  const end = parseIsoInstantMs(campaign.endsAt);
  if (start === null || end === null) return "disabled";
  if (nowMs >= end) return "ended";
  if (nowMs >= start) return "live";
  return "scheduled";
}

const STATUS_RANK: Record<FlashSaleAdminStatus, number> = {
  live: 0,
  scheduled: 1,
  disabled: 2,
  ended: 2,
};

/** Live first, then scheduled soonest-first, then the rest newest-first. */
export function sortFlashSaleCampaigns(
  campaigns: readonly FlashSaleAdminCampaign[],
  nowMs: number,
): FlashSaleAdminCampaign[] {
  const startOf = (c: FlashSaleAdminCampaign) =>
    parseIsoInstantMs(c.startsAt) ?? 0;
  return [...campaigns].sort((a, b) => {
    const rankA = STATUS_RANK[flashSaleAdminStatus(a, nowMs)];
    const rankB = STATUS_RANK[flashSaleAdminStatus(b, nowMs)];
    if (rankA !== rankB) return rankA - rankB;
    return rankA === 1 ? startOf(a) - startOf(b) : startOf(b) - startOf(a);
  });
}

export function emptyFlashSaleDraft(): FlashSaleDraft {
  return {
    title: "",
    subtitle: "",
    startDate: "",
    startTime: "",
    endDate: "",
    endTime: "",
    enabled: true,
    items: [],
  };
}

export function draftFromCampaign(
  campaign: FlashSaleAdminCampaign,
  clock: FlashSaleMarketClock,
): FlashSaleDraft {
  const start = isoInstantToWallClock(campaign.startsAt, clock.offsetMinutes);
  const end = isoInstantToWallClock(campaign.endsAt, clock.offsetMinutes);
  return {
    title: campaign.title,
    ...(campaign.appearance !== undefined
      ? { appearance: campaign.appearance }
      : {}),
    subtitle: campaign.subtitle ?? "",
    startDate: start?.date ?? "",
    startTime: start?.time ?? "",
    endDate: end?.date ?? "",
    endTime: end?.time ?? "",
    enabled: campaign.enabled,
    items: campaign.items.map(({ kind, refId }) => ({ kind, refId })),
  };
}

const WINDOW_PROBLEMS: Record<FlashSaleWindowInvalidReason, string> = {
  invalid_starts_at: "Enter a start date and time.",
  invalid_ends_at: "Enter an end date and time.",
  window_too_short: "The window must be at least 1 hour.",
  window_too_long: "The window can be at most 48 hours.",
  too_few_items: "Add at least 1 item.",
  too_many_items: `A flash sale can hold at most ${FLASH_SALE_MAX_ITEMS} items.`,
  invalid_item: "One item is not valid. Remove it and add it again.",
  duplicate_item: "One item is listed twice. Remove the duplicate.",
};

/** Every rule the draft breaks, as operator-facing sentences. Empty = valid. */
export function flashSaleDraftProblems(
  draft: FlashSaleDraft,
  clock: FlashSaleMarketClock,
): string[] {
  const problems: string[] = [];
  const appearance = validateFlashSaleAppearance(draft.appearance);
  if (!appearance.ok) problems.push(appearance.message);
  const title = draft.title.trim();
  if (!title) problems.push("Enter a title.");
  if (title.length > FLASH_SALE_TITLE_MAX_LENGTH) {
    problems.push(
      `Title must be ${FLASH_SALE_TITLE_MAX_LENGTH} characters or fewer (now ${title.length}).`,
    );
  }
  const subtitle = draft.subtitle.trim();
  if (subtitle.length > FLASH_SALE_SUBTITLE_MAX_LENGTH) {
    problems.push(
      `Promise line must be ${FLASH_SALE_SUBTITLE_MAX_LENGTH} characters or fewer (now ${subtitle.length}).`,
    );
  }

  const startsAt = wallClockToIsoInstant(
    draft.startDate,
    draft.startTime,
    clock.offsetMinutes,
  );
  const endsAt = wallClockToIsoInstant(
    draft.endDate,
    draft.endTime,
    clock.offsetMinutes,
  );
  if (startsAt === null) problems.push(WINDOW_PROBLEMS.invalid_starts_at);
  if (endsAt === null) problems.push(WINDOW_PROBLEMS.invalid_ends_at);

  // The shared validator stops at its first failure, so run the window and
  // the items separately to report both at once.
  if (startsAt !== null && endsAt !== null) {
    const windowCheck = validateFlashSaleWindow({
      startsAt,
      endsAt,
      items: [{ kind: "coupon", refId: "window-probe" }],
    });
    if (!windowCheck.ok) problems.push(WINDOW_PROBLEMS[windowCheck.reason]);
  }
  const itemsCheck = validateFlashSaleWindow({
    startsAt: "2000-01-01T00:00:00Z",
    endsAt: "2000-01-01T01:00:00Z",
    items: draft.items.map(({ kind, refId }) => ({ kind, refId })),
  });
  if (!itemsCheck.ok) problems.push(WINDOW_PROBLEMS[itemsCheck.reason]);

  return problems;
}

/** The exact wire body, or null while the draft breaks any rule. */
export function flashSaleDraftToInput(
  draft: FlashSaleDraft,
  market: string,
  clock: FlashSaleMarketClock,
): FlashSaleCampaignInput | null {
  if (flashSaleDraftProblems(draft, clock).length > 0) return null;
  const startsAt = wallClockToIsoInstant(
    draft.startDate,
    draft.startTime,
    clock.offsetMinutes,
  );
  const endsAt = wallClockToIsoInstant(
    draft.endDate,
    draft.endTime,
    clock.offsetMinutes,
  );
  if (startsAt === null || endsAt === null) return null;
  const subtitle = draft.subtitle.trim();
  return {
    market,
    ...(draft.appearance !== undefined ? { appearance: draft.appearance } : {}),
    title: draft.title.trim(),
    subtitle: subtitle || null,
    startsAt,
    endsAt,
    enabled: draft.enabled,
    items: draft.items.map(({ kind, refId }) => ({ kind, refId })),
  };
}

/** `HH:MM:SS`, hours unbounded (a 48-hour window reads `47:59:59`). */
export function formatFlashSaleCountdown(remainingMs: number): string {
  const total = Math.max(0, Math.floor(remainingMs / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
}
