import { describe, expect, it, vi } from "vitest";
import {
  findForbiddenEngagementFields,
  HOME_FEED_CLIENT_MAX_ITEMS,
  type HomeFeedItem,
  type HomeFeedResponse,
} from "@gogocash/contracts";

import { ApiError } from "@mobile/api/client";
import { translateCopy } from "@mobile/i18n/messages";
import {
  buildHomeFeedPath,
  fetchHomeFeedPage,
  HomeFeedRequestError,
  isHomeFeedLive,
  isHomeFeedOfflineError,
} from "@mobile/screens/home/moreFeed/homeFeedApi";
import {
  feedCardAccessibilityLabel,
  feedExpiryLabel,
  feedItemMeta,
  feedPromoLabel,
  flattenHomeFeedPages,
  formatFeedMoney,
  HOME_FEED_MAX_AUTO_HOPS,
  HOME_FEED_MAX_PAGES,
  HOME_FEED_NEAR_END_VIEWPORTS,
  HOME_FEED_PAGE_SIZE,
  isFeedInView,
  isNearScrollEnd,
  parseHomeFeedResponse,
  resolveHomeFeedEnd,
  resolveHomeFeedView,
  reuseStableEntries,
  shouldAutoHop,
  type HomeFeedViewInput,
} from "@mobile/screens/home/moreFeed/homeFeedModel";
import { MORE_FEED_COPY_KEYS } from "@mobile/screens/home/moreFeed/moreFeedCopy";

/** Passthrough translator that fills `{placeholders}`, like the render stub. */
const tc = (english: string, values?: Readonly<Record<string, string | number>>) =>
  values
    ? english.replace(/\{(\w+)\}/g, (token, key: string) =>
        values[key] === undefined ? token : String(values[key]),
      )
    : english;

// 2026-10-15 10:00 in Bangkok (03:00Z).
const NOW = Date.parse("2026-10-15T03:00:00Z");

const coupon = (overrides: Record<string, unknown> = {}) => ({
  kind: "coupon",
  id: "cpn-1",
  brandId: "offer1",
  brandName: "Siam Mall",
  logoUrl: "https://cdn.example.com/logo.png",
  imageUrl: "https://cdn.example.com/banner.png",
  title: "฿20 off orders over ฿300",
  value: { type: "cash", amountMinor: 2000, currency: "THB" },
  hasCode: true,
  minSpend: { amountMinor: 30000, currency: "THB" },
  endsAt: "2026-10-17T16:59:59Z",
  ...overrides,
});

const deal = (overrides: Record<string, unknown> = {}) => ({
  kind: "deal",
  id: "deal-1",
  brandId: "offer2",
  brandName: "Glow Theory",
  logoUrl: null,
  imageUrl: null,
  title: "Beauty week deals",
  hasCode: false,
  endsAt: null,
  ...overrides,
});

const brand = (overrides: Record<string, unknown> = {}) => ({
  kind: "brand",
  id: "offer3",
  brandId: "offer3",
  brandName: "Tech Hub",
  logoUrl: "https://cdn.example.com/tech.png",
  imageUrl: null,
  title: "Tech Hub",
  cashbackRate: "8%",
  ...overrides,
});

function page(items: unknown[], nextCursor: string | null = null): HomeFeedResponse {
  const parsed = parseHomeFeedResponse({
    items,
    nextCursor,
    snapshotAt: "2026-10-15T02:55:00Z",
  });
  if (!parsed) throw new Error("fixture page did not parse");
  return parsed;
}

function numbered(prefix: string, count: number) {
  return Array.from({ length: count }, (_, index) => coupon({ id: `${prefix}-${index}` }));
}

