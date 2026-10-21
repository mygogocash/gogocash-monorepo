import {
  FLASH_SALE_ITEM_KINDS,
  FLASH_SALE_MAX_ITEMS,
  FLASH_SALE_STATUSES,
  FLASH_SALE_SUBTITLE_MAX_LENGTH,
  FLASH_SALE_TITLE_MAX_LENGTH,
  FLASH_SALE_UPCOMING_LEAD_HOURS,
  isDisplayablePromoValue,
  normalizeFlashSaleAppearance,
  parseIsoInstantMs,
  type EngagementPromoValue,
  type FlashSaleCampaign,
  type FlashSaleCurrentResponse,
  type FlashSaleItem,
  type FlashSaleItemKind,
  type FlashSaleStatus,
  cutMoney2,
} from "@gogocash/contracts";

import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import { dateLocaleFor } from "@mobile/i18n/dateLocale";

import { FLASH_SALE_COPY } from "./flashSaleCopy";

/*
 * Flash Sale (plan 2026-09-27-v2-engagement, D10): pure rules for the Gojek
 * bar pinned above the v2 tab bar and the `/flash-sale` page.
 *
 * Product truth: every number shown comes from the server — the window, the
 * item values and the optional claimed share. Nothing here invents a price, a
 * "sold" count or a boosted rate, and a value that would read "0%" or "฿0"
 * renders no tag at all.
 *
 * Time: the countdown runs on the SERVER clock. The device clock only measures
 * elapsed time since the response arrived:
 *   serverNow(t) = t + (serverNow − receivedAt)
 * so a phone set an hour fast (or slow) still shows the real time left.
 */

export type Translate = (
  english: string,
  values?: Readonly<Record<string, string | number>>,
) => string;

/** A parsed response plus the device time it arrived (the clock anchor). */
export type FlashSaleSnapshot = {
  readonly response: FlashSaleCurrentResponse;
  readonly receivedAtMs: number;
};

export type FlashSaleView =
  | { readonly kind: "none" }
  | {
      readonly kind: "upcoming";
      readonly campaign: FlashSaleCampaign;
      readonly startsAtMs: number;
      readonly endsAtMs: number;
      /** Server-clock ms until the start (0 once the start has passed). */
      readonly msUntilStart: number;
    }
  | {
      readonly kind: "live";
      readonly campaign: FlashSaleCampaign;
      readonly items: readonly FlashSaleItem[];
      readonly endsAtMs: number;
      readonly remainingMs: number;
    }
  | { readonly kind: "ended"; readonly campaign: FlashSaleCampaign };

/**
 * The plate's MINIMUM height (one row, >= 56dp). This is not the room the bar
 * takes on screen: the dock adds `FLASH_BAR_DOCK_TOP_ROOM` above the plate for
 * the × badge, and larger text grows the plate. I-home lifts the Back-to-top
 * pill and the floating widget by the height the bar reports through
 * `onVisibilityChange` (plus 8dp), and pads Home's scroll content to match.
 */
export const FLASH_BAR_HEIGHT = 64;

/** The × badge's 44dp square hit box, at the dock's top-right corner. */
export const FLASH_BAR_CLOSE_HIT = 44;

/** The round arrow at the plate's right, centred vertically on the plate. */
export const FLASH_BAR_ARROW_DISC = 40;

/**
 * Room above the plate for the × badge. The hit box covers the dock's top
 * `FLASH_BAR_CLOSE_HIT` dp and the arrow starts at least
 * `(FLASH_BAR_HEIGHT − FLASH_BAR_ARROW_DISC) / 2` below the plate's top, so
 * this is the least room where the hit box ends before the arrow can begin:
 * a tap on the arrow always opens the sale and never hides it (32dp).
 */
export const FLASH_BAR_DOCK_TOP_ROOM =
  FLASH_BAR_CLOSE_HIT - (FLASH_BAR_HEIGHT - FLASH_BAR_ARROW_DISC) / 2;

/** The plate's vertical metrics, shared with the bar's styles. */
export const FLASH_BAR_PLATE = {
  paddingY: 10,
  titleLineHeight: 24,
  rowGap: 2,
  promiseLineHeight: 20,
} as const;

