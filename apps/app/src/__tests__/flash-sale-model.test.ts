import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { findForbiddenEngagementFields, type FlashSaleItem } from "@gogocash/contracts";

import {
  buildFlashSaleCurrentPath,
  fetchFlashSaleCurrent,
  FlashSaleFetchError,
} from "@mobile/screens/home/flashSale/flashSaleApi";
import {
  dismissFlashSaleCampaign,
  FLASH_SALE_DISMISSAL_STORAGE_KEY,
  hydrateFlashSaleDismissals,
  isFlashSaleCampaignDismissed,
  resetFlashSaleDismissalsForTests,
  setFlashSaleDismissalStoreForTests,
  type FlashSaleDismissalStore,
} from "@mobile/screens/home/flashSale/flashSaleDismissal";
import {
  FLASH_BAR_ARROW_DISC,
  FLASH_BAR_CLOSE_HIT,
  FLASH_BAR_DOCK_TOP_ROOM,
  FLASH_BAR_HEIGHT,
  FLASH_SALE_CHIP_GROUND,
  FLASH_SALE_CHIP_INK,
  flashSaleBarAccessibilityLabel,
  flashSaleBarOverlayEstimate,
  flashSaleBoundaryDeviceMs,
  flashSaleBrandAccessibilityLabel,
  flashSaleBrandRate,
  flashSaleClaimedPct,
  flashSaleItemAccessibilityLabel,
  flashSaleItemHref,
  flashSalePromise,
  flashSaleServerOffsetMs,
  flashSaleUpcomingAccessibilityLabel,
  formatFlashSaleCountdown,
  formatFlashSaleDuration,
  formatFlashSalePromoValue,
  formatFlashSaleStart,
  msUntilNextCountdownTick,
  parseFlashSaleCurrentResponse,
  resolveFlashSaleView,
  type FlashSaleSnapshot,
} from "@mobile/screens/home/flashSale/flashSaleModel";
import { FLASH_SALE_COPY_STRINGS } from "@mobile/screens/home/flashSale/flashSaleCopy";

/** English passthrough with `{placeholder}` filling, like the render stub. */
const tc = (english: string, values?: Readonly<Record<string, string | number>>) =>
  values
    ? english.replace(/\{(\w+)\}/g, (token, key: string) =>
        values[key] === undefined ? token : String(values[key]),
      )
    : english;

const HOUR = 3_600_000;
const MINUTE = 60_000;
const SERVER_NOW = "2026-09-27T10:00:00.000Z";
const SERVER_NOW_MS = Date.parse(SERVER_NOW);

const liveItem = {
  kind: "coupon",
  id: "c1",
  brandId: "offer-1",
  brandName: "Siam Mall",
  logoUrl: "https://media.gogocash.co/logo.png",
  imageUrl: "https://media.gogocash.co/banner.webp",
  title: "฿20 off orders over ฿300",
  value: { type: "cash", amountMinor: 2000, currency: "THB" },
};

function livePayload(overrides: Record<string, unknown> = {}) {
  return {
    status: "live",
    serverNow: SERVER_NOW,
    campaign: {
      id: "fs-1",
      title: "Payday Flash Sale",
      subtitle: "Up to 50% off at partner brands",
      startsAt: "2026-09-27T09:00:00.000Z",
      endsAt: "2026-09-27T11:22:18.000Z",
      items: [liveItem],
    },
    ...overrides,
  };
}

function snapshotOf(payload: unknown, receivedAtMs: number): FlashSaleSnapshot {
  const response = parseFlashSaleCurrentResponse(payload);
  if (!response) throw new Error("fixture payload did not parse");
  return { response, receivedAtMs };
}