describe("parseHomeFeedResponse", () => {
  it("given a valid page > keeps every kind with only allowlisted fields", () => {
    const parsed = parseHomeFeedResponse({
      items: [coupon(), deal(), brand()],
      nextCursor: "eyJ2IjoxLCJzbmFwIjoxLCJvZmZzZXQiOjIwfQ",
      snapshotAt: "2026-10-15T02:55:00Z",
    });
    expect(parsed?.items.map((item) => item.kind)).toEqual(["coupon", "deal", "brand"]);
    expect(parsed?.nextCursor).toBe("eyJ2IjoxLCJzbmFwIjoxLCJvZmZzZXQiOjIwfQ");
    expect(parsed?.snapshotAt).toBe("2026-10-15T02:55:00Z");
    expect(parsed?.items[0]).toEqual({
      kind: "coupon",
      id: "cpn-1",
      brandId: "offer1",
      brandName: "Siam Mall",
      logoUrl: "https://cdn.example.com/logo.png",
      imageUrl: "https://cdn.example.com/banner.png",
      sponsored: false,
      title: "฿20 off orders over ฿300",
      value: { type: "cash", amountMinor: 2000, currency: "THB" },
      hasCode: true,
      minSpend: { amountMinor: 30000, currency: "THB" },
      endsAt: "2026-10-17T16:59:59Z",
    });
  });

  it("given a hostile item > strips tracking links, destinations and codes by construction", () => {
    const parsed = parseHomeFeedResponse({
      items: [
        coupon({
          code: "SECRET20",
          tracking_link: "https://track.example.com/x",
          destinationUrl: "https://shop.example.com",
          competitor_rates: [{ name: "x", rate: "9%" }],
          deeplink: "intent://evil",
        }),
      ],
      nextCursor: null,
      snapshotAt: null,
    });
    expect(findForbiddenEngagementFields(parsed)).toEqual([]);
    expect(JSON.stringify(parsed)).not.toContain("SECRET20");
    expect(JSON.stringify(parsed)).not.toContain("track.example.com");
  });

  it("given a malformed envelope > returns null so the request fails loudly", () => {
    expect(parseHomeFeedResponse(null)).toBeNull();
    expect(parseHomeFeedResponse("oops")).toBeNull();
    expect(parseHomeFeedResponse([])).toBeNull();
    expect(parseHomeFeedResponse({ items: "nope", nextCursor: null })).toBeNull();
    expect(parseHomeFeedResponse({ nextCursor: null })).toBeNull();
  });

  it("given invalid rows > drops them without failing the page", () => {
    const parsed = parseHomeFeedResponse({
      items: [
        coupon({ brandId: "" }),
        coupon({ brandId: "../admin" }),
        coupon({ brandId: "a".repeat(129) }),
        coupon({ id: "" }),
        coupon({ title: "   " }),
        coupon({ kind: "product" }),
        null,
        "string",
        brand({ id: "ok-brand" }),
      ],
      nextCursor: null,
      snapshotAt: null,
    });
    expect(parsed?.items.map((item) => item.id)).toEqual(["ok-brand"]);
  });

  it("given zero, float or missing money > never keeps a value that would print 0% or ฿0", () => {
    const [zeroPercent, floatCash, zeroCash, badCurrency, badMinSpend] =
      parseHomeFeedResponse({
        items: [
          coupon({ id: "a", value: { type: "percent", percent: 0 } }),
          coupon({ id: "b", value: { type: "cash", amountMinor: 20.5, currency: "THB" } }),
          coupon({ id: "c", value: { type: "cash", amountMinor: 0, currency: "THB" } }),
          coupon({ id: "d", value: { type: "cash", amountMinor: 100, currency: "baht" } }),
          coupon({ id: "e", minSpend: { amountMinor: -5, currency: "THB" } }),
        ],
        nextCursor: null,
        snapshotAt: null,
      })?.items as Array<Extract<HomeFeedItem, { kind: "coupon" }>>;
    expect(zeroPercent.value).toBeNull();
    expect(floatCash.value).toBeNull();
    expect(zeroCash.value).toBeNull();
    expect(badCurrency.value).toBeNull();
    expect(badMinSpend.minSpend).toBeNull();
  });

  it("given image URLs > keeps https, upgrades http, and drops other schemes", () => {
    const items = parseHomeFeedResponse({
      items: [
        coupon({ id: "a", imageUrl: "http://cdn.example.com/a.png", logoUrl: "javascript:alert(1)" }),
        coupon({ id: "b", imageUrl: "data:image/png;base64,AAAA", logoUrl: "https://u:p@cdn.example.com" }),
      ],
      nextCursor: null,
      snapshotAt: null,
    })?.items;
    expect(items?.[0]?.imageUrl).toBe("https://cdn.example.com/a.png");
    expect(items?.[0]?.logoUrl).toBeNull();
    expect(items?.[1]?.imageUrl).toBeNull();
    expect(items?.[1]?.logoUrl).toBeNull();
  });

  it("given an opaque cursor > passes it through untouched, and ends paging on a malformed one", () => {
    // A future server cursor version must keep working: the client never decodes it.
    const future = "eyJ2IjoyLCJ4Ijp0cnVlfQ";
    expect(parseHomeFeedResponse({ items: [], nextCursor: future, snapshotAt: null })?.nextCursor).toBe(
      future,
    );
    for (const bad of ["", "a=b", "has space", "x".repeat(513), 42]) {
      expect(parseHomeFeedResponse({ items: [], nextCursor: bad, snapshotAt: null })?.nextCursor).toBeNull();
    }
  });

  it("given sponsored flags and bad dates > sponsored only on literal true, unparseable endsAt is null", () => {
    const items = parseHomeFeedResponse({
      items: [
        brand({ id: "a", sponsored: "true" }),
        brand({ id: "b", sponsored: true }),
        coupon({ id: "c", endsAt: "2026-10-17" }),
        deal({ id: "d", endsAt: "not a date" }),
      ],
      nextCursor: null,
      snapshotAt: null,
    })?.items;
    expect(items?.map((item) => item.sponsored)).toEqual([false, true, false, false]);
    expect((items?.[2] as { endsAt: string | null }).endsAt).toBeNull();
    expect((items?.[3] as { endsAt: string | null }).endsAt).toBeNull();
  });

  it("given more rows than the server may send > keeps at most one max page", () => {
    const parsed = parseHomeFeedResponse({ items: numbered("x", 45), nextCursor: null, snapshotAt: null });
    expect(parsed?.items).toHaveLength(30);
  });
});

