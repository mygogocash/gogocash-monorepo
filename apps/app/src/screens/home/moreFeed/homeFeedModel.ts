import {
  HOME_FEED_CLIENT_MAX_ITEMS,
  HOME_FEED_CURSOR_MAX_LENGTH,
  HOME_FEED_DEFAULT_LIMIT,
  HOME_FEED_MAX_LIMIT,
  isDisplayablePromoValue,
  parseIsoInstantMs,
  type EngagementMoney,
  type EngagementPromoValue,
  type HomeFeedBrandItem,
  type HomeFeedCouponItem,
  type HomeFeedDealItem,
  type HomeFeedItem,
  type HomeFeedResponse,
  cutMoney2,
} from "@gogocash/contracts";
import type { HomeFeedEndReason } from "@gogocash/analytics-schema";
import type { NativeScrollEvent } from "react-native";

import { safeHttpsUrl } from "@mobile/api/safeHttpUrl";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import { bangkokDay, URGENT_DAYS } from "@mobile/screens/v2/deals/couponPresentation";

import { MORE_FEED_COPY } from "./moreFeedCopy";

/*
 * Pure model for "More from GoGoCash" (v2 Home, plan 2026-09-27-v2-engagement,
 * slice A2). Everything the feed renders comes from `GET /offer/home-feed`
 * through `parseHomeFeedResponse`, which rebuilds each item from allowlisted
 * fields only, so a tracking link, destination URL or voucher code the server
 * should never send cannot reach a card even if it does.
 *
 * Product truth: no invented numbers. A promo tag prints only a server value
 * that `isDisplayablePromoValue` accepts (never 0% or ฿0), money stays in
 * integer minor units until it is formatted, and a rate goes through
 * `resolveListRate` (no rate line rather than "0%").
 */

export type Translate = (
  english: string,
  values?: Readonly<Record<string, string | number>>,
) => string;

/** Items per request (the contract default). */
export const HOME_FEED_PAGE_SIZE = HOME_FEED_DEFAULT_LIMIT;

/** A fully deduped page triggers at most this many automatic next-page fetches in a row. */
export const HOME_FEED_MAX_AUTO_HOPS = 2;

/**
 * Hard ceiling on pages per feed session. 60 cards at 20 a page is 3 pages;
 * the extra room covers dedupe hops. Past it the feed ends with reason "cap".
 */
export const HOME_FEED_MAX_PAGES = 6;

/** I-home asks for the next page within this many viewports of the scroll end. */
export const HOME_FEED_NEAR_END_VIEWPORTS = 1.5;

/** How much of the feed must be on screen before `home_rail_viewed` counts it seen. */
export const HOME_FEED_VIEW_MIN_VISIBLE_DP = 48;

const MAX_ID_LENGTH = 128;
/** Same shape `trackBrandDetailOpened` accepts, so `/shop/{brandId}` is always trackable. */
const SAFE_BRAND_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const CURRENCY = /^[A-Z]{3}$/;
const CURSOR_CHARS = /^[A-Za-z0-9_-]+$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/* ------------------------------------------------------------------ parse */

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function trimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseMoney(value: unknown): EngagementMoney | null {
  const record = asRecord(value);
  if (!record) return null;
  const { amountMinor, currency } = record;
  if (
    typeof amountMinor !== "number" ||
    !Number.isSafeInteger(amountMinor) ||
    amountMinor <= 0 ||
    typeof currency !== "string" ||
    !CURRENCY.test(currency)
  ) {
    return null;
  }
  return { amountMinor, currency };
}

function parsePromoValue(value: unknown): EngagementPromoValue | null {
  if (!isDisplayablePromoValue(value)) return null;
  return value.type === "percent"
    ? { type: "percent", percent: value.percent }
    : { type: "cash", amountMinor: value.amountMinor, currency: value.currency };
}

function parseInstant(value: unknown): string | null {
  return typeof value === "string" && parseIsoInstantMs(value) !== null ? value : null;
}

