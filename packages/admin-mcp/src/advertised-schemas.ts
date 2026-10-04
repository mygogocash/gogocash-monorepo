import { z as z3 } from "zod/v3";
import { INPUT_LIMITS } from "./tool-schemas.js";

// SDK JSON Schema converter needs the same Zod 3 instance it was compiled
// against. Handlers still parse with Zod 4.
export const advertisedEmptySchema = z3.object({});

export const advertisedPageSchema = z3.object({
  page: z3.number().int().min(1).optional(),
});

export const advertisedListOffersSchema = z3.object({
  search: z3.string().max(INPUT_LIMITS.search).optional(),
  page: z3.number().int().min(1).optional(),
  limit: z3.number().int().min(1).max(100).optional(),
});

export const advertisedIdSchema = z3.object({
  id: z3.string().min(1).max(INPUT_LIMITS.id),
});

export const advertisedSearchUsersSchema = z3.object({
  search: z3.string().max(INPUT_LIMITS.search).optional(),
  page: z3.number().int().min(1).optional(),
});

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