describe("flattenHomeFeedPages", () => {
  it("numbers cards 1-based, remembers their page, and dedupes across pages and exclusions", () => {
    const flat = flattenHomeFeedPages(
      [
        page([coupon({ id: "a" }), deal({ id: "b" }), brand({ id: "promoted-brand" })], "c1"),
        page([coupon({ id: "a" }), brand({ id: "c" })]),
      ],
      { excludeIds: new Set(["promoted-brand"]), now: NOW },
    );
    expect(flat.entries.map((entry) => [entry.item.id, entry.position, entry.pageIndex])).toEqual([
      ["a", 1, 0],
      ["b", 2, 0],
      ["c", 3, 1],
    ]);
    expect(flat.trailingEmptyPages).toBe(0);
    expect(flat.capped).toBe(false);
  });

  it("keeps the same id in different kinds apart", () => {
    const flat = flattenHomeFeedPages([page([coupon({ id: "same" }), deal({ id: "same" })])], {
      excludeIds: new Set(),
      now: NOW,
    });
    expect(flat.entries.map((entry) => entry.key)).toEqual(["coupon:same", "deal:same"]);
  });

  it("drops rows that already ended by the device clock", () => {
    const flat = flattenHomeFeedPages(
      [page([coupon({ id: "ended", endsAt: "2026-10-15T02:59:59Z" }), coupon({ id: "live" })])],
      { excludeIds: new Set(), now: NOW },
    );
    expect(flat.entries.map((entry) => entry.item.id)).toEqual(["live"]);
  });

  it("counts consecutive fully deduped pages at the tail", () => {
    const flat = flattenHomeFeedPages(
      [page([coupon({ id: "a" })], "c1"), page([coupon({ id: "a" })], "c2"), page([coupon({ id: "a" })], "c3")],
      { excludeIds: new Set(), now: NOW },
    );
    expect(flat.entries).toHaveLength(1);
    expect(flat.trailingEmptyPages).toBe(2);
  });

  it("stops at the 60-card client cap", () => {
    const flat = flattenHomeFeedPages(
      [page(numbered("p0", 30), "c1"), page(numbered("p1", 30), "c2"), page(numbered("p2", 30), "c3")],
      { excludeIds: new Set(), now: NOW },
    );
    expect(flat.entries).toHaveLength(HOME_FEED_CLIENT_MAX_ITEMS);
    expect(flat.entries.at(-1)?.position).toBe(60);
    expect(flat.capped).toBe(true);
  });
});