describe("parseFlashSaleCurrentResponse", () => {
  it("accepts none, upcoming and live bodies with an explicit-offset serverNow", () => {
    expect(
      parseFlashSaleCurrentResponse({ status: "none", serverNow: SERVER_NOW, campaign: null }),
    ).toEqual({ status: "none", serverNow: SERVER_NOW, campaign: null });

    const upcoming = parseFlashSaleCurrentResponse({
      status: "upcoming",
      serverNow: SERVER_NOW,
      campaign: {
        id: "fs-2",
        title: "Midnight deals",
        subtitle: null,
        startsAt: "2026-09-27T17:00:00.000Z",
        endsAt: "2026-09-27T20:00:00.000Z",
      },
    });
    expect(upcoming?.status).toBe("upcoming");
    expect(upcoming?.campaign?.items).toBeUndefined();

    const live = parseFlashSaleCurrentResponse(livePayload());
    expect(live?.campaign?.items).toHaveLength(1);
    expect(live?.campaign?.items?.[0]).toEqual(liveItem);
  });

  it("rejects bodies it cannot trust instead of defaulting any field", () => {
    for (const bad of [
      null,
      "live",
      [],
      { status: "live" },
      { status: "sold_out", serverNow: SERVER_NOW, campaign: null },
      { status: "none", serverNow: "2026-09-27T10:00:00", campaign: null },
      { status: "none", serverNow: 1727431200000, campaign: null },
      livePayload({ campaign: null }),
      livePayload({ campaign: { ...livePayload().campaign, id: "" } }),
      livePayload({ campaign: { ...livePayload().campaign, title: "   " } }),
      livePayload({ campaign: { ...livePayload().campaign, endsAt: "2026-09-27T09:00:00.000Z" } }),
      livePayload({ campaign: { ...livePayload().campaign, startsAt: "yesterday" } }),
    ]) {
      expect(parseFlashSaleCurrentResponse(bad)).toBeNull();
    }
  });

  it("drops invalid items, never shows a zero value, and keeps only https images", () => {
    const parsed = parseFlashSaleCurrentResponse(
      livePayload({
        campaign: {
          ...livePayload().campaign,
          items: [
            liveItem,
            { ...liveItem, id: "zero-pct", value: { type: "percent", percent: 0 } },
            { ...liveItem, id: "zero-cash", value: { type: "cash", amountMinor: 0, currency: "THB" } },
            { ...liveItem, id: "float-cash", value: { type: "cash", amountMinor: 20.5, currency: "THB" } },
            { ...liveItem, id: "http-image", imageUrl: "http://media.gogocash.co/a.png", logoUrl: "javascript:alert(1)" },
            { ...liveItem, id: "no-brand", brandId: "" },
            { ...liveItem, id: "bad-kind", kind: "offer" },
            { ...liveItem, id: "pct-over", claimedPct: 140 },
            { ...liveItem, id: "pct-ok", claimedPct: 42.4 },
            "not-an-item",
          ],
        },
      }),
    );
    const items = parsed?.campaign?.items ?? [];
    expect(items.map((item) => item.id)).toEqual([
      "c1",
      "zero-pct",
      "zero-cash",
      "float-cash",
      "http-image",
      "pct-over",
      "pct-ok",
    ]);
    const byId = new Map(items.map((item) => [item.id, item]));
    expect(byId.get("zero-pct")?.value).toBeNull();
    expect(byId.get("zero-cash")?.value).toBeNull();
    expect(byId.get("float-cash")?.value).toBeNull();
    expect(byId.get("http-image")?.imageUrl).toBeNull();
    expect(byId.get("http-image")?.logoUrl).toBeNull();
    expect(byId.get("pct-over")?.claimedPct).toBeUndefined();
    expect(byId.get("pct-ok")?.claimedPct).toBe(42.4);
  });

  it("never carries a forbidden field through, even when the server sends one", () => {
    const parsed = parseFlashSaleCurrentResponse(
      livePayload({
        campaign: {
          ...livePayload().campaign,
          trackingLink: "https://tracker.example/x",
          items: [
            {
              ...liveItem,
              tracking_link: "https://tracker.example/y",
              destinationUrl: "https://shop.example/z",
              code: "SIAM20",
            },
          ],
        },
      }),
    );
    expect(findForbiddenEngagementFields(parsed)).toEqual([]);
  });

  it("caps items at 12 and treats an over-long subtitle as absent", () => {
    const parsed = parseFlashSaleCurrentResponse(
      livePayload({
        campaign: {
          ...livePayload().campaign,
          subtitle: "x".repeat(61),
          items: Array.from({ length: 15 }, (_, index) => ({ ...liveItem, id: `c${index}` })),
        },
      }),
    );
    expect(parsed?.campaign?.items).toHaveLength(12);
    expect(parsed?.campaign?.subtitle).toBeNull();
  });
});

