import { z as z3 } from "zod/v3";
import {
  ACTIVITY_DATE_PATTERN,
  ACTIVITY_FILTER_LIMITS,
  DASHBOARD_RANGES,
  INPUT_LIMITS,
  MARKET_CODE,
  READ_STATUS_FILTERS,
  activityInstant,
} from "./tool-schemas.js";

// SDK JSON Schema converter needs the same Zod 3 instance it was compiled
// against. Handlers still parse with Zod 4.
export const advertisedEmptySchema = z3.object({});

/** #5706 S16: a launch market's two-letter code (`MARKET_CODE`). */
const advertisedMarket = z3.string().length(2).regex(MARKET_CODE).optional();

export const advertisedListOffersSchema = z3.object({
  search: z3.string().max(INPUT_LIMITS.search).optional(),
  page: z3.number().int().min(1).optional(),
  limit: z3.number().int().min(1).max(100).optional(),
  status: z3.enum(READ_STATUS_FILTERS.list_offers).optional(),
  market: advertisedMarket,
});

export const advertisedIdSchema = z3.object({
  id: z3.string().min(1).max(INPUT_LIMITS.id),
});

export const advertisedSearchUsersSchema = z3.object({
  search: z3.string().max(INPUT_LIMITS.search).optional(),
  page: z3.number().int().min(1).optional(),
  market: advertisedMarket,
});

export const advertisedListConversionsSchema = z3.object({
  page: z3.number().int().min(1).optional(),
  status: z3.enum(READ_STATUS_FILTERS.list_conversions).optional(),
  market: advertisedMarket,
});

export const advertisedListWithdrawalsSchema = z3.object({
  page: z3.number().int().min(1).optional(),
  status: z3.enum(READ_STATUS_FILTERS.list_withdrawals).optional(),
  market: advertisedMarket,
});

export const advertisedListMissingOrdersSchema = z3.object({
  page: z3.number().int().min(1).optional(),
  status: z3.enum(READ_STATUS_FILTERS.list_missing_orders).optional(),
});

/** `list_banners`: which market's home banner set. */
export const advertisedMarketSchema = z3.object({ market: advertisedMarket });

export const advertisedUpdateTrackingSchema = z3.object({
  id: z3.string().min(1).max(INPUT_LIMITS.id),
  tracking_link: z3
    .string()
    .regex(/^https:\/\/\S+$/)
    .max(INPUT_LIMITS.url)
    .optional(),
  merchant_domains: z3.array(z3.string().min(1).max(253)).max(20).optional(),
  confirm: z3.literal(true),
});

export const advertisedSetCountrySchema = z3.object({
  id: z3.string().min(1).max(INPUT_LIMITS.id),
  market: z3.string().length(2),
  op: z3.enum(["add", "remove"]),
  confirm: z3.literal(true),
});

export const advertisedApproveOfferSchema = z3.object({
  id: z3.string().min(1).max(INPUT_LIMITS.id),
  // #3112: "Partner allows cashback", required by the API when the offer has
  // no stored answer; saved only while none is stored.
  cashback_allowed: z3.boolean().optional(),
  confirm: z3.literal(true),
});

export const advertisedRejectOfferSchema = z3.object({
  id: z3.string().min(1).max(INPUT_LIMITS.id),
  reason: z3.string().min(1).max(INPUT_LIMITS.reason),
  confirm: z3.literal(true),
});

export const advertisedSaveTopBrandsSchema = z3.object({
  offer_ids: z3.array(z3.string().min(1).max(INPUT_LIMITS.id)).min(1).max(16),
  confirm: z3.literal(true),
});

/** #5708 S18 slice 1: `get_dashboard_numbers`, one window and one market. */
export const advertisedDashboardNumbersSchema = z3.object({
  range: z3.enum(DASHBOARD_RANGES).optional(),
  market: advertisedMarket,
});

/** #5708 S18 slice 2: `get_withdrawal_detail`, one 24-character withdrawal id. */
export const advertisedWithdrawalDetailSchema = z3.object({
  id: z3.string().regex(/^[a-fA-F0-9]{24}$/),
});

/** #5708 S18 slice 3: `get_member_summary`, one 24-character member id. */
export const advertisedMemberSummarySchema = z3.object({
  id: z3.string().regex(/^[a-fA-F0-9]{24}$/),
});

const advertisedActivityDate = z3
  .string()
  .max(ACTIVITY_FILTER_LIMITS.date)
  .regex(ACTIVITY_DATE_PATTERN)
  .refine((value) => activityInstant(value) !== undefined);

/** #5708 S18 slice 4: `list_activity`, the Platform activity page's filters. */
export const advertisedListActivitySchema = z3
  .object({
    page: z3.number().int().min(1).optional(),
    search: z3.string().max(ACTIVITY_FILTER_LIMITS.search).optional(),
    action: z3.string().max(ACTIVITY_FILTER_LIMITS.text).optional(),
    actor_id: z3.string().max(ACTIVITY_FILTER_LIMITS.text).optional(),
    entity_id: z3.string().max(ACTIVITY_FILTER_LIMITS.text).optional(),
    from: advertisedActivityDate.optional(),
    to: advertisedActivityDate.optional(),
    include_reads: z3.boolean().optional(),
  })
  .strict()
  .superRefine((value, issueCtx) => {
    if (!value.from || !value.to) return;
    const from = activityInstant(value.from);
    const to = activityInstant(value.to);
    if (from !== undefined && to !== undefined && from > to) {
      issueCtx.addIssue({
        code: z3.ZodIssueCode.custom,
        message: "from must be before or equal to to",
        path: ["from"],
      });
    }
  });

/** Route-catalog tools (catalog-tools.ts). */
export const advertisedCatalogSchema = z3
  .object({
    section: z3.string().max(40).optional(),
    kind: z3.enum(["read", "write", "money", "access", "outreach"]).optional(),
    search: z3.string().max(80).optional(),
    page: z3.number().int().min(1).optional(),
  })
  .strict();

const advertisedRouteId = z3.string().max(64).regex(/^[a-z0-9_]{1,64}$/);
const advertisedPathParams = z3
  .record(z3.union([z3.string().max(128), z3.number()]))
  .optional();

export const advertisedCatalogReadSchema = z3
  .object({
    route: advertisedRouteId,
    path_params: advertisedPathParams,
    query: z3
      .record(z3.union([z3.string().max(200), z3.number(), z3.boolean()]))
      .optional(),
  })
  .strict();

export const advertisedCatalogWriteSchema = z3
  .object({
    route: advertisedRouteId,
    path_params: advertisedPathParams,
    body: z3.record(z3.unknown()).optional(),
    confirm: z3.literal(true),
  })
  .strict();