/**
 * The room the docked bar takes above its `bottom`, for use before its first
 * layout: the × room plus the plate at this text scale (line heights grow
 * with it) and its hairline top border, rounded up. Once laid out, the bar
 * reports its measured height instead. A scale below 1, or a bogus one, is
 * treated as 1 so the estimate never undershoots the default.
 */
export function flashSaleBarOverlayEstimate(fontScale: number): number {
  const scale = Number.isFinite(fontScale) && fontScale > 1 ? fontScale : 1;
  const { paddingY, titleLineHeight, rowGap, promiseLineHeight } = FLASH_BAR_PLATE;
  const plate = Math.max(
    FLASH_BAR_HEIGHT,
    paddingY * 2 + rowGap + (titleLineHeight + promiseLineHeight) * scale,
  );
  return Math.ceil(FLASH_BAR_DOCK_TOP_ROOM + plate + 1);
}

/**
 * Countdown chip: white text on a deep deals red. The deals `solid`
 * (#E03A45) is only 4.3:1 with white, below AA for 13–15pt text, so the chip
 * uses a darker in-family red that measures >= 4.5:1 (flash-sale-model test).
 */
export const FLASH_SALE_CHIP_GROUND = "#C2202B";
export const FLASH_SALE_CHIP_INK = "#FFFFFF";

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const SECOND_MS = 1_000;
const URL_MAX_LENGTH = 2048;
/** A catalog rate label ("8%", "Up to 12.25%") is short; anything longer is not one. */
const RATE_MAX_LENGTH = 32;
/** Absolute https URL, no credentials, no whitespace. Parsed without `URL`. */
const HTTPS_URL_PATTERN = /^https:\/\/[^\s/?#@\\]+(?:[/?#][^\s]*)?$/i;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown, max?: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (max !== undefined && trimmed.length > max) return null;
  return trimmed;
}

function httpsUrlOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > URL_MAX_LENGTH) return null;
  return HTTPS_URL_PATTERN.test(trimmed) ? trimmed : null;
}

function isStatus(value: unknown): value is FlashSaleStatus {
  return (
    typeof value === "string" &&
    (FLASH_SALE_STATUSES as readonly string[]).includes(value)
  );
}

function isItemKind(value: unknown): value is FlashSaleItemKind {
  return (
    typeof value === "string" &&
    (FLASH_SALE_ITEM_KINDS as readonly string[]).includes(value)
  );
}

/** A fresh value object, or null: never a 0% / ฿0 / float-money tag. */
function promoValueOrNull(value: unknown): EngagementPromoValue | null {
  if (!isDisplayablePromoValue(value)) return null;
  return value.type === "percent"
    ? { type: "percent", percent: value.percent }
    : { type: "cash", amountMinor: value.amountMinor, currency: value.currency };
}

/**
 * One item, rebuilt field by field from an allowlist so a server that sends
 * more (a tracking link, a code) can never leak it into the UI or analytics.
 * An item without an id, a brand to open, a brand name or a title is dropped.
 */
function parseItem(raw: unknown): FlashSaleItem | null {
  const record = asRecord(raw);
  if (!record || !isItemKind(record.kind)) return null;
  const id = nonEmptyString(record.id);
  const brandId = nonEmptyString(record.brandId);
  const brandName = nonEmptyString(record.brandName);
  const title = nonEmptyString(record.title);
  if (!id || !brandId || !brandName || !title) return null;
  const item: FlashSaleItem = {
    kind: record.kind,
    id,
    brandId,
    brandName,
    logoUrl: httpsUrlOrNull(record.logoUrl),
    imageUrl: httpsUrlOrNull(record.imageUrl),
    title,
    value: promoValueOrNull(record.value),
  };
  const pct = record.claimedPct;
  if (typeof pct === "number" && Number.isFinite(pct) && pct >= 0 && pct <= 100) {
    item.claimedPct = pct;
  }
  // A brand's own catalog rate text (the contract's `cashbackRate`, same as the
  // home feed's), for the shared BrandCard's "Cashback up to" line. Coupons
  // never carry one; `flashSaleBrandRate` still gates it with resolveListRate.
  const rate = record.kind === "brand" ? nonEmptyString(record.cashbackRate, RATE_MAX_LENGTH) : null;
  if (rate) item.cashbackRate = rate;
  return item;
}