describe("reuseStableEntries", () => {
  it("keeps unchanged entry objects across an append so memoised cards skip re-rendering", () => {
    const first = page([coupon({ id: "a" }), coupon({ id: "b" })], "c1");
    const second = page([coupon({ id: "c" })]);
    const before = flattenHomeFeedPages([first], { excludeIds: new Set(), now: NOW }).entries;
    const after = flattenHomeFeedPages([first, second], { excludeIds: new Set(), now: NOW }).entries;
    const stable = reuseStableEntries(before, after);
    expect(stable[0]).toBe(before[0]);
    expect(stable[1]).toBe(before[1]);
    expect(stable[2]).toBe(after[2]);
    // Nothing changed at all: the previous array itself comes back.
    expect(reuseStableEntries(stable, flattenHomeFeedPages([first, second], {
      excludeIds: new Set(),
      now: NOW,
    }).entries)).toBe(stable);
  });

  it("replaces an entry whose position moved (an exclusion landed above it)", () => {
    const only = page([coupon({ id: "a" }), coupon({ id: "b" })]);
    const before = flattenHomeFeedPages([only], { excludeIds: new Set(), now: NOW }).entries;
    const after = flattenHomeFeedPages([only], { excludeIds: new Set(["a"]), now: NOW }).entries;
    const stable = reuseStableEntries(before, after);
    expect(stable).toHaveLength(1);
    expect(stable[0]).not.toBe(before[1]);
    expect(stable[0]?.position).toBe(1);
  });
});

describe("paging rules", () => {
  it("uses the contract's page size and a two-hop auto-skip", () => {
    expect(HOME_FEED_PAGE_SIZE).toBe(20);
    expect(HOME_FEED_MAX_AUTO_HOPS).toBe(2);
    expect(HOME_FEED_NEAR_END_VIEWPORTS).toBe(1.5);
  });

  it("hops past at most two fully deduped pages in a row", () => {
    const base = { hasNextPage: true, capped: false, pagesLoaded: 1 };
    expect(shouldAutoHop({ ...base, trailingEmptyPages: 0 })).toBe(false);
    expect(shouldAutoHop({ ...base, trailingEmptyPages: 1 })).toBe(true);
    expect(shouldAutoHop({ ...base, pagesLoaded: 2, trailingEmptyPages: 2 })).toBe(true);
    expect(shouldAutoHop({ ...base, pagesLoaded: 3, trailingEmptyPages: 3 })).toBe(false);
    expect(shouldAutoHop({ ...base, trailingEmptyPages: 1, hasNextPage: false })).toBe(false);
    expect(shouldAutoHop({ ...base, trailingEmptyPages: 1, capped: true })).toBe(false);
    expect(
      shouldAutoHop({ ...base, trailingEmptyPages: 1, pagesLoaded: HOME_FEED_MAX_PAGES }),
    ).toBe(false);
  });

  it("ends on the cap first, then on server exhaustion, then on the page ceiling", () => {
    expect(resolveHomeFeedEnd({ capped: true, lastPageHasNext: true, pagesLoaded: 3 })).toBe("cap");
    expect(resolveHomeFeedEnd({ capped: false, lastPageHasNext: false, pagesLoaded: 1 })).toBe(
      "exhausted",
    );
    expect(
      resolveHomeFeedEnd({ capped: false, lastPageHasNext: true, pagesLoaded: HOME_FEED_MAX_PAGES }),
    ).toBe("cap");
    expect(resolveHomeFeedEnd({ capped: false, lastPageHasNext: true, pagesLoaded: 2 })).toBeNull();
  });
});