/** Opaque: checked for size and alphabet only, never decoded, so a future cursor version keeps paging. */
function parseCursor(value: unknown): string | null {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= HOME_FEED_CURSOR_MAX_LENGTH &&
    CURSOR_CHARS.test(value)
    ? value
    : null;
}

function parseItem(value: unknown): HomeFeedItem | null {
  const raw = asRecord(value);
  if (!raw) return null;
  const id = trimmedString(raw.id);
  const brandId = typeof raw.brandId === "string" ? raw.brandId : "";
  const title = trimmedString(raw.title);
  if (
    !id ||
    id.length > MAX_ID_LENGTH ||
    brandId.length > MAX_ID_LENGTH ||
    !SAFE_BRAND_ID.test(brandId) ||
    !title
  ) {
    return null;
  }
  const base = {
    id,
    brandId,
    brandName: trimmedString(raw.brandName),
    logoUrl: safeHttpsUrl(raw.logoUrl),
    imageUrl: safeHttpsUrl(raw.imageUrl),
    sponsored: raw.sponsored === true,
  };
  switch (raw.kind) {
    case "coupon":
      return {
        kind: "coupon",
        ...base,
        title,
        value: parsePromoValue(raw.value),
        hasCode: raw.hasCode === true,
        minSpend: parseMoney(raw.minSpend),
        endsAt: parseInstant(raw.endsAt),
      } satisfies HomeFeedCouponItem;
    case "deal":
      return {
        kind: "deal",
        ...base,
        title,
        hasCode: raw.hasCode === true,
        endsAt: parseInstant(raw.endsAt),
      } satisfies HomeFeedDealItem;
    case "brand":
      return {
        kind: "brand",
        ...base,
        title,
        cashbackRate: typeof raw.cashbackRate === "string" ? raw.cashbackRate : null,
      } satisfies HomeFeedBrandItem;
    default:
      return null;
  }
}

/**
 * Untrusted body -> `HomeFeedResponse`, or null when the envelope itself is
 * malformed (the request then fails as "malformed"). A bad row is dropped, not
 * fatal. At most one maximum page of rows is kept.
 */
export function parseHomeFeedResponse(payload: unknown): HomeFeedResponse | null {
  const record = asRecord(payload);
  if (!record || !Array.isArray(record.items)) return null;
  const items: HomeFeedItem[] = [];
  for (const entry of record.items.slice(0, HOME_FEED_MAX_LIMIT)) {
    const item = parseItem(entry);
    if (item) items.push(item);
  }
  return {
    items,
    nextCursor: parseCursor(record.nextCursor),
    snapshotAt: parseInstant(record.snapshotAt),
  };
}

/* ---------------------------------------------------------------- flatten */

export type HomeFeedEntry = {
  /** `${kind}:${id}`, unique within the feed. */
  readonly key: string;
  readonly item: HomeFeedItem;
  /** 0-based page the card arrived on. */
  readonly pageIndex: number;
  /** 1-based slot in the rendered feed (1..60). */
  readonly position: number;
};

export type HomeFeedFlattened = {
  readonly entries: readonly HomeFeedEntry[];
  /** Consecutive pages at the tail that added no card (fully deduped or ended). */
  readonly trailingEmptyPages: number;
  /** The 60-card client cap is reached. */
  readonly capped: boolean;
};

function endsAtMs(item: HomeFeedItem): number | null {
  return item.kind === "brand" || item.endsAt === null ? null : parseIsoInstantMs(item.endsAt);
}

/**
 * Loaded pages -> the cards to render. Drops repeats across pages, ids already
 * shown higher on Home (`excludeIds`: Promotions coupon ids, Top Brands offer
 * ids) and rows that have ended since the 5-minute server snapshot was built.
 */
