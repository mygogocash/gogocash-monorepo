/**
 * "More from GoGoCash" home feed contract: `GET /offer/home-feed`, composed by
 * the API and rendered by the v2 Home two-column feed.
 *
 * Plan: docs/superpowers/plans/2026-09-27-v2-engagement.md (Contracts, D9).
 *
 * ## What an item may carry
 *
 * Every card opens the in-app brand page (`/shop/{brandId}`). Nothing on a feed
 * card opens a partner URL, so items NEVER carry a tracking link, a destination
 * URL, competitor rates or a voucher code value — see
 * `ENGAGEMENT_FORBIDDEN_ITEM_FIELDS` and `findForbiddenEngagementFields`, which
 * the Flash Sale contract shares. Image and logo URLs are allowed.
 *
 * ## Product truth
 *
 * Every number comes from the server. A promo value is sent only when it is
 * real and non-zero (`isDisplayablePromoValue`); otherwise it is `null` and the
 * card shows no tag. Cash amounts are integer minor units, never floats.
 *
 * ## Cursor
 *
 * The cursor is opaque to clients: base64url (no padding) of the ASCII JSON
 * `{"v":1,"snap":<bucket>,"offset":<n>}`. The codec is pure TypeScript with no
 * `Buffer`/`atob` dependency, so it behaves the same in Node and Hermes.
 */

export const HOME_FEED_ITEM_KINDS = ["coupon", "deal", "brand"] as const;
export type HomeFeedItemKind = (typeof HOME_FEED_ITEM_KINDS)[number];

/** The order the server interleaves its three pools in, repeated per page. */
export const HOME_FEED_INTERLEAVE_PATTERN: readonly HomeFeedItemKind[] =
  Object.freeze(["coupon", "deal", "coupon", "deal", "brand", "brand"]);

export const HOME_FEED_MIN_LIMIT = 1;
export const HOME_FEED_DEFAULT_LIMIT = 20;
export const HOME_FEED_MAX_LIMIT = 30;

/** The client stops paging here and shows "See all promotions". */
export const HOME_FEED_CLIENT_MAX_ITEMS = 60;

/** A server snapshot is rebuilt per `(country, 5-minute bucket)`. */
export const HOME_FEED_SNAPSHOT_TTL_MS = 5 * 60_000;

export const HOME_FEED_CURSOR_VERSION = 1;
export const HOME_FEED_CURSOR_MAX_LENGTH = 512;

/**
 * Largest offset a cursor may carry. Honest cursors stay near the 60-item
 * client cap; the bound only stops a forged cursor from asking the server to
 * skip an unbounded number of rows.
 */
export const HOME_FEED_MAX_OFFSET = 1_000;

/**
 * Keys a feed or Flash Sale item must never carry, in either casing. `code`
 * covers voucher code values; a boolean `hasCode` is the allowed signal.
 */
export const ENGAGEMENT_FORBIDDEN_ITEM_FIELDS = [
  "tracking_link",
  "trackingLink",
  "tracking_url",
  "trackingUrl",
  "destination_url",
  "destinationUrl",
  "competitor_rates",
  "competitorRates",
  "code",
  "voucher_code",
  "voucherCode",
  "link",
  "deeplink",
] as const;

/** A cash amount in integer hundredths of one major unit (satang for THB). */
export interface EngagementMoney {
  /**
   * Integer, `amount × 100` for every currency (the satang convention in
   * `sponsor.ts`), so no per-currency exponent table is needed.
   */
  amountMinor: number;
  /** ISO 4217, upper case. */
  currency: string;
}

/** The value a promo tag shows: "10% off" or "฿20 off". */
export type EngagementPromoValue =
  | { type: "percent"; percent: number }
  | ({ type: "cash" } & EngagementMoney);

const CURRENCY_PATTERN = /^[A-Z]{3}$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * True only for a real, non-zero promo value: a finite percent in (0, 100], or
 * a positive integer `amountMinor` with an ISO 4217 currency. Producers send
 * `null` instead of anything this rejects; renderers show no tag for it. This
 * is what keeps "0% off" and "฿0.00" off every card.
 */