describe("resolveHomeFeedView", () => {
  const input = (overrides: Partial<HomeFeedViewInput>): HomeFeedViewInput => ({
    live: true,
    pages: [],
    firstPageError: null,
    nextPageError: null,
    isFetchingNextPage: false,
    excludeIds: new Set(),
    now: NOW,
    ...overrides,
  });

  it("is hidden when not live, and when page 1 is empty", () => {
    expect(resolveHomeFeedView(input({ live: false })).status).toBe("hidden");
    expect(resolveHomeFeedView(input({ pages: [page([])] })).status).toBe("hidden");
  });

  it("loads, then reports page 1 failures as error or offline", () => {
    expect(resolveHomeFeedView(input({})).status).toBe("loading");
    expect(resolveHomeFeedView(input({ firstPageError: "error" })).status).toBe("error");
    expect(resolveHomeFeedView(input({ firstPageError: "offline" })).status).toBe("offline");
  });

  it("keeps the shimmer while a fully deduped page 1 hops, and hides once hops run out", () => {
    const hopping = resolveHomeFeedView(
      input({ pages: [page([coupon({ id: "seen" })], "c1")], excludeIds: new Set(["seen"]) }),
    );
    expect(hopping).toMatchObject({ status: "loading", autoHop: true });

    const spent = resolveHomeFeedView(
      input({
        pages: [
          page([coupon({ id: "seen" })], "c1"),
          page([coupon({ id: "seen" })], "c2"),
          page([coupon({ id: "seen" })], "c3"),
        ],
        excludeIds: new Set(["seen"]),
      }),
    );
    expect(spent).toMatchObject({ status: "hidden", autoHop: false });
  });

  it("maps the footer: loading more, next-page failures, end, or ready for more", () => {
    const one = [page([coupon({ id: "a" })], "c1")];
    expect(resolveHomeFeedView(input({ pages: one })).footer).toBe("none");
    expect(resolveHomeFeedView(input({ pages: one })).canLoadMore).toBe(true);
    expect(resolveHomeFeedView(input({ pages: one, isFetchingNextPage: true })).footer).toBe(
      "loadingMore",
    );
    const failed = resolveHomeFeedView(input({ pages: one, nextPageError: "error" }));
    expect(failed).toMatchObject({ footer: "error", canLoadMore: false });
    expect(resolveHomeFeedView(input({ pages: one, nextPageError: "offline" })).footer).toBe(
      "offline",
    );
    const done = resolveHomeFeedView(input({ pages: [page([coupon({ id: "a" })])] }));
    expect(done).toMatchObject({ footer: "end", endReason: "exhausted", canLoadMore: false });
  });

  it("reports the cap once 60 cards render, even when the server has more", () => {
    const view = resolveHomeFeedView(
      input({
        pages: [page(numbered("p0", 30), "c1"), page(numbered("p1", 30), "c2")],
      }),
    );
    expect(view).toMatchObject({ footer: "end", endReason: "cap", canLoadMore: false });
    expect(view.entries).toHaveLength(60);
  });
});

