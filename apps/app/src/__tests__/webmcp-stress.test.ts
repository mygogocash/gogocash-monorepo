import { describe, expect, it } from "vitest";

import type { CatalogShop } from "@mobile/webmcp/catalog";
import { matchShop } from "@mobile/webmcp/catalog";
import { WebMcpSession } from "@mobile/webmcp/session";
import { executeSiteTool, SITE_TOOL_SPECS } from "@mobile/webmcp/tools";
import { syncSiteTools } from "@mobile/webmcp/register";
import { resolveWebMcpEnabled } from "@mobile/config/featureFlags";

function shop(
  id: string,
  brand: string,
  cashback: string,
  category = "Marketplace",
): CatalogShop {
  return {
    id,
    brand,
    cashback,
    category,
    href: `/shop/${id}`,
  };
}

const OVERLAP: CatalogShop[] = [
  shop("shopee", "Shopee", "2.5%"),
  shop("shopee-mall", "Shopee Mall", "3%"),
  shop("lazada", "Lazada", "3%"),
  shop("lazada-choice", "Lazada Choice", "4%"),
  shop("konvy", "Konvy", "8%", "Beauty"),
  shop("konvy-outlet", "Konvy Outlet", "5%", "Beauty"),
];

const CATALOG: CatalogShop[] = Array.from({ length: 80 }, (_, index) =>
  shop(
    `shop-${String(index).padStart(3, "0")}`,
    `Brand ${String(index).padStart(3, "0")}`,
    `${((index % 12) + 1) / 2}%`,
    index % 2 === 0 ? "Beauty" : "Marketplace",
  ),
).concat(OVERLAP);

async function fullActivate(session: WebMcpSession, shopId: string) {
  const staged = session.stageActivate({ shopId });
  expect(staged.ok).toBe(true);
  expect(session.getSnapshot().mintedShopId).toBeNull();
  expect(session.confirmActivate(shopId).ok).toBe(true);
  expect(session.openTrackedCheckout().ok).toBe(false);
  session.markMinted(shopId);
  return session.openTrackedCheckout();
}

describe("WebMCP stress · match refuse", () => {
  it("given overlapping Shopee brands > then a prefix hint refuses instead of guessing", () => {
    expect(matchShop(OVERLAP, { shopHint: "Shope" }).ok).toBe(false);
    expect(matchShop(OVERLAP, { shopHint: "Lazada" })).toMatchObject({
      ok: true,
      shopId: "lazada",
    });
    expect(matchShop(OVERLAP, { shopHint: "Shopee" })).toMatchObject({
      ok: true,
      shopId: "shopee",
    });
    expect(matchShop(OVERLAP, { shopHint: "Laza" }).ok).toBe(false);
  });

  it("given short or empty hints > then every call refuses", () => {
    for (const shopHint of ["", " ", "sho", "ko", "a", "123"]) {
      expect(matchShop(OVERLAP, { shopHint }).ok).toBe(false);
    }
  });

  it("given an invented shopId > then match refuses and stage never opens", () => {
    const session = new WebMcpSession(OVERLAP);
    session.matchShop({ shopHint: "Konvy" });
    for (const shopId of [
      "invented",
      "SHOP-999",
      "../admin",
      "https://involve.asia/x",
      OVERLAP[0].id + "-x",
    ]) {
      expect(session.matchShop({ shopId }).ok).toBe(false);
      expect(session.stageActivate({ shopId }).ok).toBe(false);
      expect(session.getSnapshot().pendingConfirm).toBeNull();
      expect(session.getSnapshot().mintedShopId).toBeNull();
    }
  });

  it("given 80 unique brands > then exact brand hints bind once each", () => {
    const unique = CATALOG.filter((row) => row.id.startsWith("shop-"));
    const session = new WebMcpSession(unique);
    for (const row of unique) {
      const match = session.matchShop({ shopHint: row.brand });
      expect(match).toMatchObject({ ok: true, shopId: row.id });
    }
  });
});

