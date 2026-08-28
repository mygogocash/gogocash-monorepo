import { describe, expect, it } from "vitest";

import type { CatalogShop } from "@mobile/webmcp/catalog";
import { WebMcpSession } from "@mobile/webmcp/session";
import { syncSiteTools } from "@mobile/webmcp/register";
import {
  SITE_TOOL_SPECS,
  executeSiteTool,
} from "@mobile/webmcp/tools";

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
];

class FakeModelContext {
  tools = new Map<
    string,
    {
      name: string;
      description: string;
      inputSchema: unknown;
      execute: (input: Record<string, unknown>) => Promise<unknown> | unknown;
      annotations?: { readOnlyHint?: boolean };
    }
  >();

  async registerTool(
    tool: {
      name: string;
      description: string;
      inputSchema: unknown;
      execute: (input: Record<string, unknown>) => Promise<unknown> | unknown;
      annotations?: { readOnlyHint?: boolean };
    },
    options?: { signal?: AbortSignal },
  ) {
    this.tools.set(tool.name, tool);
    options?.signal?.addEventListener("abort", () => {
      this.tools.delete(tool.name);
    });
  }
}

describe("WebMCP tool surface", () => {
  it("exposes read tools plus match_shop until a match", async () => {
    const session = new WebMcpSession(SHOPS);
    const context = new FakeModelContext();
    const handle = await syncSiteTools(session, context);
    expect([...context.tools.keys()]).toEqual([
      "search_offers",
      "filter_catalog",
      "show_offer",
      "match_shop",
    ]);
    expect(context.tools.get("search_offers")?.annotations?.readOnlyHint).toBe(
      true,
    );
    expect(SITE_TOOL_SPECS.match_shop.annotations.readOnlyHint).toBe(false);
    expect(context.tools.has("stage_activate")).toBe(false);
    handle.dispose();
  });

  it("registers stage_activate only after match, checkout only after mint", async () => {
    const session = new WebMcpSession(SHOPS);
    const context = new FakeModelContext();
    const handle = await syncSiteTools(session, context);

    session.matchShop({ shopHint: "Konvy" });
    await handle.refresh();
    expect(context.tools.has("stage_activate")).toBe(true);
    expect(context.tools.has("open_tracked_checkout")).toBe(false);
    expect(
      context.tools.get("stage_activate")?.annotations?.readOnlyHint,
    ).toBe(false);

    const staged = await executeSiteTool(session, "stage_activate", {
      shopId: "konvy",
    });
    expect(staged).toMatchObject({ status: "awaiting_shopper_confirmation" });
    expect(session.getSnapshot().mintedShopId).toBeNull();

    session.confirmActivate("konvy");
    session.markMinted("konvy");
    await handle.refresh();
    expect(context.tools.has("open_tracked_checkout")).toBe(true);
    handle.dispose();
  });

  it("execute notifies onChange so React is not left stale", async () => {
    const session = new WebMcpSession(SHOPS);
    const context = new FakeModelContext();
    let changes = 0;
    const handle = await syncSiteTools(session, context, {
      onChange: () => {
        changes += 1;
      },
    });
    const execute = context.tools.get("search_offers")?.execute;
    expect(execute).toBeTypeOf("function");
    await execute?.({ query: "konvy" });
    expect(changes).toBe(1);
    expect(session.getSnapshot().visible[0]?.id).toBe("konvy");
    handle.dispose();
  });

  it("does not register a minting activate_cashback tool", () => {
    expect(SITE_TOOL_SPECS).not.toHaveProperty("activate_cashback");
    expect(SITE_TOOL_SPECS).not.toHaveProperty("match_merchant");
    expect(SITE_TOOL_SPECS.stage_activate.description).toMatch(/Does not mint/);
  });
});