describe("scroll geometry", () => {
  const event = (y: number, viewport = 800, content = 5000) => ({
    contentOffset: { x: 0, y },
    contentSize: { height: content, width: 390 },
    layoutMeasurement: { height: viewport, width: 390 },
  });

  it("isNearScrollEnd > true within the given viewports of the end, false otherwise", () => {
    // 5000 - (3000 + 800) = 1200 <= 1.5 * 800
    expect(isNearScrollEnd(event(3000), 1.5)).toBe(true);
    // 5000 - (2900 + 800) = 1300 > 1200
    expect(isNearScrollEnd(event(2900), 1.5)).toBe(false);
    expect(isNearScrollEnd(event(4200), 0)).toBe(true);
  });

  it("isNearScrollEnd > never fires on a missing or degenerate event", () => {
    expect(isNearScrollEnd(null, 1.5)).toBe(false);
    expect(isNearScrollEnd(undefined, 1.5)).toBe(false);
    expect(isNearScrollEnd(event(Number.NaN), 1.5)).toBe(false);
    expect(isNearScrollEnd(event(0, 0), 1.5)).toBe(false);
    expect(isNearScrollEnd(event(0, 800, 0), 1.5)).toBe(false);
  });

  it("isFeedInView > counts the feed seen once its top edge is on screen", () => {
    // Feed is the last 3000dp: top at 2000; the viewport bottom must pass 2000 + 48.
    expect(isFeedInView(event(1200), 3000)).toBe(false);
    expect(isFeedInView(event(1300), 3000)).toBe(true);
    expect(isFeedInView(event(1300), 0)).toBe(false);
    expect(isFeedInView(null, 3000)).toBe(false);
  });
});