export function flattenHomeFeedPages(
  pages: readonly HomeFeedResponse[],
  {
    excludeIds,
    now,
    max = HOME_FEED_CLIENT_MAX_ITEMS,
  }: {
    readonly excludeIds: ReadonlySet<string>;
    readonly now: number;
    readonly max?: number;
  },
): HomeFeedFlattened {
  const seen = new Set<string>();
  const entries: HomeFeedEntry[] = [];
  let trailingEmptyPages = 0;
  pages.forEach((page, pageIndex) => {
    let added = 0;
    for (const item of page.items) {
      if (entries.length >= max) break;
      const key = `${item.kind}:${item.id}`;
      if (seen.has(key) || excludeIds.has(item.id)) continue;
      const end = endsAtMs(item);
      if (end !== null && end <= now) continue;
      seen.add(key);
      entries.push({ key, item, pageIndex, position: entries.length + 1 });
      added += 1;
    }
    trailingEmptyPages = added === 0 ? trailingEmptyPages + 1 : 0;
  });
  return { entries, trailingEmptyPages, capped: entries.length >= max };
}

/**
 * Keeps the previous entry object wherever nothing about it changed, so the
 * memoised cards skip re-rendering when a page is appended (flattening builds
 * fresh objects every time). Items come from the query cache, whose structural
 * sharing keeps unchanged rows referentially equal.
 */
export function reuseStableEntries(
  previous: readonly HomeFeedEntry[],
  next: readonly HomeFeedEntry[],
): readonly HomeFeedEntry[] {
  if (previous.length === 0) return next;
  const byKey = new Map(previous.map((entry) => [entry.key, entry]));
  let changed = previous.length !== next.length;
  const stable = next.map((entry, index) => {
    const old = byKey.get(entry.key);
    const keep =
      old &&
      old.item === entry.item &&
      old.position === entry.position &&
      old.pageIndex === entry.pageIndex
        ? old
        : entry;
    if (keep !== previous[index]) changed = true;
    return keep;
  });
  return changed ? stable : previous;
}

/* ----------------------------------------------------------------- paging */

export function shouldAutoHop({
  trailingEmptyPages,
  hasNextPage,
  capped,
  pagesLoaded,
}: {
  readonly trailingEmptyPages: number;
  readonly hasNextPage: boolean;
  readonly capped: boolean;
  readonly pagesLoaded: number;
}): boolean {
  return (
    hasNextPage &&
    !capped &&
    pagesLoaded < HOME_FEED_MAX_PAGES &&
    trailingEmptyPages >= 1 &&
    trailingEmptyPages <= HOME_FEED_MAX_AUTO_HOPS
  );
}

/** Why the feed stops, or null while it can still page. */
export function resolveHomeFeedEnd({
  capped,
  lastPageHasNext,
  pagesLoaded,
}: {
  readonly capped: boolean;
  readonly lastPageHasNext: boolean;
  readonly pagesLoaded: number;
}): HomeFeedEndReason | null {
  if (capped) return "cap";
  if (!lastPageHasNext) return "exhausted";
  if (pagesLoaded >= HOME_FEED_MAX_PAGES) return "cap";
  return null;
}

export type HomeFeedFailure = "error" | "offline";
export type HomeFeedStatus = "hidden" | "loading" | "ready" | HomeFeedFailure;
export type HomeFeedFooter = "none" | "loadingMore" | "end" | HomeFeedFailure;

export type HomeFeedViewInput = {
  /** Flag on, backend data source, API URL set. */
  readonly live: boolean;
  readonly pages: readonly HomeFeedResponse[];
  /** Page 1 failed and nothing is loaded. */
  readonly firstPageError: HomeFeedFailure | null;
  /** The latest next-page fetch failed; loaded pages stay. */
  readonly nextPageError: HomeFeedFailure | null;
  readonly isFetchingNextPage: boolean;
  readonly excludeIds: ReadonlySet<string>;
  readonly now: number;
};

export type HomeFeedView = {
  readonly status: HomeFeedStatus;
  readonly entries: readonly HomeFeedEntry[];
  readonly footer: HomeFeedFooter;
  readonly endReason: HomeFeedEndReason | null;
  /** Fetch the next page now: the last one(s) added nothing. */
  readonly autoHop: boolean;
  /** A scroll-driven `loadMore` may fetch. */
  readonly canLoadMore: boolean;
};