function parseCampaign(raw: unknown): FlashSaleCampaign | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = nonEmptyString(record.id);
  const title = nonEmptyString(record.title, FLASH_SALE_TITLE_MAX_LENGTH);
  const startsAtMs = parseIsoInstantMs(record.startsAt);
  const endsAtMs = parseIsoInstantMs(record.endsAt);
  if (!id || !title || startsAtMs === null || endsAtMs === null) return null;
  if (endsAtMs <= startsAtMs) return null;
  const campaign: FlashSaleCampaign = {
    appearance: normalizeFlashSaleAppearance(record.appearance),
    id,
    title,
    subtitle: nonEmptyString(record.subtitle, FLASH_SALE_SUBTITLE_MAX_LENGTH),
    startsAt: record.startsAt as string,
    endsAt: record.endsAt as string,
  };
  if (Array.isArray(record.items)) {
    const items: FlashSaleItem[] = [];
    // `kind:id` is the grid's React key and the analytics position key: a
    // repeated row would paint twice and collide. The first copy wins, and a
    // repeat never takes one of the 12 slots.
    const seen = new Set<string>();
    for (const entry of record.items) {
      const item = parseItem(entry);
      if (!item) continue;
      const key = `${item.kind}:${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
      if (items.length >= FLASH_SALE_MAX_ITEMS) break;
    }
    campaign.items = items;
  }
  return campaign;
}

/**
 * Strict shape gate over the untrusted `GET /flash-sale/current` body. Returns
 * null for anything it cannot trust — the caller shows nothing (bar) or an
 * error (page) rather than guessing a status, a time or a value.
 */
export function parseFlashSaleCurrentResponse(
  raw: unknown,
): FlashSaleCurrentResponse | null {
  const record = asRecord(raw);
  if (!record || !isStatus(record.status)) return null;
  if (parseIsoInstantMs(record.serverNow) === null) return null;
  const serverNow = record.serverNow as string;
  if (record.status === "none") {
    return { status: "none", serverNow, campaign: null };
  }
  const campaign = parseCampaign(record.campaign);
  if (!campaign) return null;
  return { status: record.status, serverNow, campaign };
}

/** serverNow − receivedAt: add to any device time to get server time. */
export function flashSaleServerOffsetMs(snapshot: FlashSaleSnapshot): number {
  const serverNowMs = parseIsoInstantMs(snapshot.response.serverNow) ?? snapshot.receivedAtMs;
  return serverNowMs - snapshot.receivedAtMs;
}

/**
 * What the bar and page should show at device time `deviceNowMs`.
 *
 * - `none`: no campaign, a live one with no eligible items, or an upcoming one
 *   further out than the 12-hour lead (the server never sends that; a client
 *   that did would be showing a sale nobody can use).
 * - `upcoming` stays upcoming past its start until a re-read says `live`: the
 *   client never guesses a status or items the server has not sent.
 * - `ended`: the server end instant has passed on the server clock.
 */
export function resolveFlashSaleView(
  snapshot: FlashSaleSnapshot | null,
  deviceNowMs: number,
): FlashSaleView {
  if (!snapshot) return { kind: "none" };
  const { response } = snapshot;
  const campaign = response.campaign;
  if (response.status === "none" || !campaign) return { kind: "none" };
  const startsAtMs = parseIsoInstantMs(campaign.startsAt);
  const endsAtMs = parseIsoInstantMs(campaign.endsAt);
  if (startsAtMs === null || endsAtMs === null) return { kind: "none" };
  const nowMs = deviceNowMs + flashSaleServerOffsetMs(snapshot);
  if (nowMs >= endsAtMs) return { kind: "ended", campaign };

  if (response.status === "upcoming") {
    const msUntilStart = Math.max(0, startsAtMs - nowMs);
    if (msUntilStart > FLASH_SALE_UPCOMING_LEAD_HOURS * HOUR_MS) return { kind: "none" };
    return { kind: "upcoming", campaign, startsAtMs, endsAtMs, msUntilStart };
  }

  const items = campaign.items ?? [];
  if (items.length === 0) return { kind: "none" };
  return { kind: "live", campaign, items, endsAtMs, remainingMs: endsAtMs - nowMs };
}

/**
 * The next instant, on the DEVICE clock, at which the view changes: the start
 * of an upcoming campaign (time to re-read for items) or the end of a live one
 * (time to collapse). Null when there is nothing to wait for.
 */
export function flashSaleBoundaryDeviceMs(snapshot: FlashSaleSnapshot | null): number | null {
  if (!snapshot?.response.campaign || snapshot.response.status === "none") return null;
  const { campaign, status } = snapshot.response;
  const boundary = parseIsoInstantMs(status === "upcoming" ? campaign.startsAt : campaign.endsAt);
  if (boundary === null) return null;
  return boundary - flashSaleServerOffsetMs(snapshot);
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** `HH:MM:SS`, rounded UP to the next whole second, never negative. */
export function formatFlashSaleCountdown(remainingMs: number): string {
  const totalSeconds = Number.isFinite(remainingMs)
    ? Math.max(0, Math.ceil(remainingMs / SECOND_MS))
    : 0;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
}

/** Delay until the displayed second changes, so the chip never skips a value. */
export function msUntilNextCountdownTick(remainingMs: number): number {
  const into = ((remainingMs % SECOND_MS) + SECOND_MS) % SECOND_MS;
  return into === 0 ? SECOND_MS : into;
}

/** Whole minutes left: the accessibility label changes when this does. */
export function flashSaleMinuteBucket(remainingMs: number): number {
  return Math.max(0, Math.floor(remainingMs / MINUTE_MS));
}

/** "1 hour 22 minutes" / "2 hours" / "less than a minute". */
export function formatFlashSaleDuration(remainingMs: number, tc: Translate): string {
  const totalMinutes = flashSaleMinuteBucket(remainingMs);
  if (totalMinutes < 1) return tc(FLASH_SALE_COPY.durationUnderMinute);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (hours > 0) {
    parts.push(
      tc(hours === 1 ? FLASH_SALE_COPY.durationHour : FLASH_SALE_COPY.durationHours, { n: hours }),
    );
  }
  if (minutes > 0) {
    parts.push(
      tc(minutes === 1 ? FLASH_SALE_COPY.durationMinute : FLASH_SALE_COPY.durationMinutes, {
        n: minutes,
      }),
    );
  }
  return parts.join(" ");
}

export function flashSaleBarAccessibilityLabel(remainingMs: number, tc: Translate): string {
  return tc(FLASH_SALE_COPY.barLiveLabel, {
    duration: formatFlashSaleDuration(remainingMs, tc),
  });
}

type LocalDayParts = { readonly day: string; readonly time: string };

function localParts(ms: number, locale: string, timeZone: string | undefined): LocalDayParts {
  const tzOption = timeZone ? { timeZone } : {};
  try {
    const day = new Date(ms).toLocaleDateString("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      ...tzOption,
    });
    const time = new Date(ms).toLocaleTimeString(dateLocaleFor(locale), {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      ...tzOption,
    });
    return { day, time };
  } catch {
    const date = new Date(ms);
    return {
      day: date.toISOString().slice(0, 10),
      time: `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}`,
    };
  }
}

function localDayKey(ms: number, timeZone: string | undefined): string {
  return localParts(ms, "en", timeZone).day;
}

/**
 * "Flash Sale starts at 09:00" in the reader's clock (`timeZone` undefined =
 * the device zone), or "…starts tomorrow at 01:00" when the start falls on the
 * next local day (the upcoming lead is at most 12 hours). `short` drops the
 * "Flash Sale" prefix for lines that sit under the title.
 */
export function formatFlashSaleStart(
  startsAtMs: number,
  nowMs: number,
  locale: string,
  timeZone: string | undefined,
  tc: Translate,
  variant: "sentence" | "short" = "sentence",
): string {
  const start = localParts(startsAtMs, locale, timeZone);
  const tomorrow = start.day !== localDayKey(nowMs, timeZone);
  const key =
    variant === "short"
      ? tomorrow
        ? FLASH_SALE_COPY.startsTomorrowAtShort
        : FLASH_SALE_COPY.startsAtShort
      : tomorrow
        ? FLASH_SALE_COPY.startsTomorrowAt
        : FLASH_SALE_COPY.startsAt;
  return tc(key, { time: start.time });
}

/** "Flash Sale starts at 09:00, opens deals" for the upcoming bar. */
export function flashSaleUpcomingAccessibilityLabel(startSentence: string, tc: Translate): string {
  return tc(FLASH_SALE_COPY.barUpcomingLabel, { starts: startSentence });
}

/**
 * The one-line promise: the campaign's own subtitle (admin copy, rendered
 * verbatim), else the fallback. "today only" is claimed only when the sale
 * really ends on the reader's current day; longer windows get the plain line.
 */
export function flashSalePromise(
  campaign: Pick<FlashSaleCampaign, "subtitle" | "endsAt">,
  nowMs: number,
  timeZone: string | undefined,
  tc: Translate,
): string {
  if (campaign.subtitle) return campaign.subtitle;
  const endsAtMs = parseIsoInstantMs(campaign.endsAt);
  const endsToday =
    endsAtMs !== null &&
    // The last instant of the window is endsAt − 1ms (the end is exclusive).
    localDayKey(endsAtMs - 1, timeZone) === localDayKey(nowMs, timeZone);
  return tc(endsToday ? FLASH_SALE_COPY.promiseToday : FLASH_SALE_COPY.promiseLimited);
}

const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = {
  THB: "฿",
  VND: "₫",
  PHP: "₱",
  USD: "$",
  SGD: "S$",
  MYR: "RM",
  IDR: "Rp",
};

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * "10%" / "฿20" / "฿20.50" / "JPY 20" from a server value, or null. Cash is
 * integer minor units (×100) and is split with integer arithmetic — no float
 * ever touches a money figure.
 */
export function formatFlashSalePromoValue(value: EngagementPromoValue | null): string | null {
  if (!isDisplayablePromoValue(value)) return null;
  if (value.type === "percent") {
    // #3106: cut to 2 decimals, never rounded.
    const cut = Number.isInteger(value.percent)
      ? value.percent
      : cutMoney2(value.percent);
    // A tiny share that cuts to "0%" gets no tag, never "0% off".
    if (cut <= 0) return null;
    return `${cut}%`;
  }
  const major = Math.floor(value.amountMinor / 100);
  const minor = value.amountMinor % 100;
  const amount = `${groupThousands(String(major))}${minor === 0 ? "" : `.${pad2(minor)}`}`;
  const symbol = CURRENCY_SYMBOLS[value.currency];
  return symbol ? `${symbol}${amount}` : `${value.currency} ${amount}`;
}

/**
 * The claimed share to draw, as a whole percent, or null. Only a server-sent
 * value is ever shown, and one that would read "0% claimed" is hidden.
 */
export function flashSaleClaimedPct(value: number | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value > 100) return null;
  const rounded = Math.round(value);
  return rounded >= 1 ? rounded : null;
}

/** Every item opens its brand page; nothing opens a tracking URL. */
export function flashSaleItemHref(item: Pick<FlashSaleItem, "brandId">): string {
  return `/shop/${encodeURIComponent(item.brandId)}`;
}

/**
 * A brand item's cashback rate as Home's Top Brands card prints it, or null.
 * Only the brand's own catalog rate text counts: `value` is a promo discount,
 * never a rate, and a rate without a real figure ("0%", words) is no rate.
 */
export function flashSaleBrandRate(item: FlashSaleItem): string | null {
  if (item.kind !== "brand") return null;
  return resolveListRate(item.cashbackRate);
}

/**
 * The brand card's label: the name and "Up to {rate}". Like the feed's brand
 * card it never ends in "cashback", and a brand never says "off".
 */
export function flashSaleBrandAccessibilityLabel(item: FlashSaleItem, tc: Translate): string {
  const rate = flashSaleBrandRate(item);
  return rate ? `${item.brandName}, ${tc(FLASH_SALE_COPY.upToRate, { rate })}` : item.brandName;
}

export function flashSaleItemAccessibilityLabel(item: FlashSaleItem, tc: Translate): string {
  const value = formatFlashSalePromoValue(item.value);
  const claimed = flashSaleClaimedPct(item.claimedPct);
  return [
    item.brandName,
    item.title,
    value ? tc(FLASH_SALE_COPY.valueOff, { value }) : null,
    claimed !== null ? tc(FLASH_SALE_COPY.claimed, { n: claimed }) : null,
  ]
    .filter(Boolean)
    .join(", ");
}