export function isDisplayablePromoValue(
  value: unknown,
): value is EngagementPromoValue {
  const record = asRecord(value);
  if (!record) return false;
  if (record.type === "percent") {
    const percent = record.percent;
    return (
      typeof percent === "number" &&
      Number.isFinite(percent) &&
      percent > 0 &&
      percent <= 100
    );
  }
  if (record.type === "cash") {
    const amount = record.amountMinor;
    return (
      typeof amount === "number" &&
      Number.isSafeInteger(amount) &&
      amount > 0 &&
      typeof record.currency === "string" &&
      CURRENCY_PATTERN.test(record.currency)
    );
  }
  return false;
}

interface HomeFeedItemBase {
  /** Row id in its own collection (coupon, Involve campaign, or offer). */
  id: string;
  /** Parent offer `_id`; the card opens `/shop/{brandId}`. Always present. */
  brandId: string;
  brandName: string;
  logoUrl: string | null;
  imageUrl: string | null;
  /** Reserved for a future "Ad" chip. v1 never sends `true`. */
  sponsored?: boolean;
}

export interface HomeFeedCouponItem extends HomeFeedItemBase {
  kind: "coupon";
  title: string;
  value: EngagementPromoValue | null;
  /** The coupon needs a code at checkout. The code itself is never sent. */
  hasCode: boolean;
  minSpend: EngagementMoney | null;
  /** ISO-8601 instant, or null for an open-ended coupon. */
  endsAt: string | null;
}

/**
 * An Involve voucher/deal campaign. Only campaigns resolved to a parent offer
 * are served — their `offerId` is this item's `brandId`; the rest are dropped.
 */
export interface HomeFeedDealItem extends HomeFeedItemBase {
  kind: "deal";
  title: string;
  hasCode: boolean;
  endsAt: string | null;
}

export interface HomeFeedBrandItem extends HomeFeedItemBase {
  kind: "brand";
  title: string;
  /** The offer's raw cashback text; the app formats it with `resolveListRate`. */
  cashbackRate: string | null;
}

export type HomeFeedItem =
  | HomeFeedCouponItem
  | HomeFeedDealItem
  | HomeFeedBrandItem;

/**
 * `GET /offer/home-feed?country=&cursor=&limit=`. With `HOME_FEED_ENABLED` off
 * the body is `{ items: [], nextCursor: null, snapshotAt: null }`.
 */
export interface HomeFeedResponse {
  items: HomeFeedItem[];
  nextCursor: string | null;
  /** ISO-8601 instant the snapshot was built, or null when there is none. */
  snapshotAt: string | null;
}

export interface HomeFeedCursor {
  v: typeof HOME_FEED_CURSOR_VERSION;
  /** Snapshot bucket id: `homeFeedSnapshotBucket(snapshot time)`. */
  snap: number;
  /** Items already served from that snapshot. */
  offset: number;
}

/** The snapshot bucket a moment falls in: `floor(epochMs / TTL)`. */
export function homeFeedSnapshotBucket(now: Date): number {
  return Math.floor(now.getTime() / HOME_FEED_SNAPSHOT_TTL_MS);
}

/**
 * The `limit` query parameter, clamped into 1..30. Absent, empty or
 * non-integer input (including `"1e3"` and `2.5`) gets the default of 20.
 */
export function clampHomeFeedLimit(raw: unknown): number {
  let value: number;
  if (typeof raw === "number") {
    value = raw;
  } else if (typeof raw === "string" && /^-?\d+$/.test(raw.trim())) {
    value = Number(raw.trim());
  } else {
    return HOME_FEED_DEFAULT_LIMIT;
  }
  if (!Number.isSafeInteger(value)) return HOME_FEED_DEFAULT_LIMIT;
  return Math.min(HOME_FEED_MAX_LIMIT, Math.max(HOME_FEED_MIN_LIMIT, value));
}