const HIDDEN: HomeFeedView = {
  status: "hidden",
  entries: [],
  footer: "none",
  endReason: null,
  autoHop: false,
  canLoadMore: false,
};

/** Query state -> what the section renders (the UX spec's state table). */
export function resolveHomeFeedView(input: HomeFeedViewInput): HomeFeedView {
  if (!input.live) return HIDDEN;
  const { pages } = input;
  if (pages.length === 0) {
    return input.firstPageError
      ? { ...HIDDEN, status: input.firstPageError }
      : { ...HIDDEN, status: "loading" };
  }
  const flat = flattenHomeFeedPages(pages, { excludeIds: input.excludeIds, now: input.now });
  const lastPageHasNext = pages[pages.length - 1]?.nextCursor != null;
  const hasNextPage = lastPageHasNext && pages.length < HOME_FEED_MAX_PAGES;
  const autoHop =
    !input.isFetchingNextPage &&
    input.nextPageError === null &&
    shouldAutoHop({
      trailingEmptyPages: flat.trailingEmptyPages,
      hasNextPage,
      capped: flat.capped,
      pagesLoaded: pages.length,
    });
  const endReason = resolveHomeFeedEnd({
    capped: flat.capped,
    lastPageHasNext,
    pagesLoaded: pages.length,
  });

  if (flat.entries.length === 0) {
    if (autoHop || input.isFetchingNextPage) {
      return { ...HIDDEN, status: "loading", autoHop };
    }
    if (input.nextPageError) return { ...HIDDEN, status: input.nextPageError };
    return HIDDEN;
  }

  const footer: HomeFeedFooter =
    input.isFetchingNextPage || autoHop
      ? "loadingMore"
      : input.nextPageError ?? (endReason ? "end" : "none");
  return {
    status: "ready",
    entries: flat.entries,
    footer,
    endReason,
    autoHop,
    canLoadMore: footer === "none" && hasNextPage && !flat.capped,
  };
}

/* ---------------------------------------------------------------- scroll */

export type HomeScrollMetrics = Pick<
  NativeScrollEvent,
  "contentOffset" | "contentSize" | "layoutMeasurement"
>;

function scrollNumbers(event: HomeScrollMetrics | null | undefined) {
  const y = event?.contentOffset?.y;
  const viewport = event?.layoutMeasurement?.height;
  const content = event?.contentSize?.height;
  if (
    typeof y !== "number" ||
    typeof viewport !== "number" ||
    typeof content !== "number" ||
    !Number.isFinite(y) ||
    !Number.isFinite(viewport) ||
    !Number.isFinite(content) ||
    viewport <= 0 ||
    content <= 0
  ) {
    return null;
  }
  return { y, viewport, content };
}

/** The scroll position is within `viewports` screen heights of the content end. */
export function isNearScrollEnd(
  nativeEvent: HomeScrollMetrics | null | undefined,
  viewports: number = HOME_FEED_NEAR_END_VIEWPORTS,
): boolean {
  const numbers = scrollNumbers(nativeEvent);
  if (!numbers || !Number.isFinite(viewports) || viewports < 0) return false;
  return numbers.content - (numbers.y + numbers.viewport) <= viewports * numbers.viewport;
}

/**
 * The feed's top edge is on screen. The feed is the last Home section, so its
 * top sits at most `feedHeight` above the content end; any padding after it
 * only makes this later, never earlier (it never over-reports a view).
 */
export function isFeedInView(
  nativeEvent: HomeScrollMetrics | null | undefined,
  feedHeight: number,
): boolean {
  const numbers = scrollNumbers(nativeEvent);
  if (!numbers || !Number.isFinite(feedHeight) || feedHeight <= 0) return false;
  const feedTop = numbers.content - feedHeight;
  return (
    numbers.y + numbers.viewport >= feedTop + Math.min(HOME_FEED_VIEW_MIN_VISIBLE_DP, feedHeight)
  );
}

/* ------------------------------------------------------------------- copy */