describe("card copy", () => {
  it("formatFeedMoney > integer minor units only, baht sign for THB, code prefix otherwise", () => {
    expect(formatFeedMoney({ amountMinor: 2000, currency: "THB" })).toBe("฿20");
    expect(formatFeedMoney({ amountMinor: 2050, currency: "THB" })).toBe("฿20.50");
    expect(formatFeedMoney({ amountMinor: 2005, currency: "THB" })).toBe("฿20.05");
    expect(formatFeedMoney({ amountMinor: 123456700, currency: "THB" })).toBe("฿1,234,567");
    expect(formatFeedMoney({ amountMinor: 1500, currency: "USD" })).toBe("USD 15");
    expect(formatFeedMoney({ amountMinor: 0, currency: "THB" })).toBeNull();
    expect(formatFeedMoney({ amountMinor: 12.5, currency: "THB" })).toBeNull();
  });

  it("feedPromoLabel > only server numbers, 'Code' when only a code exists, nothing else", () => {
    const [cash, percent, fraction, codeOnly, none, dealCode, brandItem] = page([
      coupon({ id: "a" }),
      coupon({ id: "b", value: { type: "percent", percent: 10 } }),
      coupon({ id: "c", value: { type: "percent", percent: 12.5 } }),
      coupon({ id: "d", value: null, hasCode: true }),
      coupon({ id: "e", value: { type: "percent", percent: 0 }, hasCode: false }),
      deal({ id: "f", hasCode: true }),
      brand(),
    ]).items;
    expect(feedPromoLabel(cash, tc)).toBe("฿20 off");
    expect(feedPromoLabel(percent, tc)).toBe("10% off");
    expect(feedPromoLabel(fraction, tc)).toBe("12.5% off");
    expect(feedPromoLabel(codeOnly, tc)).toBe("Code");
    expect(feedPromoLabel(none, tc)).toBeNull();
    expect(feedPromoLabel(dealCode, tc)).toBe("Code");
    expect(feedPromoLabel(brandItem, tc)).toBeNull();
  });

  it("feedPromoLabel > a tiny percent that cuts to 0% never reads '0% off'", () => {
    const [tinyWithCode, tinyNoCode, smallest, belowSmallest] = page([
      coupon({ id: "t1", value: { type: "percent", percent: 0.004 }, hasCode: true }),
      coupon({ id: "t2", value: { type: "percent", percent: 0.004 }, hasCode: false }),
      coupon({ id: "t3", value: { type: "percent", percent: 0.01 } }),
      coupon({ id: "t4", value: { type: "percent", percent: 0.009 }, hasCode: false }),
    ]).items;
    expect(feedPromoLabel(tinyWithCode, tc)).toBe("Code");
    expect(feedPromoLabel(tinyNoCode, tc)).toBeNull();
    expect(feedPromoLabel(smallest, tc)).toBe("0.01% off");
    // #3106: cut, never rounded up to 0.01%.
    expect(feedPromoLabel(belowSmallest, tc)).toBeNull();
  });

  it("feedPromoLabel > a percent past 2 decimals is cut, never rounded (#3106)", () => {
    const [cut] = page([coupon({ id: "p1", value: { type: "percent", percent: 24.958 } })]).items;
    expect(feedPromoLabel(cut, tc)).toBe("24.95% off");
  });

  it("feedExpiryLabel > counts Bangkok days to the last valid moment", () => {
    expect(feedExpiryLabel("2026-10-15T16:59:59Z", NOW, tc)).toBe("Ends today");
    // Ends exactly at Bangkok midnight: the last valid day is still today.
    expect(feedExpiryLabel("2026-10-15T17:00:00Z", NOW, tc)).toBe("Ends today");
    expect(feedExpiryLabel("2026-10-15T17:00:01Z", NOW, tc)).toBe("Ends tomorrow");
    expect(feedExpiryLabel("2026-10-18T16:59:59Z", NOW, tc)).toBe("Ends in 3 days");
    expect(feedExpiryLabel("2026-10-19T16:59:59Z", NOW, tc)).toBeNull();
    expect(feedExpiryLabel("2026-10-15T02:00:00Z", NOW, tc)).toBeNull();
    expect(feedExpiryLabel(null, NOW, tc)).toBeNull();
  });

  it("feedExpiryLabel > rolls over at 17:00Z, month end and year end", () => {
    const beforeMidnight = Date.parse("2026-12-31T16:59:59Z");
    const afterMidnight = Date.parse("2026-12-31T17:00:00Z");
    expect(feedExpiryLabel("2027-01-01T16:59:59Z", beforeMidnight, tc)).toBe("Ends tomorrow");
    expect(feedExpiryLabel("2027-01-01T16:59:59Z", afterMidnight, tc)).toBe("Ends today");
    expect(feedExpiryLabel("2026-11-01T16:59:59Z", Date.parse("2026-10-31T10:00:00Z"), tc)).toBe(
      "Ends tomorrow",
    );
  });

  it("feedItemMeta > min spend and expiry for coupons, rate for brands, never an invented figure", () => {
    const [withBoth, noMinSpend, dealItem, brandItem, zeroRate] = page([
      coupon({ id: "a" }),
      coupon({ id: "b", minSpend: null, endsAt: null }),
      deal({ endsAt: "2026-10-16T16:59:59Z" }),
      brand(),
      brand({ id: "z", cashbackRate: "0%" }),
    ]).items;
    expect(feedItemMeta(withBoth, NOW, tc)).toEqual({
      kind: "text",
      text: "Min. spend ฿300 · Ends in 2 days",
    });
    expect(feedItemMeta(noMinSpend, NOW, tc)).toBeNull();
    expect(feedItemMeta(dealItem, NOW, tc)).toEqual({ kind: "text", text: "Ends tomorrow" });
    expect(feedItemMeta(brandItem, NOW, tc)).toEqual({ kind: "rate", rate: "8%" });
    expect(feedItemMeta(zeroRate, NOW, tc)).toBeNull();
  });

  it("feedCardAccessibilityLabel > reads brand, title, tag and meta, plus Ad only when sponsored", () => {
    const [item, sponsoredBrand, titled] = page([
      coupon(),
      brand({ sponsored: true }),
      brand({ id: "t", title: "Gadgets week" }),
    ]).items;
    expect(feedCardAccessibilityLabel(item, NOW, tc)).toBe(
      "Siam Mall, ฿20 off orders over ฿300, ฿20 off, Min. spend ฿300 · Ends in 2 days",
    );
    // The title repeats the brand: read once. Never ends in "cashback", so a feed
    // card cannot double the e2e shop-row journey match (shopShelfAccessibilityLabel rule).
    expect(feedCardAccessibilityLabel(sponsoredBrand, NOW, tc)).toBe("Tech Hub, Up to 8%, Ad");
    expect(feedCardAccessibilityLabel(titled, NOW, tc)).toBe("Tech Hub, Gadgets week, Up to 8%");
  });
});

