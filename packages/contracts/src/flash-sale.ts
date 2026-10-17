/**
 * Flash Sale contract: the admin-curated, time-boxed showcase behind the
 * Gojek-style bar pinned above the v2 tab bar and the `/flash-sale` page.
 *
 * Plan: docs/superpowers/plans/2026-09-27-v2-engagement.md (Contracts, D10).
 *
 * ## Product truth
 *
 * A Flash Sale shows EXISTING coupons and brands with their real values and a
 * real countdown. There is no boosted cashback rate (phase 2, its own Gate 1),
 * no invented price and no "sold" count: `claimedPct` is sent only for
 * finite-quantity coupons once the `quantity_used` writer is verified.
 *
 * Items follow the home-feed item rules: they open `/shop/{brandId}` and never
 * carry a tracking link, destination URL or voucher code value
 * (`ENGAGEMENT_FORBIDDEN_ITEM_FIELDS`).
 *
 * ## Time
 *
 * Windows are instants. Wire values are ISO-8601 strings WITH an explicit `Z`
 * or `±hh:mm` offset; `parseIsoInstantMs` rejects anything else, so no parser
 * here ever falls back to the host's local timezone. The admin editor labels
 * the market timezone and sends the offset.
 */

import type { EngagementPromoValue } from "./home-feed.ts";
import type { FlashSaleAppearance } from "./engagement-appearance.ts";

export const FLASH_SALE_STATUSES = ["none", "upcoming", "live"] as const;
export type FlashSaleStatus = (typeof FLASH_SALE_STATUSES)[number];

export const FLASH_SALE_MIN_WINDOW_HOURS = 1;
export const FLASH_SALE_MAX_WINDOW_HOURS = 48;
export const FLASH_SALE_MIN_ITEMS = 1;
export const FLASH_SALE_MAX_ITEMS = 12;
export const FLASH_SALE_TITLE_MAX_LENGTH = 40;
/** The one-line promise under the title on the bar. */
export const FLASH_SALE_SUBTITLE_MAX_LENGTH = 60;
/** A campaign is not readable earlier than this before `startsAt`. */
export const FLASH_SALE_UPCOMING_LEAD_HOURS = 12;

/** What a member sees: a coupon, or a brand (a catalog offer). */
export const FLASH_SALE_ITEM_KINDS = ["coupon", "brand"] as const;
export type FlashSaleItemKind = (typeof FLASH_SALE_ITEM_KINDS)[number];

/**
 * What an admin picks, named after the stored record: a `coupon` row or an
 * `offer` row. The public item kind for an `offer` ref is `brand`.
 */
export const FLASH_SALE_REF_KINDS = ["coupon", "offer"] as const;
export type FlashSaleRefKind = (typeof FLASH_SALE_REF_KINDS)[number];

export interface FlashSaleItem {
  kind: FlashSaleItemKind;
  /** Coupon `_id`, or offer `_id` for a brand item. */
  id: string;
  /** Parent offer `_id`; the card opens `/shop/{brandId}`. */
  brandId: string;
  brandName: string;
  logoUrl: string | null;
  /** The parent offer's `banner_mobile`, or null for the tint + logo tile. */
  imageUrl: string | null;
  title: string;
  /** A coupon's real discount. Always null on a brand item (no boosted rate). */
  value: EngagementPromoValue | null;
  /** 0..100. Present only for verified finite-quantity coupons. */
  claimedPct?: number;
  /**
   * Brand items only: the offer's customer cashback text, or null when it has
   * none. The app formats it with `resolveListRate`, exactly like
   * `HomeFeedBrandItem.cashbackRate`. Coupon items omit it.
   */
  cashbackRate?: string | null;
}

export interface FlashSaleCampaign {
  appearance?: FlashSaleAppearance | null;
  id: string;
  title: string;
  /** Admin one-liner (max 60), or null for the app's fallback copy. */
  subtitle: string | null;
  startsAt: string;
  endsAt: string;
  /** Present only while `live`; each item is re-checked for eligibility. */
  items?: FlashSaleItem[];
}

/**
 * `GET /flash-sale/current?country=`. `serverNow` is always present (the
 * countdown runs on the server clock), including the flag-off body
 * `{ status: 'none', serverNow, campaign: null }`.
 */
export interface FlashSaleCurrentResponse {
  status: FlashSaleStatus;
  serverNow: string;
  campaign: FlashSaleCampaign | null;
}

export interface FlashSaleItemRef {
  kind: FlashSaleRefKind;
  refId: string;
}

