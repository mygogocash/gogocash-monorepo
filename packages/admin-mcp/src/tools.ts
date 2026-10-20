import { z, ZodError } from "zod/v4";
import { AdminMcpApiError, type AdminMcpClient } from "./client.ts";
import {
  ALLOWED_WRITE_TOOLS,
  assertToolAllowed,
  isDeniedAdminMcpTool,
} from "./deny.ts";
import {
  classifySearchQuery,
  redactActivityPage,
  redactConversionPage,
  redactMissingOrderPage,
  redactUserRow,
  redactWithdrawPage,
} from "./redact.ts";
import { INPUT_LIMITS } from "./tool-schemas.ts";

export type JsonToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

function jsonResult(data: unknown): JsonToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(message: string): JsonToolResult {
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  };
}

const confirmSchema = z.object({
  confirm: z.literal(true),
});

export type AdminMcpToolContext = {
  client: AdminMcpClient;
  writesEnabled: boolean;
};

const READ_TOOLS = [
  "ping",
  "admin_whoami",
  "list_offers",
  "get_offer",
  "search_users",
  "list_conversions",
  "list_withdrawals",
  "list_missing_orders",
  "list_banners",
  "list_quests",
  "list_markets",
  "get_fee_rate",
  "list_activity",
] as const;

type ToolHandler = (
  ctx: AdminMcpToolContext,
  input: unknown,
) => Promise<JsonToolResult>;

