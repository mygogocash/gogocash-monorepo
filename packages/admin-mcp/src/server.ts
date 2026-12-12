import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AnySchema } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { AdminMcpClient } from "./client.js";
import {
  advertisedApproveOfferSchema,
  advertisedDashboardNumbersSchema,
  advertisedEmptySchema,
  advertisedIdSchema,
  advertisedListActivitySchema,
  advertisedListConversionsSchema,
  advertisedListMissingOrdersSchema,
  advertisedListOffersSchema,
  advertisedMemberSummarySchema,
  advertisedListWithdrawalsSchema,
  advertisedMarketSchema,
  advertisedRejectOfferSchema,
  advertisedSaveTopBrandsSchema,
  advertisedSearchUsersSchema,
  advertisedWithdrawalDetailSchema,
  advertisedCatalogSchema,
  advertisedCatalogReadSchema,
  advertisedCatalogWriteSchema,
  advertisedSetCountrySchema,
  advertisedUpdateTrackingSchema,
} from "./advertised-schemas.js";
import { ALLOWED_WRITE_TOOLS } from "./deny.js";
import {
  SERVER_INSTRUCTIONS,
  TOOL_DESCRIPTIONS,
  toolAnnotations,
} from "./tool-schemas.js";
import { listRegisteredToolNames, runAdminMcpTool } from "./tools.js";

function asMcpSchema(schema: unknown): AnySchema {
  return schema as AnySchema;
}

const ADVERTISED_SCHEMAS: Record<string, unknown> = {
  ping: advertisedEmptySchema,
  admin_whoami: advertisedEmptySchema,
  list_offers: advertisedListOffersSchema,
  get_offer: advertisedIdSchema,
  search_users: advertisedSearchUsersSchema,
  list_conversions: advertisedListConversionsSchema,
  list_withdrawals: advertisedListWithdrawalsSchema,
  list_missing_orders: advertisedListMissingOrdersSchema,
  list_banners: advertisedMarketSchema,
  list_quests: advertisedEmptySchema,
  list_markets: advertisedEmptySchema,
  get_fee_rate: advertisedEmptySchema,
  list_activity: advertisedListActivitySchema,
  get_dashboard_numbers: advertisedDashboardNumbersSchema,
  get_withdrawal_detail: advertisedWithdrawalDetailSchema,
  get_member_summary: advertisedMemberSummarySchema,
  update_offer_tracking: advertisedUpdateTrackingSchema,
  set_offer_country: advertisedSetCountrySchema,
  approve_offer: advertisedApproveOfferSchema,
  reject_offer: advertisedRejectOfferSchema,
  save_top_brands: advertisedSaveTopBrandsSchema,
  admin_catalog: advertisedCatalogSchema,
  admin_read: advertisedCatalogReadSchema,
  admin_write: advertisedCatalogWriteSchema,
};

export function createAdminMcpServer(options: {
  client: AdminMcpClient;
  writesEnabled: boolean;
}) {
  const server = new McpServer(
    { name: "gogocash-admin", version: "0.1.0" },
    { instructions: SERVER_INSTRUCTIONS },
  );

  for (const name of listRegisteredToolNames(options.writesEnabled)) {
    server.registerTool(
      name,
      {
        description: TOOL_DESCRIPTIONS[name] ?? name,
        inputSchema: asMcpSchema(
          ADVERTISED_SCHEMAS[name] ?? advertisedEmptySchema,
        ),
        annotations: toolAnnotations(
          name,
          (ALLOWED_WRITE_TOOLS as readonly string[]).includes(name),
        ),
      },
      async (input: unknown) =>
        runAdminMcpTool(
          name,
          {
            client: options.client,
            writesEnabled: options.writesEnabled,
          },
          input,
        ),
    );
  }

  return server;
}