/** `POST /admin/flash-sales` and `PUT /admin/flash-sales/:id` body. */
export interface FlashSaleCampaignInput {
  /** Omit on update to preserve; null resets to the default presentation. */
  appearance?: FlashSaleAppearance | null;
  /** ISO 3166-1 alpha-2. */
  market: string;
  title: string;
  subtitle: string | null;
  startsAt: string;
  endsAt: string;
  enabled: boolean;
  /** Display order is array order. */
  items: FlashSaleItemRef[];
}

export interface FlashSaleAdminCampaign extends FlashSaleCampaignInput {
  id: string;
  createdAt: string;
  updatedAt: string;
}

/** `GET /admin/flash-sales`. */
export interface FlashSaleAdminListResponse {
  campaigns: FlashSaleAdminCampaign[];
}

const ISO_INSTANT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2}))$/;
const MAX_OFFSET_MINUTES = 14 * 60;
const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;

/**
 * An ISO-8601 instant with an explicit `Z` or `±hh:mm` offset -> epoch ms, or
 * null. Parsed by hand so every runtime agrees: no host-timezone fallback, no
 * engine-specific leniency, and impossible dates (Feb 30, hour 24) are
 * rejected. A `Date` must be valid.
 */
export function parseIsoInstantMs(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value !== "string") return null;
  const match = ISO_INSTANT_PATTERN.exec(value);
  if (!match) return null;

  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const millis = match[7] === undefined ? 0 : Number(match[7].padEnd(3, "0"));
  if (hour > 23 || minute > 59 || second > 59) return null;

  let offsetMinutes = 0;
  if (match[8] !== "Z") {
    const offsetHours = Number(match[10]);
    const offsetMins = Number(match[11]);
    if (offsetMins > 59) return null;
    offsetMinutes = offsetHours * 60 + offsetMins;
    if (offsetMinutes > MAX_OFFSET_MINUTES) return null;
    if (match[9] === "-") offsetMinutes = -offsetMinutes;
  }

  const localMs = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  const check = new Date(localMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return localMs - offsetMinutes * MS_PER_MINUTE;
}

export type FlashSaleWindowInvalidReason =
  | "invalid_starts_at"
  | "invalid_ends_at"
  | "window_too_short"
  | "window_too_long"
  | "too_few_items"
  | "too_many_items"
  | "invalid_item"
  | "duplicate_item";

export type FlashSaleWindowValidation =
  { ok: true } | { ok: false; reason: FlashSaleWindowInvalidReason };

function isFlashSaleRefKind(value: unknown): value is FlashSaleRefKind {
  return (
    typeof value === "string" &&
    (FLASH_SALE_REF_KINDS as readonly string[]).includes(value)
  );
}

/**
 * The window and item rules every campaign write must pass: an explicit-offset
 * start and end 1 to 48 hours apart (both bounds inclusive), and 1 to 12
 * items, each a known ref kind with a non-empty id, with no `kind + refId`
 * repeated. The same id under two kinds is allowed — they are different
 * records.
 *
 * Market, title length and overlap with another enabled campaign are the API's
 * checks; overlap needs the database.
 */
export function validateFlashSaleWindow(input: {
  startsAt: unknown;
  endsAt: unknown;
  items: unknown;
}): FlashSaleWindowValidation {
  const start = parseIsoInstantMs(input.startsAt);
  if (start === null) return { ok: false, reason: "invalid_starts_at" };
  const end = parseIsoInstantMs(input.endsAt);
  if (end === null) return { ok: false, reason: "invalid_ends_at" };

  const duration = end - start;
  if (duration < FLASH_SALE_MIN_WINDOW_HOURS * MS_PER_HOUR) {
    return { ok: false, reason: "window_too_short" };
  }
  if (duration > FLASH_SALE_MAX_WINDOW_HOURS * MS_PER_HOUR) {
    return { ok: false, reason: "window_too_long" };
  }

  const items = input.items;
  if (!Array.isArray(items) || items.length < FLASH_SALE_MIN_ITEMS) {
    return { ok: false, reason: "too_few_items" };
  }
  if (items.length > FLASH_SALE_MAX_ITEMS) {
    return { ok: false, reason: "too_many_items" };
  }

  const seen = new Set<string>();
  for (const item of items) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, reason: "invalid_item" };
    }
    const { kind, refId } = item as Record<string, unknown>;
    if (
      !isFlashSaleRefKind(kind) ||
      typeof refId !== "string" ||
      refId.trim() === ""
    ) {
      return { ok: false, reason: "invalid_item" };
    }
    const key = `${kind}:${refId.trim()}`;
    if (seen.has(key)) return { ok: false, reason: "duplicate_item" };
    seen.add(key);
  }

  return { ok: true };
}
