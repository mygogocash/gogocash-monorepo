import type { CatalogSearchQuery } from "./catalog";
import type { WebMcpSession } from "./session";

export type JsonSchema = {
  type: "object";
  properties: Record<string, Record<string, unknown>>;
  required?: string[];
  additionalProperties: false;
};

export type ToolSpec = {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  annotations: { readOnlyHint: boolean; untrustedContentHint: boolean };
};

export type ModelContextLike = {
  registerTool: (
    tool: {
      name: string;
      description: string;
      inputSchema: JsonSchema;
      annotations?: ToolSpec["annotations"];
      execute: (
        input: Record<string, unknown>,
      ) => Promise<unknown> | unknown;
    },
    options?: { signal?: AbortSignal },
  ) => Promise<unknown> | unknown;
};

const emptyObject: JsonSchema = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

export const SITE_TOOL_SPECS = {
  search_offers: {
    name: "search_offers",
    description:
      "Search the live GoGoCash catalog and update the shopper's shop directory. Use for brand names, categories, or gift ideas. Returns compact cashback rates, never Up to.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Natural language, e.g. birthday gift or Shopee",
        },
        category: {
          type: "string",
          description: "Directory category, e.g. Beauty. Omit for All.",
        },
        sort: {
          type: "string",
          enum: ["highest_cashback", "lowest_cashback"],
          description: "Ranking. Default highest_cashback.",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, untrustedContentHint: false },
  },
  filter_catalog: {
    name: "filter_catalog",
    description:
      "Filter the visible shop directory in place using the same inputs as search_offers. Prefer this when the shopper is already looking at the grid.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Filter text" },
        category: { type: "string", description: "Directory category" },
        sort: {
          type: "string",
          enum: ["highest_cashback", "lowest_cashback"],
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, untrustedContentHint: false },
  },
  show_offer: {
    name: "show_offer",
    description:
      "Open one catalog shop so the shopper can see rate and Max cap. Use shopId from search_offers.",
    inputSchema: {
      type: "object",
      properties: {
        shopId: { type: "string", description: "Catalog shop id" },
        shopHint: { type: "string", description: "Brand name if id unknown" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, untrustedContentHint: false },
  },
  match_shop: {
    name: "match_shop",
    description:
      "Bind a confident catalog shop from the live directory. Refuse when the brand is ambiguous. Never guess. Do not use GoGoTrack merchant ids.",
    inputSchema: {
      type: "object",
      properties: {
        shopId: { type: "string", description: "Catalog shop id from search" },
        shopHint: { type: "string", description: "Brand name, e.g. Konvy" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, untrustedContentHint: false },
  },
  stage_activate: {
    name: "stage_activate",
    description:
      "Open the shopper confirm sheet for cashback tracking. Does not mint. shopId must come from the current match_shop. The human taps Turn on tracking.",
    inputSchema: {
      type: "object",
      properties: {
        shopId: { type: "string", description: "shopId from match_shop" },
      },
      required: ["shopId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, untrustedContentHint: false },
  },
  open_tracked_checkout: {
    name: "open_tracked_checkout",
    description:
      "Open the already-minted tracked shop link after the human confirmed. Never compose a merchant URL.",
    inputSchema: emptyObject,
    annotations: { readOnlyHint: false, untrustedContentHint: false },
  },
} as const satisfies Record<string, ToolSpec>;

export type SiteToolName = keyof typeof SITE_TOOL_SPECS;

function asSearchQuery(input: Record<string, unknown>): CatalogSearchQuery {
  const sort =
    input.sort === "lowest_cashback" || input.sort === "highest_cashback"
      ? input.sort
      : undefined;
  return {
    query: typeof input.query === "string" ? input.query : undefined,
    category: typeof input.category === "string" ? input.category : undefined,
    sort,
  };
}

export async function executeSiteTool(
  session: WebMcpSession,
  name: string,
  input: Record<string, unknown> = {},
): Promise<unknown> {
  switch (name) {
    case "search_offers":
      return session.searchOffers(asSearchQuery(input));
    case "filter_catalog":
      return session.filterCatalog(asSearchQuery(input));
    case "show_offer":
      return session.showOffer({
        shopId: typeof input.shopId === "string" ? input.shopId : undefined,
        shopHint:
          typeof input.shopHint === "string" ? input.shopHint : undefined,
      });
    case "match_shop":
      return session.matchShop({
        shopId: typeof input.shopId === "string" ? input.shopId : undefined,
        shopHint:
          typeof input.shopHint === "string" ? input.shopHint : undefined,
      });
    case "stage_activate":
      return session.stageActivate({
        shopId: typeof input.shopId === "string" ? input.shopId : undefined,
      });
    case "open_tracked_checkout":
      return session.openTrackedCheckout();
    default:
      return { ok: false, reason: `Unknown tool ${name}` };
  }
}
