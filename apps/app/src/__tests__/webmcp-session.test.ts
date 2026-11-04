import { describe, expect, it } from "vitest";

import type { CatalogShop } from "@mobile/webmcp/catalog";
import { WebMcpSession } from "@mobile/webmcp/session";

const SHOPS: CatalogShop[] = [
  {
    id: "konvy",
    brand: "Konvy",
    cashback: "8%",
    category: "Beauty",
    href: "/shop/konvy",
  },
  {
    id: "shopee",
    brand: "Shopee",
    cashback: "2.5%",
    category: "Marketplace",
    href: "/shop/shopee",
  },
  {
    id: "lazada",
    brand: "Lazada",
    cashback: "3%",
    category: "Marketplace",
    href: "/shop/lazada",
  },
];

describe("WebMcpSession catalog search", () => {
  it("given a brand query > then returns compact rates and no Up to prefix", async () => {
    const session = new WebMcpSession(SHOPS);
    const result = await session.searchOffers({ query: "shopee" });
    expect(result.visibleCount).toBe(1);
    expect(result.shops[0]).toMatchObject({
      shopId: "shopee",
      brand: "Shopee",
      cashback: "2.5%",
    });
    expect(JSON.stringify(result)).not.toMatch(/Up to/i);
  });

  it("given highest_cashback sort > then Konvy ranks first", async () => {
    const session = new WebMcpSession(SHOPS);
    const result = await session.filterCatalog({
      sort: "highest_cashback",
    });
    expect(result.shops.map((row) => row.shopId)).toEqual([
      "konvy",
      "lazada",
      "shopee",
    ]);
  });
});

describe("WebMcpSession match and stage", () => {
  it("given a short hint > then refuses instead of guessing", () => {
    const session = new WebMcpSession(SHOPS);
    expect(session.matchShop({ shopHint: "sho" }).ok).toBe(false);
  });

  it("given Konvy > then binds catalog shopId not a GoGoTrack merchant id", () => {
    const session = new WebMcpSession(SHOPS);
    const match = session.matchShop({ shopHint: "Konvy" });
    expect(match).toMatchObject({
      ok: true,
      shopId: "konvy",
      brand: "Konvy",
      cashback: "8%",
      href: "/shop/konvy",
    });
    expect(match).not.toHaveProperty("networkMerchantId");
    expect(match).not.toHaveProperty("detectionEventId");
  });

  it("given a guessed shopId > then stage_activate does not mint", () => {
    const session = new WebMcpSession(SHOPS);
    session.matchShop({ shopHint: "Konvy" });
    const staged = session.stageActivate({ shopId: "invented-shop" });
    expect(staged.ok).toBe(false);
    expect(session.getSnapshot().pendingConfirm).toBeNull();
    expect(session.getSnapshot().mintedShopId).toBeNull();
  });

  it("given a current match shopId > then stages confirm and does not mint", () => {
    const session = new WebMcpSession(SHOPS);
    const match = session.matchShop({ shopHint: "Konvy" });
    expect(match.ok).toBe(true);
    if (!match.ok) return;
    const staged = session.stageActivate({ shopId: match.shopId });
    expect(staged).toMatchObject({
      ok: true,
      status: "awaiting_shopper_confirmation",
      shopId: "konvy",
    });
    expect(session.getSnapshot().pendingConfirm?.shopId).toBe("konvy");
    expect(session.getSnapshot().mintedShopId).toBeNull();
    expect(session.getSnapshot().navigationHref).toBe("/shop/konvy");
  });

  it("given human confirm then markMinted > then open_tracked_checkout runs the opener", () => {
    const session = new WebMcpSession(SHOPS);
    const match = session.matchShop({ shopHint: "Konvy" });
    expect(match.ok).toBe(true);
    if (!match.ok) return;
    session.stageActivate({ shopId: match.shopId });
    expect(session.openTrackedCheckout().ok).toBe(false);

    session.confirmActivate("konvy");
    expect(session.isConfirmed("konvy")).toBe(true);
    expect(session.openTrackedCheckout().ok).toBe(false);

    let opened = 0;
    session.setCheckoutOpener("konvy", () => {
      opened += 1;
    });
    session.markMinted("konvy");
    expect(session.openTrackedCheckout()).toEqual({
      ok: true,
      shopId: "konvy",
    });
    expect(opened).toBe(1);
  });
});