function isHomeFeedCursor(value: unknown): value is HomeFeedCursor {
  const record = asRecord(value);
  if (!record) return false;
  const keys = Object.keys(record);
  if (
    keys.length !== 3 ||
    !("v" in record) ||
    !("snap" in record) ||
    !("offset" in record)
  ) {
    return false;
  }
  const { v, snap, offset } = record;
  return (
    v === HOME_FEED_CURSOR_VERSION &&
    typeof snap === "number" &&
    Number.isSafeInteger(snap) &&
    snap >= 0 &&
    typeof offset === "number" &&
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    offset <= HOME_FEED_MAX_OFFSET
  );
}

const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

/** ASCII text -> unpadded base64url. */
function encodeAsciiBase64Url(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 3) {
    const a = text.charCodeAt(i);
    const b = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
    const c = i + 2 < text.length ? text.charCodeAt(i + 2) : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += BASE64URL_ALPHABET[(triple >> 18) & 63];
    out += BASE64URL_ALPHABET[(triple >> 12) & 63];
    if (i + 1 < text.length) out += BASE64URL_ALPHABET[(triple >> 6) & 63];
    if (i + 2 < text.length) out += BASE64URL_ALPHABET[triple & 63];
  }
  return out;
}

/** Unpadded base64url -> ASCII text, or null for anything else. */
function decodeAsciiBase64Url(encoded: string): string | null {
  if (!BASE64URL_PATTERN.test(encoded) || encoded.length % 4 === 1) {
    return null;
  }
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const char of encoded) {
    buffer = (buffer << 6) | BASE64URL_ALPHABET.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      const byte = (buffer >> bits) & 0xff;
      // The encoder only ever emits ASCII JSON.
      if (byte > 0x7f) return null;
      out += String.fromCharCode(byte);
    }
    buffer &= (1 << bits) - 1;
  }
  return out;
}

/**
 * Cursor -> opaque string. Throws `RangeError` for a cursor the decoder would
 * reject, so the server can never hand out a cursor it will later refuse.
 */
export function encodeHomeFeedCursor(cursor: HomeFeedCursor): string {
  if (!isHomeFeedCursor(cursor)) {
    throw new RangeError("encodeHomeFeedCursor: invalid cursor");
  }
  return encodeAsciiBase64Url(
    JSON.stringify({ v: cursor.v, snap: cursor.snap, offset: cursor.offset }),
  );
}

/**
 * Opaque string -> cursor, or null. Null means "malformed" and the API answers
 * 400: a non-string, empty or over-512-character value, characters outside the
 * base64url alphabet (including `=` padding), non-ASCII bytes, non-JSON, a
 * non-object, a wrong `v`, a missing or extra key, or an out-of-range number.
 */
export function decodeHomeFeedCursor(raw: unknown): HomeFeedCursor | null {
  if (
    typeof raw !== "string" ||
    raw.length === 0 ||
    raw.length > HOME_FEED_CURSOR_MAX_LENGTH
  ) {
    return null;
  }
  const json = decodeAsciiBase64Url(raw);
  if (json === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isHomeFeedCursor(parsed)) return null;
  return { v: parsed.v, snap: parsed.snap, offset: parsed.offset };
}

/**
 * Every path in `payload` whose key is in `ENGAGEMENT_FORBIDDEN_ITEM_FIELDS`,
 * e.g. `items[1].offer.tracking_link`. Producer specs run a serialised page
 * through this and expect `[]`.
 */
export function findForbiddenEngagementFields(payload: unknown): string[] {
  const forbidden = new Set<string>(ENGAGEMENT_FORBIDDEN_ITEM_FIELDS);
  const hits: string[] = [];
  const seen = new Set<object>();

  const walk = (value: unknown, path: string) => {
    if (value === null || typeof value !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach((entry, index) => walk(entry, `${path}[${index}]`));
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      const childPath = path === "" ? key : `${path}.${key}`;
      if (forbidden.has(key)) hits.push(childPath);
      walk(child, childPath);
    }
  };

  walk(payload, "");
  return hits;
}
