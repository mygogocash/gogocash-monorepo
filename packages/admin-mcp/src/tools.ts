import { z, ZodError } from "zod/v4";
import {
  CatalogInputError,
  catalogRead,
  catalogWrite,
  listCatalog,
} from "./catalog-tools.ts";
import {
  executeAction,
  prepareAction,
  type ActionRuntime,
} from "./actions.ts";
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
  redactDashboardNumbers,
  redactMissingOrderPage,
  redactMemberSummary,
  redactWithdrawalDetail,
  redactUserRow,
  redactWithdrawPage,
} from "./redact.ts";
import {
  ACTIVITY_DATE_PATTERN,
  ACTIVITY_FILTER_LIMITS,
  DASHBOARD_DEFAULT_RANGE,
  DASHBOARD_RANGES,
  INPUT_LIMITS,
  MARKET_CODE,
  READ_PAGE_SIZES,
  READ_STATUS_FILTERS,
  activityInstant,
} from "./tool-schemas.ts";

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

const pageInput = z.coerce.number().int().min(1).optional();

/**
 * #5706 S16: a launch market's two letters, sent upper-cased. Anything else is
 * refused before the API is called; the API would read it as no filter and
 * return every market's rows.
 */
const marketInput = z
  .string()
  .regex(MARKET_CODE)
  .transform((code) => code.toUpperCase())
  .optional();

function statusInput(name: keyof typeof READ_STATUS_FILTERS) {
  return z.enum(READ_STATUS_FILTERS[name]).optional();
}

/**
 * The query of one list page: the page, the page size the tool's description
 * names (#5706 S16), and each filter that was asked for.
 */
function listQuery(
  page: number | undefined,
  limit: number,
  filters: Record<string, string | undefined> = {},
): string {
  const params = new URLSearchParams();
  params.set("page", String(page ?? 1));
  params.set("limit", String(limit));
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, value);
  }
  return params.toString();
}

/** A finite number from an API page, or undefined. */
function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

export type AdminMcpToolContext = {
  client: AdminMcpClient;
  writesEnabled: boolean;
  /**
   * Money, access and outreach actions (actions.ts). Present only on the
   * hosted Worker with Access sign-in, an approval secret and at least one
   * action switched on.
   */
  actions?: ActionRuntime;
};

/**
 * Prepare-approve-execute tools for money, access and outreach routes. They
 * need the writes switch and an action runtime; a person approves each call.
 */
export const ACTION_TOOL_NAMES: readonly string[] = [
  "admin_action_prepare",
  "admin_action_execute",
];

/**
 * Route-catalog tools (catalog-tools.ts). Their results follow whatever route
 * they call, so the curated read tools' description rules (result shape,
 * units, page size) do not apply, and the in-page WebMCP leaves them out.
 */
