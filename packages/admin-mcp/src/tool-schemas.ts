/** Shared tool descriptions and JSON Schema for Streamable HTTP tools/list. */

export const SERVER_INSTRUCTIONS =
  "GoGoCash admin operator tools. Call admin_whoami first. Writes require GOGOCASH_ADMIN_MCP_WRITES=1 and confirm: true. Never approve withdrawals or edit fee structure.";

export const TOOL_DESCRIPTIONS: Record<string, string> = {
  ping: "Health check. Does not call the API.",
  admin_whoami: "Current admin profile for the exchanged session.",
  list_offers: "Paginated admin offer catalog. Optional search, page, limit.",
  get_offer: "One admin offer by id, including tracking fields.",
  search_users:
    "Customer search. Email and phone are stripped from the result.",
  list_conversions:
    "Paginated conversion list. Emails and phones are stripped.",
  list_withdrawals:
    "Paginated withdrawal queue. Account numbers and addresses are stripped.",
  list_missing_orders: "Missing-order claims.",
  list_banners: "Home banners.",
  list_quests: "Quest catalog.",
  list_markets: "Market availability rows.",
  get_fee_rate: "Read FeeRate knobs. Updating fees is not an MCP tool.",
  list_activity: "Admin activity log.",
  update_offer_tracking:
    "PATCH tracking_link and/or merchant_domains. Requires confirm: true.",
  set_offer_country:
    "Add or remove a launch market on an offer. Requires confirm: true.",
  approve_offer: "Approve a pending offer. Requires confirm: true.",
  reject_offer: "Reject a pending offer with a reason. Requires confirm: true.",
  save_top_brands:
    "Replace the Top Brands rail (1-16 offer ids). Requires confirm: true.",
};

const emptyObject = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const;

const pageObject = {
  type: "object",
  properties: { page: { type: "integer", minimum: 1 } },
  additionalProperties: false,
} as const;

export const TOOL_INPUT_SCHEMAS: Record<string, Record<string, unknown>> = {
  ping: emptyObject,
  admin_whoami: emptyObject,
  list_offers: {
    type: "object",
    properties: {
      search: { type: "string" },
      page: { type: "integer", minimum: 1 },
      limit: { type: "integer", minimum: 1, maximum: 100 },
    },
    additionalProperties: false,
  },
  get_offer: {
    type: "object",
    properties: { id: { type: "string", minLength: 1 } },
    required: ["id"],
    additionalProperties: false,
  },
  search_users: {
    type: "object",
    properties: {
      search: { type: "string" },
      page: { type: "integer", minimum: 1 },
    },
    additionalProperties: false,
  },
  list_conversions: pageObject,
  list_withdrawals: pageObject,
  list_missing_orders: emptyObject,
  list_banners: emptyObject,
  list_quests: emptyObject,
  list_markets: emptyObject,
  get_fee_rate: emptyObject,
  list_activity: pageObject,
  update_offer_tracking: {
    type: "object",
    properties: {
      id: { type: "string", minLength: 1 },
      tracking_link: { type: "string", pattern: "^https://\\S+$" },
      merchant_domains: {
        type: "array",
        items: { type: "string", minLength: 1, maxLength: 253 },
        maxItems: 20,
      },
      confirm: { type: "boolean", const: true },
    },
    required: ["id", "confirm"],
    additionalProperties: false,
  },
  set_offer_country: {
    type: "object",
    properties: {
      id: { type: "string", minLength: 1 },
      market: { type: "string", minLength: 2, maxLength: 2 },
      op: { type: "string", enum: ["add", "remove"] },
      confirm: { type: "boolean", const: true },
    },
    required: ["id", "market", "op", "confirm"],
    additionalProperties: false,
  },
  approve_offer: {
    type: "object",
    properties: {
      id: { type: "string", minLength: 1 },
      confirm: { type: "boolean", const: true },
    },
    required: ["id", "confirm"],
    additionalProperties: false,
  },
  reject_offer: {
    type: "object",
    properties: {
      id: { type: "string", minLength: 1 },
      reason: { type: "string", minLength: 1 },
      confirm: { type: "boolean", const: true },
    },
    required: ["id", "reason", "confirm"],
    additionalProperties: false,
  },
  save_top_brands: {
    type: "object",
    properties: {
      offer_ids: {
        type: "array",
        items: { type: "string", minLength: 1 },
        minItems: 1,
        maxItems: 16,
      },
      confirm: { type: "boolean", const: true },
    },
    required: ["offer_ids", "confirm"],
    additionalProperties: false,
  },
};

export const DEFAULT_MCP_PUBLIC_ORIGIN =
  "https://mcp-admin-preview.gogocash.co";

export function publicMcpOrigin(
  env: { MCP_PUBLIC_ORIGIN?: string },
  requestUrl: string,
): string {
  const pinned = env.MCP_PUBLIC_ORIGIN?.trim().replace(/\/$/, "");
  if (pinned?.startsWith("https://")) return pinned;
  try {
    const url = new URL(requestUrl);
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      return url.origin;
    }
  } catch {
    /* fall through */
  }
  return DEFAULT_MCP_PUBLIC_ORIGIN;
}