describe("server-clock countdown", () => {
  it("measures the same time left whatever the device clock says", () => {
    const payload = livePayload();
    // Accurate device, device one hour fast, device three hours slow.
    for (const skew of [0, HOUR, -3 * HOUR]) {
      const receivedAt = SERVER_NOW_MS + skew;
      const snapshot = snapshotOf(payload, receivedAt);
      expect(flashSaleServerOffsetMs(snapshot) + skew).toBe(0);
      // Ten seconds later on the (skewed) device clock.
      const view = resolveFlashSaleView(snapshot, receivedAt + 10_000);
      expect(view.kind).toBe("live");
      if (view.kind !== "live") continue;
      expect(view.remainingMs).toBe(HOUR + 22 * MINUTE + 18_000 - 10_000);
    }
  });

  it("goes live → ended at the server end instant, and places the boundary on the device clock", () => {
    const skew = 2 * HOUR;
    const snapshot = snapshotOf(livePayload(), SERVER_NOW_MS + skew);
    const endsAtServer = Date.parse("2026-09-27T11:22:18.000Z");
    const boundary = flashSaleBoundaryDeviceMs(snapshot);
    expect(boundary).toBe(endsAtServer + skew);
    expect(resolveFlashSaleView(snapshot, boundary! - 1).kind).toBe("live");
    expect(resolveFlashSaleView(snapshot, boundary!).kind).toBe("ended");
  });

  it("treats none, an empty live campaign, and a far-future upcoming one as nothing to show", () => {
    expect(
      resolveFlashSaleView(
        snapshotOf({ status: "none", serverNow: SERVER_NOW, campaign: null }, SERVER_NOW_MS),
        SERVER_NOW_MS,
      ).kind,
    ).toBe("none");
    const empty = snapshotOf(
      livePayload({ campaign: { ...livePayload().campaign, items: [] } }),
      SERVER_NOW_MS,
    );
    expect(resolveFlashSaleView(empty, SERVER_NOW_MS).kind).toBe("none");
    const far = snapshotOf(
      {
        status: "upcoming",
        serverNow: SERVER_NOW,
        campaign: {
          id: "fs-far",
          title: "Later",
          subtitle: null,
          startsAt: "2026-09-28T10:00:01.000Z",
          endsAt: "2026-09-28T12:00:00.000Z",
        },
      },
      SERVER_NOW_MS,
    );
    expect(resolveFlashSaleView(far, SERVER_NOW_MS).kind).toBe("none");
    expect(resolveFlashSaleView(null, SERVER_NOW_MS).kind).toBe("none");
  });

  it("keeps an upcoming campaign upcoming, with the start as its boundary", () => {
    const snapshot = snapshotOf(
      {
        status: "upcoming",
        serverNow: SERVER_NOW,
        campaign: {
          id: "fs-2",
          title: "Midnight deals",
          subtitle: null,
          startsAt: "2026-09-27T17:00:00.000Z",
          endsAt: "2026-09-27T20:00:00.000Z",
        },
      },
      SERVER_NOW_MS,
    );
    const view = resolveFlashSaleView(snapshot, SERVER_NOW_MS);
    expect(view.kind).toBe("upcoming");
    expect(flashSaleBoundaryDeviceMs(snapshot)).toBe(Date.parse("2026-09-27T17:00:00.000Z"));
    // Past the start and not yet re-read: still upcoming, never guessed live.
    expect(resolveFlashSaleView(snapshot, Date.parse("2026-09-27T17:00:05.000Z")).kind).toBe(
      "upcoming",
    );
    // Past the end: nothing to show.
    expect(resolveFlashSaleView(snapshot, Date.parse("2026-09-27T20:00:00.000Z")).kind).toBe(
      "ended",
    );
  });

  it("formats the chip as HH:MM:SS, rounding up to the next whole second", () => {
    expect(formatFlashSaleCountdown(HOUR + 22 * MINUTE + 18_000)).toBe("01:22:18");
    expect(formatFlashSaleCountdown(HOUR + 22 * MINUTE + 17_001)).toBe("01:22:18");
    expect(formatFlashSaleCountdown(999)).toBe("00:00:01");
    expect(formatFlashSaleCountdown(0)).toBe("00:00:00");
    expect(formatFlashSaleCountdown(-5_000)).toBe("00:00:00");
    expect(formatFlashSaleCountdown(48 * HOUR)).toBe("48:00:00");
    expect(formatFlashSaleCountdown(Number.NaN)).toBe("00:00:00");
  });

  it("aims the next tick at the following whole second", () => {
    expect(msUntilNextCountdownTick(5_000)).toBe(1_000);
    expect(msUntilNextCountdownTick(5_250)).toBe(250);
    expect(msUntilNextCountdownTick(1)).toBe(1);
  });

  it("speaks the time left in words, minute-precise", () => {
    expect(formatFlashSaleDuration(HOUR + 22 * MINUTE + 18_000, tc)).toBe("1 hour 22 minutes");
    expect(formatFlashSaleDuration(2 * HOUR, tc)).toBe("2 hours");
    expect(formatFlashSaleDuration(MINUTE, tc)).toBe("1 minute");
    expect(formatFlashSaleDuration(59_000, tc)).toBe("less than a minute");
    expect(flashSaleBarAccessibilityLabel(HOUR + 22 * MINUTE + 18_000, tc)).toBe(
      "Flash Sale, ends in 1 hour 22 minutes, opens deals",
    );
  });

  it("says when an upcoming sale starts in the reader's clock, naming tomorrow", () => {
    // 09:00 Bangkok, read at 03:00 Bangkok the same day.
    expect(
      formatFlashSaleStart(
        Date.parse("2026-09-27T02:00:00.000Z"),
        Date.parse("2026-09-26T20:00:00.000Z"),
        "en",
        "Asia/Bangkok",
        tc,
      ),
    ).toBe("Flash Sale starts at 09:00");
    // 01:00 Bangkok tomorrow, read at 17:00 Bangkok.
    expect(
      formatFlashSaleStart(
        Date.parse("2026-09-27T18:00:00.000Z"),
        Date.parse("2026-09-27T10:00:00.000Z"),
        "en",
        "Asia/Bangkok",
        tc,
      ),
    ).toBe("Flash Sale starts tomorrow at 01:00");
    expect(
      formatFlashSaleStart(
        Date.parse("2026-09-27T18:00:00.000Z"),
        Date.parse("2026-09-27T10:00:00.000Z"),
        "en",
        "Asia/Bangkok",
        tc,
        "short",
      ),
    ).toBe("Starts tomorrow at 01:00");
    expect(flashSaleUpcomingAccessibilityLabel("Flash Sale starts at 09:00", tc)).toBe(
      "Flash Sale starts at 09:00, opens deals",
    );
  });

  it("promises 'today only' only for a sale that really ends today", () => {
    const now = Date.parse("2026-09-27T03:00:00.000Z"); // 10:00 Bangkok
    const campaign = {
      id: "fs",
      title: "t",
      subtitle: null,
      startsAt: "2026-09-27T02:00:00.000Z",
      endsAt: "2026-09-27T12:00:00.000Z", // 19:00 Bangkok
    };
    expect(flashSalePromise(campaign, now, "Asia/Bangkok", tc)).toBe(
      "Limited-time deals, today only",
    );
    expect(
      flashSalePromise({ ...campaign, endsAt: "2026-09-28T12:00:00.000Z" }, now, "Asia/Bangkok", tc),
    ).toBe("Limited-time deals");
    expect(
      flashSalePromise({ ...campaign, subtitle: "Admin promise" }, now, "Asia/Bangkok", tc),
    ).toBe("Admin promise");
  });
});