const handlers: Record<string, ToolHandler> = {
  ping: async () => jsonResult({ ok: true, server: "gogocash-admin-mcp" }),

  admin_whoami: async (ctx) =>
    jsonResult(await ctx.client.request("/admin/profile")),

  list_offers: async (ctx, input) => {
    const { search, page, limit } = z
      .object({
        search: z.string().max(INPUT_LIMITS.search).optional(),
        page: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      })
      .parse(input ?? {});
    const params = new URLSearchParams();
    params.set("page", String(page ?? 1));
    params.set("limit", String(limit ?? 20));
    if (search?.trim()) params.set("search", search.trim());
    return jsonResult(
      await ctx.client.request(`/offer/admin?${params.toString()}`),
    );
  },

  get_offer: async (ctx, input) => {
    const { id } = z
      .object({ id: z.string().min(1).max(INPUT_LIMITS.id) })
      .parse(input);
    return jsonResult(
      await ctx.client.request(`/offer/admin/${encodeURIComponent(id)}`),
    );
  },

  search_users: async (ctx, input) => {
    const { search, page } = z
      .object({
        search: z.string().max(INPUT_LIMITS.search).optional(),
        page: z.coerce.number().int().min(1).optional(),
      })
      .parse(input ?? {});
    const params = new URLSearchParams();
    params.set("page", String(page ?? 1));
    if (search?.trim()) params.set("search", search.trim());
    const body = await ctx.client.request<{
      data?: Array<Record<string, unknown>>;
      total?: number;
    }>(`/user?${params.toString()}`);
    const rows = Array.isArray(body.data) ? body.data : [];
    return jsonResult({
      query_kind: classifySearchQuery(search),
      query_len: search?.trim().length ?? 0,
      total: body.total ?? rows.length,
      data: rows.map((row) => redactUserRow(row)),
    });
  },

  list_conversions: async (ctx, input) => {
    const { page } = z
      .object({ page: z.coerce.number().int().min(1).optional() })
      .parse(input ?? {});
    const params = new URLSearchParams();
    params.set("page", String(page ?? 1));
    const body = await ctx.client.request(
      `/admin/conversion-all?${params.toString()}`,
    );
    return jsonResult(redactConversionPage(body));
  },

  list_withdrawals: async (ctx, input) => {
    const { page } = z
      .object({ page: z.coerce.number().int().min(1).optional() })
      .parse(input ?? {});
    const params = new URLSearchParams();
    params.set("page", String(page ?? 1));
    const body = await ctx.client.request(
      `/admin/withdraw-all?${params.toString()}`,
    );
    return jsonResult(redactWithdrawPage(body));
  },

  list_missing_orders: async (ctx) =>
    jsonResult(
      redactMissingOrderPage(await ctx.client.request("/admin/missing-orders")),
    ),

  list_banners: async (ctx) =>
    jsonResult(await ctx.client.request("/admin/banner-home")),

  list_quests: async (ctx) =>
    jsonResult(await ctx.client.request("/point/admin-get-quest")),

  list_markets: async (ctx) =>
    jsonResult(await ctx.client.request("/admin/market-availability")),

  get_fee_rate: async (ctx) =>
    jsonResult(await ctx.client.request("/admin/get-fee-rate")),

  list_activity: async (ctx, input) => {
    const { page } = z
      .object({ page: z.coerce.number().int().min(1).optional() })
      .parse(input ?? {});
    const params = new URLSearchParams();
    params.set("page", String(page ?? 1));
    return jsonResult(
      redactActivityPage(
        await ctx.client.request(`/admin/activity?${params.toString()}`),
      ),
    );
  },

  update_offer_tracking: async (ctx, input) => {
    const parsed = z
      .object({
        id: z.string().min(1).max(INPUT_LIMITS.id),
        tracking_link: z
          .string()
          .regex(/^https:\/\/\S+$/)
          .max(INPUT_LIMITS.url)
          .optional(),
        merchant_domains: z
          .array(z.string().min(1).max(253))
          .max(20)
          .optional(),
        confirm: z.literal(true),
      })
      .refine(
        (value) =>
          value.tracking_link !== undefined ||
          value.merchant_domains !== undefined,
        { message: "Provide tracking_link and/or merchant_domains" },
      )
      .parse(input);
    const response = await ctx.client.request(
      `/admin/offer/${encodeURIComponent(parsed.id)}/tracking`,
      {
        method: "PATCH",
        body: JSON.stringify({
          ...(parsed.tracking_link
            ? { tracking_link: parsed.tracking_link }
            : {}),
          ...(parsed.merchant_domains
            ? { merchant_domains: parsed.merchant_domains }
            : {}),
        }),
      },
    );
    return jsonResult(response);
  },

  set_offer_country: async (ctx, input) => {
    const parsed = z
      .object({
        id: z.string().min(1).max(INPUT_LIMITS.id),
        market: z.string().length(2),
        op: z.enum(["add", "remove"]),
        confirm: z.literal(true),
      })
      .parse(input);
    return jsonResult(
      await ctx.client.request(
        `/admin/offer/${encodeURIComponent(parsed.id)}/country-membership`,
        {
          method: "PATCH",
          body: JSON.stringify({ market: parsed.market, op: parsed.op }),
        },
      ),
    );
  },

  approve_offer: async (ctx, input) => {
    const parsed = z
      .object({
        id: z.string().min(1).max(INPUT_LIMITS.id),
        // #3112: "Partner allows cashback". The API refuses (409) to approve
        // an unanswered offer unless the answer rides with the approval, and
        // saves it only while none is stored.
        cashback_allowed: z.boolean().optional(),
        confirm: z.literal(true),
      })
      .parse(input);
    return jsonResult(
      await ctx.client.request(
        `/admin/offer/${encodeURIComponent(parsed.id)}/approve`,
        {
          method: "POST",
          body: JSON.stringify(
            parsed.cashback_allowed === undefined
              ? {}
              : { cashback_allowed: parsed.cashback_allowed },
          ),
        },
      ),
    );
  },

  reject_offer: async (ctx, input) => {
    const parsed = z
      .object({
        id: z.string().min(1).max(INPUT_LIMITS.id),
        reason: z.string().min(1).max(INPUT_LIMITS.reason),
        confirm: z.literal(true),
      })
      .parse(input);
    return jsonResult(
      await ctx.client.request(
        `/admin/offer/${encodeURIComponent(parsed.id)}/reject`,
        {
          method: "POST",
          body: JSON.stringify({ reason: parsed.reason }),
        },
      ),
    );
  },

  save_top_brands: async (ctx, input) => {
    const parsed = z
      .object({
        offer_ids: z
          .array(z.string().min(1).max(INPUT_LIMITS.id))
          .min(1)
          .max(16),
        confirm: z.literal(true),
      })
      .parse(input);
    return jsonResult(
      await ctx.client.request("/admin/top-brands", {
        method: "PUT",
        body: JSON.stringify({
          brands: parsed.offer_ids.map((offerId) => ({
            offerId,
            cashback: "",
          })),
        }),
      }),
    );
  },
};

export function listRegisteredToolNames(writesEnabled: boolean): string[] {
  const names: string[] = [...READ_TOOLS];
  if (writesEnabled) names.push(...ALLOWED_WRITE_TOOLS);
  for (const name of names) assertToolAllowed(name);
  return names;
}

export async function runAdminMcpTool(
  name: string,
  ctx: AdminMcpToolContext,
  input: unknown,
): Promise<JsonToolResult> {
  if (isDeniedAdminMcpTool(name)) {
    return errorResult(`Admin MCP refuses ${name}.`);
  }
  const writeTool = (ALLOWED_WRITE_TOOLS as readonly string[]).includes(name);
  if (writeTool && !ctx.writesEnabled) {
    return errorResult("Admin MCP writes are disabled.");
  }
  if (writeTool) {
    const parsed = confirmSchema.safeParse(input);
    if (!parsed.success) {
      return errorResult("Write tools require confirm: true.");
    }
  }
  if (!Object.hasOwn(handlers, name)) {
    return errorResult(`Unknown tool: ${name}`);
  }
  const handler = handlers[name];
  try {
    return await handler(ctx, input);
  } catch (error) {
    if (error instanceof ZodError) {
      return errorResult("Invalid tool arguments.");
    }
    if (error instanceof AdminMcpApiError) {
      return errorResult(`API ${error.status}`);
    }
    return errorResult("tool failed");
  }
}