/** `amountMinor` (integer ×100) -> "฿20", "฿20.50", "USD 15". Integer arithmetic only. */
export function formatFeedMoney(money: EngagementMoney): string | null {
  const { amountMinor, currency } = money;
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !CURRENCY.test(currency)) {
    return null;
  }
  const fraction = amountMinor % 100;
  const whole = String((amountMinor - fraction) / 100).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const number = fraction === 0 ? whole : `${whole}.${String(fraction).padStart(2, "0")}`;
  return currency === "THB" ? `฿${number}` : `${currency} ${number}`;
}

/**
 * "10%", "12.5%"; null when it would cut to "0%" (never a "0% off" tag).
 * #3106: cut to 2 decimals, never rounded.
 */
function formatPercent(percent: number): string | null {
  const cut = cutMoney2(percent);
  return cut > 0 ? `${cut}%` : null;
}

/** The image tag: a real saving ("฿20 off", "10% off"), else "Code", else nothing. */
export function feedPromoLabel(item: HomeFeedItem, tc: Translate): string | null {
  if (item.kind === "brand") return null;
  if (item.kind === "coupon" && item.value) {
    const amount =
      item.value.type === "percent"
        ? formatPercent(item.value.percent)
        : formatFeedMoney(item.value);
    if (amount) return tc(MORE_FEED_COPY.off, { amount });
  }
  return item.hasCode ? tc(MORE_FEED_COPY.code) : null;
}

/**
 * "Ends today / tomorrow / in n days" in the Bangkok calendar, counted to the
 * last valid moment (`endsAt − 1ms`, so an end at Bangkok midnight is still
 * "today"). Null past `URGENT_DAYS`, when unknown, or when already ended.
 */
export function feedExpiryLabel(
  endsAt: string | null,
  now: number,
  tc: Translate,
): string | null {
  const end = endsAt === null ? null : parseIsoInstantMs(endsAt);
  if (end === null || end <= now) return null;
  const days = Math.round((bangkokDay(end - 1) - bangkokDay(now)) / DAY_MS);
  if (days <= 0) return tc(MORE_FEED_COPY.endsToday);
  if (days === 1) return tc(MORE_FEED_COPY.endsTomorrow);
  if (days <= URGENT_DAYS) return tc(MORE_FEED_COPY.endsInDays, { count: days });
  return null;
}

export type FeedMeta =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "rate"; readonly rate: string };

/** The card's muted meta line: min spend and expiry, or the brand's own rate. */
export function feedItemMeta(item: HomeFeedItem, now: number, tc: Translate): FeedMeta | null {
  if (item.kind === "brand") {
    const rate = resolveListRate(item.cashbackRate);
    return rate ? { kind: "rate", rate } : null;
  }
  const minSpend =
    item.kind === "coupon" && item.minSpend ? formatFeedMoney(item.minSpend) : null;
  const parts = [
    minSpend ? tc(MORE_FEED_COPY.minSpend, { amount: minSpend }) : null,
    feedExpiryLabel(item.endsAt, now, tc),
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? { kind: "text", text: parts.join(" · ") } : null;
}

/** The brand caption repeats the title (a brand card's title is usually its name). */
export function feedTitleRepeatsBrand(item: HomeFeedItem): boolean {
  return item.brandName.toLocaleLowerCase() === item.title.toLocaleLowerCase();
}

/**
 * One label for the whole card link. It never ends in "cashback", so a feed
 * card cannot double the e2e shop-row journey match (same rule as
 * `shopShelfAccessibilityLabel`).
 */
export function feedCardAccessibilityLabel(
  item: HomeFeedItem,
  now: number,
  tc: Translate,
): string {
  const meta = feedItemMeta(item, now, tc);
  return [
    item.brandName,
    feedTitleRepeatsBrand(item) ? null : item.title,
    feedPromoLabel(item, tc),
    meta?.kind === "text" ? meta.text : meta ? tc(MORE_FEED_COPY.upToRate, { rate: meta.rate }) : null,
    item.sponsored ? tc(MORE_FEED_COPY.ad) : null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(", ");
}