describe("item presentation", () => {
  it("formats only real server values from integer minor units", () => {
    expect(formatFlashSalePromoValue({ type: "percent", percent: 10 })).toBe("10%");
    expect(formatFlashSalePromoValue({ type: "percent", percent: 12.5 })).toBe("12.5%");
    expect(formatFlashSalePromoValue({ type: "cash", amountMinor: 2000, currency: "THB" })).toBe(
      "฿20",
    );
    expect(formatFlashSalePromoValue({ type: "cash", amountMinor: 2050, currency: "THB" })).toBe(
      "฿20.50",
    );
    expect(
      formatFlashSalePromoValue({ type: "cash", amountMinor: 123_456_700, currency: "VND" }),
    ).toBe("₫1,234,567");
    expect(formatFlashSalePromoValue({ type: "cash", amountMinor: 2000, currency: "JPY" })).toBe(
      "JPY 20",
    );
    expect(formatFlashSalePromoValue(null)).toBeNull();
    expect(formatFlashSalePromoValue({ type: "percent", percent: 0 } as never)).toBeNull();
    // Displayable (> 0) upstream but cuts to "0%": no "0% off" tag. #3106: a
    // share is cut, never rounded up, so 0.005 is no tag and 0.01 is the least.
    expect(formatFlashSalePromoValue({ type: "percent", percent: 0.004 })).toBeNull();
    expect(formatFlashSalePromoValue({ type: "percent", percent: 0.005 })).toBeNull();
    expect(formatFlashSalePromoValue({ type: "percent", percent: 0.01 })).toBe("0.01%");
  });

  it("shows a claimed share only when the server sent a real non-zero one", () => {
    expect(flashSaleClaimedPct(undefined)).toBeNull();
    expect(flashSaleClaimedPct(0)).toBeNull();
    expect(flashSaleClaimedPct(0.2)).toBeNull();
    expect(flashSaleClaimedPct(42.4)).toBe(42);
    expect(flashSaleClaimedPct(100)).toBe(100);
    expect(flashSaleClaimedPct(101)).toBeNull();
  });

  it("links every item to its brand page and labels it from real fields", () => {
    expect(flashSaleItemHref({ brandId: "offer-1" })).toBe("/shop/offer-1");
    expect(flashSaleItemHref({ brandId: "a/b" })).toBe("/shop/a%2Fb");
    const item = parseFlashSaleCurrentResponse(livePayload())!.campaign!.items![0];
    expect(flashSaleItemAccessibilityLabel(item, tc)).toBe(
      "Siam Mall, ฿20 off orders over ฿300, ฿20 off",
    );
    expect(
      flashSaleItemAccessibilityLabel({ ...item, value: null, claimedPct: 42 }, tc),
    ).toBe("Siam Mall, ฿20 off orders over ฿300, 42% claimed");
  });

  it("brand items: the catalog rate text Home's BrandCard shows, never a promo value as a rate", () => {
    const brand = {
      kind: "brand",
      id: "offer-2",
      brandId: "offer-2",
      brandName: "Glow Theory",
      logoUrl: null,
      imageUrl: null,
      title: "Glow Theory",
      value: null,
    };
    const parsed = parseFlashSaleCurrentResponse(
      livePayload({
        campaign: {
          ...livePayload().campaign,
          items: [
            { ...brand, cashbackRate: " 8% " },
            { ...brand, id: "no-rate", brandId: "no-rate" },
            { ...brand, id: "null-rate", brandId: "null-rate", cashbackRate: null },
            { ...brand, id: "zero", brandId: "zero", cashbackRate: "0%" },
            { ...brand, id: "words", brandId: "words", cashbackRate: "Great deals" },
            { ...brand, id: "long", brandId: "long", cashbackRate: `${"9".repeat(40)}%` },
            // A value on a brand is not its cashback rate: never shown as one.
            { ...brand, id: "valued", brandId: "valued", value: { type: "percent", percent: 12.25 } },
            { ...liveItem, id: "coupon-rate", cashbackRate: "8%" },
          ],
        },
      }),
    );
    const byId = new Map((parsed?.campaign?.items ?? []).map((item) => [item.id, item]));
    expect(flashSaleBrandRate(byId.get("offer-2")!)).toBe("8%");
    expect(flashSaleBrandRate(byId.get("no-rate")!)).toBeNull();
    expect(flashSaleBrandRate(byId.get("null-rate")!)).toBeNull();
    expect(flashSaleBrandRate(byId.get("zero")!)).toBeNull();
    expect(flashSaleBrandRate(byId.get("words")!)).toBeNull();
    expect(flashSaleBrandRate(byId.get("long")!)).toBeNull();
    expect(flashSaleBrandRate(byId.get("valued")!)).toBeNull();
    expect(flashSaleBrandRate(byId.get("coupon-rate")!)).toBeNull();
    // Parsing keeps the rate only on brands, trimmed and within 32 chars.
    expect(byId.get("offer-2")?.cashbackRate).toBe("8%");
    expect(byId.get("coupon-rate")).not.toHaveProperty("cashbackRate");
    expect(byId.get("long")).not.toHaveProperty("cashbackRate");
    expect(byId.get("null-rate")).not.toHaveProperty("cashbackRate");

    // The label never ends in "cashback" (the feed card rule) and never says "off".
    expect(flashSaleBrandAccessibilityLabel(byId.get("offer-2")!, tc)).toBe("Glow Theory, Up to 8%");
    expect(flashSaleBrandAccessibilityLabel(byId.get("valued")!, tc)).toBe("Glow Theory");
  });

  it("reads the typed contract field: a brand's rate shows, a coupon's never does", () => {
    const typedBrand: FlashSaleItem = {
      kind: "brand",
      id: "offer-9",
      brandId: "offer-9",
      brandName: "Glow Theory",
      logoUrl: null,
      imageUrl: null,
      title: "Glow Theory",
      value: null,
      cashbackRate: "4.5%",
    };
    expect(flashSaleBrandRate(typedBrand)).toBe("4.5%");
    expect(flashSaleBrandRate({ ...typedBrand, cashbackRate: null })).toBeNull();
    expect(flashSaleBrandRate({ ...typedBrand, cashbackRate: "0%" })).toBeNull();
    expect(flashSaleBrandRate({ ...typedBrand, kind: "coupon" })).toBeNull();
  });

  it("puts white countdown text on a ground that clears AA", () => {
    const channel = (value: number) => {
      const n = value / 255;
      return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const [hi, lo] = [luminance(FLASH_SALE_CHIP_INK), luminance(FLASH_SALE_CHIP_GROUND)].sort(
      (a, b) => b - a,
    );
    expect((hi + 0.05) / (lo + 0.05)).toBeGreaterThanOrEqual(4.5);
    expect(FLASH_BAR_HEIGHT).toBeGreaterThanOrEqual(56);
  });

  it("keeps the × hit box clear of the arrow at every plate height", () => {
    // The × hit box spans the dock's top FLASH_BAR_CLOSE_HIT dp; the arrow is
    // centred on a plate that starts FLASH_BAR_DOCK_TOP_ROOM dp down and is at
    // least FLASH_BAR_HEIGHT tall (larger text only makes it taller).
    for (const plateHeight of [FLASH_BAR_HEIGHT, 66, 80, 120]) {
      const arrowTop = FLASH_BAR_DOCK_TOP_ROOM + (plateHeight - FLASH_BAR_ARROW_DISC) / 2;
      expect(arrowTop, `plate ${plateHeight}`).toBeGreaterThanOrEqual(FLASH_BAR_CLOSE_HIT);
    }
  });

  it("estimates the room the docked bar takes, × room included, before it is measured", () => {
    // Default text: 10 + 24 (title) + 2 + 20 (promise) + 10 = 66dp of plate,
    // more than the 64dp minimum, plus the × room above it.
    expect(flashSaleBarOverlayEstimate(1)).toBeGreaterThanOrEqual(FLASH_BAR_DOCK_TOP_ROOM + 66);
    expect(flashSaleBarOverlayEstimate(1)).toBeGreaterThan(FLASH_BAR_HEIGHT + 8);
    // Line heights grow with the text scale.
    expect(flashSaleBarOverlayEstimate(1.3)).toBeGreaterThanOrEqual(
      FLASH_BAR_DOCK_TOP_ROOM + 22 + 44 * 1.3,
    );
    expect(flashSaleBarOverlayEstimate(2)).toBeGreaterThan(flashSaleBarOverlayEstimate(1.3));
    // Small or bogus scales never shrink it below the default.
    expect(flashSaleBarOverlayEstimate(0.85)).toBe(flashSaleBarOverlayEstimate(1));
    expect(flashSaleBarOverlayEstimate(Number.NaN)).toBe(flashSaleBarOverlayEstimate(1));
  });

  it("keeps every copy line a non-empty English key", () => {
    expect(FLASH_SALE_COPY_STRINGS.length).toBeGreaterThan(0);
    for (const line of FLASH_SALE_COPY_STRINGS) expect(line.trim()).toBe(line);
  });
});

describe("fetchFlashSaleCurrent", () => {
  const response = (body: unknown, status = 200) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  it("asks for the member's market and stamps the device receive time", async () => {
    const fetchImpl = vi.fn(async () => response(livePayload()));
    const snapshot = await fetchFlashSaleCurrent({
      baseUrl: "https://api.gogocash.co/",
      country: "th",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => 1234,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.gogocash.co/flash-sale/current?country=TH",
      expect.objectContaining({ method: "GET" }),
    );
    expect(snapshot.receivedAtMs).toBe(1234);
    expect(snapshot.response.status).toBe("live");
  });

  it("omits a country it cannot name", () => {
    expect(buildFlashSaleCurrentPath("SEA")).toBe("/flash-sale/current");
    expect(buildFlashSaleCurrentPath("")).toBe("/flash-sale/current");
    expect(buildFlashSaleCurrentPath("vn")).toBe("/flash-sale/current?country=VN");
  });

  it("classifies transport, http and shape failures so the page can say which", async () => {
    const offline = vi.fn(async () => {
      throw new TypeError("Network request failed");
    });
    await expect(
      fetchFlashSaleCurrent({ baseUrl: "https://api", country: "TH", fetchImpl: offline as never }),
    ).rejects.toMatchObject({ kind: "network" });

    const server = vi.fn(async () => response({ message: "boom" }, 500));
    await expect(
      fetchFlashSaleCurrent({ baseUrl: "https://api", country: "TH", fetchImpl: server as never }),
    ).rejects.toMatchObject({ kind: "http", status: 500 });

    const malformed = vi.fn(async () => response({ status: "live" }));
    const error = await fetchFlashSaleCurrent({
      baseUrl: "https://api",
      country: "TH",
      fetchImpl: malformed as never,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FlashSaleFetchError);
    expect(error).toMatchObject({ kind: "malformed" });

    await expect(
      fetchFlashSaleCurrent({ baseUrl: "  ", country: "TH", fetchImpl: server as never }),
    ).rejects.toMatchObject({ kind: "unconfigured" });
  });
});

describe("flash sale dismissal", () => {
  let backing: Map<string, string>;
  let store: FlashSaleDismissalStore;

  beforeEach(() => {
    backing = new Map();
    store = {
      getItem: (key) => backing.get(key) ?? null,
      setItem: (key, value) => {
        backing.set(key, value);
      },
    };
    setFlashSaleDismissalStoreForTests(store);
  });

  afterEach(() => {
    setFlashSaleDismissalStoreForTests(null);
    resetFlashSaleDismissalsForTests();
  });

  it("hides only the dismissed campaign, and the choice survives a restart", async () => {
    const endsAt = SERVER_NOW_MS + HOUR;
    await dismissFlashSaleCampaign("fs-1", endsAt, SERVER_NOW_MS);
    expect(isFlashSaleCampaignDismissed("fs-1", SERVER_NOW_MS)).toBe(true);
    expect(isFlashSaleCampaignDismissed("fs-2", SERVER_NOW_MS)).toBe(false);
    expect(backing.get(FLASH_SALE_DISMISSAL_STORAGE_KEY)).toContain("fs-1");

    // A cold start: the in-memory state is gone, the device store is not.
    resetFlashSaleDismissalsForTests();
    expect(isFlashSaleCampaignDismissed("fs-1", SERVER_NOW_MS)).toBe(false);
    await hydrateFlashSaleDismissals(SERVER_NOW_MS);
    expect(isFlashSaleCampaignDismissed("fs-1", SERVER_NOW_MS)).toBe(true);
    expect(isFlashSaleCampaignDismissed("fs-new", SERVER_NOW_MS)).toBe(false);
  });

  it("forgets a dismissal once its campaign has ended and prunes it from the store", async () => {
    await dismissFlashSaleCampaign("fs-old", SERVER_NOW_MS + MINUTE, SERVER_NOW_MS);
    resetFlashSaleDismissalsForTests();
    await hydrateFlashSaleDismissals(SERVER_NOW_MS + 2 * MINUTE);
    expect(isFlashSaleCampaignDismissed("fs-old", SERVER_NOW_MS + 2 * MINUTE)).toBe(false);
    await dismissFlashSaleCampaign("fs-next", SERVER_NOW_MS + HOUR, SERVER_NOW_MS + 2 * MINUTE);
    expect(backing.get(FLASH_SALE_DISMISSAL_STORAGE_KEY)).not.toContain("fs-old");
  });

  it("still hides for the session when the device store throws, and reads a broken store as not dismissed", async () => {
    setFlashSaleDismissalStoreForTests({
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    await expect(hydrateFlashSaleDismissals(SERVER_NOW_MS)).resolves.toBeUndefined();
    await expect(
      dismissFlashSaleCampaign("fs-1", SERVER_NOW_MS + HOUR, SERVER_NOW_MS),
    ).resolves.toBeUndefined();
    expect(isFlashSaleCampaignDismissed("fs-1", SERVER_NOW_MS)).toBe(true);

    backing.set(FLASH_SALE_DISMISSAL_STORAGE_KEY, "{not json");
    setFlashSaleDismissalStoreForTests(store);
    resetFlashSaleDismissalsForTests();
    await hydrateFlashSaleDismissals(SERVER_NOW_MS);
    expect(isFlashSaleCampaignDismissed("fs-1", SERVER_NOW_MS)).toBe(false);
  });
});