describe("WebMCP stress · confirm then mint order", () => {
  it("given 40 sequential Activate loops > then checkout never opens before markMinted", async () => {
    const session = new WebMcpSession(OVERLAP);
    let opened = 0;

    for (let i = 0; i < 40; i += 1) {
      const target = OVERLAP[i % OVERLAP.length];
      const match = session.matchShop({ shopHint: target.brand });
      expect(match.ok).toBe(true);
      if (!match.ok) return;
      // The matched shop's screen owns the opener, as staging navigates there.
      session.setCheckoutOpener(match.shopId, () => {
        opened += 1;
      });
      expect(session.getSnapshot().mintedShopId).toBeNull();
      expect(session.openTrackedCheckout().ok).toBe(false);

      const checkout = await fullActivate(session, match.shopId);
      expect(checkout).toEqual({ ok: true, shopId: match.shopId });
    }

    expect(opened).toBe(40);
  });

  it("given confirm on the wrong shop > then mint stays closed", () => {
    const session = new WebMcpSession(OVERLAP);
    session.matchShop({ shopHint: "Konvy" });
    session.stageActivate({ shopId: "konvy" });
    expect(session.confirmActivate("shopee").ok).toBe(false);
    session.markMinted("konvy");
    expect(session.getSnapshot().mintedShopId).toBeNull();
    expect(session.openTrackedCheckout().ok).toBe(false);
  });

  it("given rematch > then a previous mint cannot open checkout", () => {
    const session = new WebMcpSession(OVERLAP);
    let opened = 0;
    session.setCheckoutOpener("konvy", () => {
      opened += 1;
    });
    session.matchShop({ shopHint: "Konvy" });
    session.stageActivate({ shopId: "konvy" });
    session.confirmActivate("konvy");
    session.markMinted("konvy");
    expect(session.openTrackedCheckout().ok).toBe(true);
    expect(opened).toBe(1);

    session.matchShop({ shopHint: "Shopee" });
    expect(session.getSnapshot().mintedShopId).toBeNull();
    expect(session.openTrackedCheckout().ok).toBe(false);
    expect(opened).toBe(1);
  });

  it("given markMinted without confirm > then it is a no-op", () => {
    const session = new WebMcpSession(OVERLAP);
    session.matchShop({ shopHint: "Konvy" });
    session.stageActivate({ shopId: "konvy" });
    session.markMinted("konvy");
    expect(session.getSnapshot().mintedShopId).toBeNull();
    expect(session.isConfirmed("konvy")).toBe(false);
  });
});

describe("WebMCP stress · tool surface and rates", () => {
  it("given 25 search/filter/show loops > then rates stay compact and hrefs stay on-site", async () => {
    const session = new WebMcpSession(CATALOG);
    for (let i = 0; i < 25; i += 1) {
      const result = await executeSiteTool(session, "filter_catalog", {
        query: i % 2 === 0 ? "Brand" : "Konvy",
        sort: "highest_cashback",
      });
      const payload = JSON.stringify(result);
      expect(payload).not.toMatch(/Up to/i);
      expect(payload).not.toMatch(/involve\.asia|shopee\.com|lazada\.co/i);
      expect(payload).toMatch(/\/shop\//);
    }
  });

  it("given a throwing search port > then filter rejects and nothing is minted", async () => {
    const session = new WebMcpSession(OVERLAP);
    session.setSearchPort({
      search: async () => {
        throw new Error("catalog down");
      },
    });
    await expect(session.filterCatalog({ query: "Konvy" })).rejects.toThrow(
      "catalog down",
    );
    expect(session.getSnapshot().mintedShopId).toBeNull();
    expect(session.stageActivate({ shopId: "konvy" }).ok).toBe(false);
  });

  it("given an empty search port > then the grid is empty and match refuses", async () => {
    const session = new WebMcpSession([shop("konvy", "Konvy", "8%", "Beauty")]);
    session.setSearchPort({ search: async () => [] });
    const result = await session.filterCatalog({ query: "Konvy" });
    expect(result.visibleCount).toBe(0);
    expect(session.matchShop({ shopHint: "Konvy" }).ok).toBe(false);
    expect(session.matchShop({ shopId: "konvy" }).ok).toBe(false);
  });

  it("never registers a minting tool name", () => {
    expect(SITE_TOOL_SPECS).not.toHaveProperty("activate_cashback");
    expect(SITE_TOOL_SPECS).not.toHaveProperty("confirmActivate");
    expect(Object.keys(SITE_TOOL_SPECS)).toEqual([
      "search_offers",
      "filter_catalog",
      "show_offer",
      "match_shop",
      "stage_activate",
      "open_tracked_checkout",
    ]);
  });

  it("given live tools refresh 30 times > then write tools stay gated", async () => {
    const session = new WebMcpSession(OVERLAP);
    const tools = new Map<string, unknown>();
    const context = {
      registerTool: async (
        tool: { name: string },
        options?: { signal?: AbortSignal },
      ) => {
        tools.set(tool.name, tool);
        options?.signal?.addEventListener("abort", () => {
          tools.delete(tool.name);
        });
      },
    };
    const handle = await syncSiteTools(session, context);
    for (let i = 0; i < 30; i += 1) {
      await handle.refresh();
      expect(tools.has("stage_activate")).toBe(false);
      expect(tools.has("open_tracked_checkout")).toBe(false);
      session.matchShop({ shopHint: "Konvy" });
      await handle.refresh();
      expect(tools.has("stage_activate")).toBe(true);
      expect(tools.has("open_tracked_checkout")).toBe(false);
      session.matchShop({ shopHint: "nope" });
      await handle.refresh();
    }
    handle.dispose();
  });
});

describe("WebMCP stress · flag stays fail-closed", () => {
  it("given junk env values > then none enable tools", () => {
    const junk = [
      undefined,
      "",
      "0",
      "true",
      "TRUE",
      "yes",
      "on",
      "enabled",
      "1 ",
      " 1",
      "01",
      "1\n",
      "one",
    ];
    for (const value of junk) {
      expect(resolveWebMcpEnabled(value)).toBe(false);
    }
    expect(resolveWebMcpEnabled("1")).toBe(true);
  });
});