describe("homeFeedApi", () => {
  it("buildHomeFeedPath > country, opaque cursor and clamped limit", () => {
    expect(buildHomeFeedPath({ country: "TH", cursor: null })).toBe("/offer/home-feed?country=TH&limit=20");
    expect(buildHomeFeedPath({ country: null, cursor: "abc_-1", limit: 99 })).toBe(
      "/offer/home-feed?cursor=abc_-1&limit=30",
    );
    expect(buildHomeFeedPath({ country: "VN", cursor: null, limit: 0 })).toBe(
      "/offer/home-feed?country=VN&limit=1",
    );
  });

  it("isHomeFeedLive > needs the flag, backend data and an API URL (fixtures mode stays empty)", () => {
    const base = { accountDataSource: "backend" as const, apiUrl: "https://api.example.com", flagEnabled: true };
    expect(isHomeFeedLive(base)).toBe(true);
    expect(isHomeFeedLive({ ...base, flagEnabled: false })).toBe(false);
    expect(isHomeFeedLive({ ...base, accountDataSource: "fixtures" })).toBe(false);
    expect(isHomeFeedLive({ ...base, accountDataSource: "disabled" })).toBe(false);
    expect(isHomeFeedLive({ ...base, apiUrl: "  " })).toBe(false);
  });

  it("fetchHomeFeedPage > GETs the path with the abort signal and parses the body", async () => {
    const get = vi.fn().mockResolvedValue({ items: [coupon()], nextCursor: "n1", snapshotAt: null });
    const controller = new AbortController();
    const result = await fetchHomeFeedPage({ get }, { country: "TH", cursor: "c0", signal: controller.signal });
    expect(get).toHaveBeenCalledWith("/offer/home-feed?country=TH&cursor=c0&limit=20", {
      signal: controller.signal,
    });
    expect(result.items).toHaveLength(1);
    expect(result.nextCursor).toBe("n1");
  });

  it("fetchHomeFeedPage > a malformed body is a typed failure, not a crash later", async () => {
    const get = vi.fn().mockResolvedValue("<html>proxy error</html>");
    await expect(fetchHomeFeedPage({ get }, { country: "TH", cursor: null })).rejects.toBeInstanceOf(
      HomeFeedRequestError,
    );
  });

  it("isHomeFeedOfflineError > only the client's network failure counts as offline", () => {
    expect(isHomeFeedOfflineError(new ApiError("Network request failed", 0, "NETWORK_ERROR"))).toBe(true);
    expect(isHomeFeedOfflineError(new ApiError("Server error", 500))).toBe(false);
    expect(isHomeFeedOfflineError(new ApiError("Session", 0, "SESSION_STORE_UNAVAILABLE"))).toBe(false);
    expect(isHomeFeedOfflineError(new HomeFeedRequestError("malformed"))).toBe(false);
  });
});

describe("copy", () => {
  it("every copy key resolves to Thai and Vietnamese in the shipped catalogs", () => {
    // I-i18n merged the pending TH/VI lines into mobile-overlay.{en,th,vi}.json,
    // so no key may fall back to English. i18n-screen-copy-coverage walks the
    // same keys and also checks placeholders.
    const missing = MORE_FEED_COPY_KEYS.filter(
      (key) => translateCopy(key, "th") === key || translateCopy(key, "vi") === key,
    );
    expect(missing).toEqual([]);
  });
});