// One shopper confirmation authorises at most one tracked-checkout open, and
// only for the shop the shopper confirmed. The opener belongs to whichever shop
// screen installed it, so the session must compare the two and consume the
// authorisation on use.
describe("WebMcpSession checkout is bound to the confirmed shop", () => {
  function confirmAndMint(session: WebMcpSession, shopId: string) {
    expect(session.matchShop({ shopId }).ok).toBe(true);
    expect(session.stageActivate({ shopId }).ok).toBe(true);
    expect(session.confirmActivate(shopId).ok).toBe(true);
    session.markMinted(shopId);
    expect(session.getSnapshot().mintedShopId).toBe(shopId);
  }

  it("given Konvy confirmed and minted while Shopee's screen owns the opener > then checkout refuses and Shopee is never opened", () => {
    const session = new WebMcpSession(SHOPS);
    const opened: string[] = [];
    session.setCheckoutOpener("shopee", () => opened.push("shopee"));
    confirmAndMint(session, "konvy");

    expect(session.openTrackedCheckout().ok).toBe(false);
    expect(opened).toEqual([]);
  });

  it("given Konvy confirmed and minted > then a Shopee screen mounting drops the authorisation", () => {
    const session = new WebMcpSession(SHOPS);
    const opened: string[] = [];
    session.setCheckoutOpener("konvy", () => opened.push("konvy"));
    confirmAndMint(session, "konvy");

    session.setCheckoutOpener("shopee", () => opened.push("shopee"));

    expect(session.getSnapshot().confirmedShopId).toBeNull();
    expect(session.getSnapshot().mintedShopId).toBeNull();
    expect(session.registeredToolNames()).not.toContain(
      "open_tracked_checkout",
    );
    expect(session.openTrackedCheckout().ok).toBe(false);
    expect(opened).toEqual([]);
  });

  it("given Konvy confirmed and minted on its own screen > then checkout opens once and a second call needs a new confirmation", () => {
    const session = new WebMcpSession(SHOPS);
    const opened: string[] = [];
    session.setCheckoutOpener("konvy", () => opened.push("konvy"));
    confirmAndMint(session, "konvy");

    expect(session.openTrackedCheckout()).toEqual({
      ok: true,
      shopId: "konvy",
    });
    expect(opened).toEqual(["konvy"]);
    expect(session.getSnapshot().mintedShopId).toBeNull();
    expect(session.getSnapshot().confirmedShopId).toBeNull();

    expect(session.openTrackedCheckout().ok).toBe(false);
    // The opener's own re-mint resolving must not re-arm the tool.
    session.markMinted("konvy");
    expect(session.openTrackedCheckout().ok).toBe(false);
    expect(opened).toEqual(["konvy"]);
  });

  it("given Konvy confirmed with its mint in flight > then show_offer(Shopee) drops the confirmation and the late mint cannot arm checkout", () => {
    const session = new WebMcpSession(SHOPS);
    const opened: string[] = [];
    session.setCheckoutOpener("konvy", () => opened.push("konvy"));
    session.matchShop({ shopId: "konvy" });
    session.stageActivate({ shopId: "konvy" });
    session.confirmActivate("konvy");

    expect(session.showOffer({ shopId: "shopee" }).ok).toBe(true);
    expect(session.isConfirmed("konvy")).toBe(false);
    expect(session.getSnapshot().confirmedShopId).toBeNull();

    session.markMinted("konvy");
    expect(session.getSnapshot().mintedShopId).toBeNull();
    expect(session.openTrackedCheckout().ok).toBe(false);
    expect(opened).toEqual([]);
  });

  it("given Konvy confirmed and minted > then show_offer(Shopee) drops the minted checkout", () => {
    const session = new WebMcpSession(SHOPS);
    const opened: string[] = [];
    session.setCheckoutOpener("konvy", () => opened.push("konvy"));
    confirmAndMint(session, "konvy");

    expect(session.showOffer({ shopId: "shopee" }).ok).toBe(true);

    expect(session.getSnapshot().mintedShopId).toBeNull();
    expect(session.openTrackedCheckout().ok).toBe(false);
    expect(opened).toEqual([]);
  });

  it("given show_offer on the confirmed shop itself > then the authorisation survives and checkout opens", () => {
    const session = new WebMcpSession(SHOPS);
    const opened: string[] = [];
    session.setCheckoutOpener("konvy", () => opened.push("konvy"));
    confirmAndMint(session, "konvy");

    expect(session.showOffer({ shopId: "konvy" }).ok).toBe(true);
    session.setCheckoutOpener("konvy", () => opened.push("konvy"));

    expect(session.openTrackedCheckout()).toEqual({
      ok: true,
      shopId: "konvy",
    });
    expect(opened).toEqual(["konvy"]);
  });

  it("given an older screen unmounts after a newer one mounted > then only its own opener is removed", () => {
    const session = new WebMcpSession(SHOPS);
    const opened: string[] = [];
    const releaseKonvy = session.setCheckoutOpener("konvy", () =>
      opened.push("konvy"),
    );
    const releaseShopee = session.setCheckoutOpener("shopee", () =>
      opened.push("shopee"),
    );
    releaseKonvy();

    confirmAndMint(session, "shopee");
    expect(session.openTrackedCheckout()).toEqual({
      ok: true,
      shopId: "shopee",
    });
    expect(opened).toEqual(["shopee"]);

    releaseShopee();
    confirmAndMint(session, "shopee");
    expect(session.openTrackedCheckout().ok).toBe(false);
    expect(opened).toEqual(["shopee"]);
  });
});