export const CATALOG_TOOL_NAMES: readonly string[] = [
  "admin_catalog",
  "admin_read",
  "admin_write",
];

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
  // #5708 S18 slice 1 (founder decision Q7, 7 Nov 2026): reads only.
  "get_dashboard_numbers",
  // #5708 S18 slice 2: one withdrawal, redacted.
  "get_withdrawal_detail",
  // #5708 S18 slice 3: one member, redacted.
  "get_member_summary",
  // Catalog (route-catalog.ts): every admin page's read routes, scrubbed.
  "admin_catalog",
  "admin_read",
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
    const { search, page, limit, status, market } = z
      .object({
        search: z.string().max(INPUT_LIMITS.search).optional(),
        page: pageInput,
        limit: z.coerce.number().int().min(1).max(100).optional(),
        status: statusInput("list_offers"),
        market: marketInput,
      })
      .parse(input ?? {});
    const query = listQuery(page, limit ?? READ_PAGE_SIZES.list_offers, {
      search: search?.trim(),
      status,
      market,
    });
    return jsonResult(await ctx.client.request(`/offer/admin?${query}`));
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
    const { search, page, market } = z
      .object({
        search: z.string().max(INPUT_LIMITS.search).optional(),
        page: pageInput,
        market: marketInput,
      })
      .parse(input ?? {});
    const query = listQuery(page, READ_PAGE_SIZES.search_users, {
      search: search?.trim(),
      market,
    });
    const body = await ctx.client.request<{
      data?: Array<Record<string, unknown>>;
      total?: number;
      pagination?: Record<string, unknown>;
    }>(`/user?${query}`);
    const rows = Array.isArray(body.data) ? body.data : [];
    const paging = body.pagination ?? {};
    return jsonResult({
      query_kind: classifySearchQuery(search),
      query_len: search?.trim().length ?? 0,
      // #5706 S16: the server's count of matches, not this page's rows.
      total: count(paging.total) ?? count(body.total) ?? rows.length,
      page: count(paging.page),
      totalPages: count(paging.totalPages),
      data: rows.map((row) => redactUserRow(row)),
    });
  },

  list_conversions: async (ctx, input) => {
    const { page, status, market } = z
      .object({
        page: pageInput,
        status: statusInput("list_conversions"),
        market: marketInput,
      })
      .parse(input ?? {});
    const query = listQuery(page, READ_PAGE_SIZES.list_conversions, {
      status,
      market,
    });
    const body = await ctx.client.request(`/admin/conversion-all?${query}`);
    return jsonResult(redactConversionPage(body));
  },

  list_withdrawals: async (ctx, input) => {
    const { page, status, market } = z
      .object({
        page: pageInput,
        status: statusInput("list_withdrawals"),
        market: marketInput,
      })
      .parse(input ?? {});
    const query = listQuery(page, READ_PAGE_SIZES.list_withdrawals, {
      status,
      market,
    });
    const body = await ctx.client.request(`/admin/withdraw-all?${query}`);
    return jsonResult(redactWithdrawPage(body));
  },

  list_missing_orders: async (ctx, input) => {
    const { page, status } = z
      .object({
        page: pageInput,
        status: statusInput("list_missing_orders"),
      })
      .parse(input ?? {});
    const query = listQuery(page, READ_PAGE_SIZES.list_missing_orders, {
      status,
    });
    const body = await ctx.client.request(`/admin/missing-orders?${query}`);
    return jsonResult(redactMissingOrderPage(body));
  },

  list_banners: async (ctx, input) => {
    const { market } = z.object({ market: marketInput }).parse(input ?? {});
    const query = market ? `?${new URLSearchParams({ market })}` : "";
    return jsonResult(await ctx.client.request(`/admin/banner-home${query}`));
  },

  list_quests: async (ctx) =>
    jsonResult(await ctx.client.request("/point/admin-get-quest")),

  list_markets: async (ctx) =>
    jsonResult(await ctx.client.request("/admin/market-availability")),

  get_fee_rate: async (ctx) =>
    jsonResult(await ctx.client.request("/admin/get-fee-rate")),

  // #5708 S18 slice 4: the Platform activity page's filters. Unknown keys,
  // over-long text, a bad date and an inverted range fail before the API.
  list_activity: async (ctx, input) => {
    const activityDate = z
      .string()
      .max(ACTIVITY_FILTER_LIMITS.date)
      .regex(ACTIVITY_DATE_PATTERN)
      .refine((value) => activityInstant(value) !== undefined);
    const parsed = z
      .object({
        page: pageInput,
        search: z.string().max(ACTIVITY_FILTER_LIMITS.search).optional(),
        action: z.string().max(ACTIVITY_FILTER_LIMITS.text).optional(),
        actor_id: z.string().max(ACTIVITY_FILTER_LIMITS.text).optional(),
        entity_id: z.string().max(ACTIVITY_FILTER_LIMITS.text).optional(),
        from: activityDate.optional(),
        to: activityDate.optional(),
        include_reads: z.boolean().optional(),
      })
      .strict()
      .superRefine((value, issueCtx) => {
        if (!value.from || !value.to) return;
        const from = activityInstant(value.from);
        const to = activityInstant(value.to);
        if (from !== undefined && to !== undefined && from > to) {
          issueCtx.addIssue({
            code: "custom",
            message: "from must be before or equal to to",
            path: ["from"],
          });
        }
      })
      .parse(input ?? {});
    const text = (value: string | undefined) => {
      const trimmed = value?.trim();
      return trimmed ? trimmed : undefined;
    };
    const query = listQuery(parsed.page, READ_PAGE_SIZES.list_activity, {
      search: text(parsed.search),
      action: text(parsed.action),
      actor_id: text(parsed.actor_id),
      entity_id: text(parsed.entity_id),
      from: parsed.from,
      to: parsed.to,
      include_reads: parsed.include_reads ? "true" : undefined,
    });
    return jsonResult(
      redactActivityPage(await ctx.client.request(`/admin/activity?${query}`)),
    );
  },

  // #5708 S18 slice 1: the dashboard numbers for one window and market.
  get_dashboard_numbers: async (ctx, input) => {
    const { range, market } = z
      .object({
        range: z.enum(DASHBOARD_RANGES).optional(),
        market: marketInput,
      })
      .parse(input ?? {});
    const params = new URLSearchParams({
      range: range ?? DASHBOARD_DEFAULT_RANGE,
    });
    if (market) params.set("market", market);
    const body = await ctx.client.request(`/admin/dashboard/numbers?${params}`);
    return jsonResult(redactDashboardNumbers(body));
  },

  // #5708 S18 slice 2: one parent withdrawal, redacted before it is returned.
  get_withdrawal_detail: async (ctx, input) => {
    const { id } = z
      .object({
        id: z.string().regex(/^[a-fA-F0-9]{24}$/),
      })
      .parse(input);
    const body = await ctx.client.request(
      `/admin/withdrawals/${encodeURIComponent(id)}`,
    );
    return jsonResult(redactWithdrawalDetail(body));
  },

  // #5708 S18 slice 3: one member, redacted before it is returned.
  get_member_summary: async (ctx, input) => {
    const { id } = z
      .object({
        id: z.string().regex(/^[a-fA-F0-9]{24}$/),
      })
      .parse(input);
    const body = await ctx.client.request(
      `/admin/members/${encodeURIComponent(id)}/summary`,
    );
    return jsonResult(redactMemberSummary(body));
  },

  admin_catalog: async (_ctx, input) => jsonResult(listCatalog(input)),

  admin_read: async (ctx, input) =>
    jsonResult(await catalogRead(ctx.client, input)),

  admin_write: async (ctx, input) =>
    jsonResult(await catalogWrite(ctx.client, input)),

  admin_action_prepare: async (ctx, input) =>
    jsonResult(await prepareAction(ctx.client, ctx.actions, input)),

  admin_action_execute: async (ctx, input) =>
    jsonResult(await executeAction(ctx.client, ctx.actions, input)),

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

export function listRegisteredToolNames(
  writesEnabled: boolean,
  actionsEnabled = false,
): string[] {
  const names: string[] = [...READ_TOOLS];
  if (writesEnabled) names.push(...ALLOWED_WRITE_TOOLS);
  if (writesEnabled && actionsEnabled) names.push(...ACTION_TOOL_NAMES);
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
  if (ACTION_TOOL_NAMES.includes(name) && (!ctx.writesEnabled || !ctx.actions)) {
    return errorResult(
      "Money, access and outreach actions are not set up on this server.",
    );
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
    if (error instanceof CatalogInputError) {
      return errorResult(error.message);
    }
    if (error instanceof AdminMcpApiError) {
      return errorResult(`API ${error.status}`);
    }
    return errorResult("tool failed");
  }
}
