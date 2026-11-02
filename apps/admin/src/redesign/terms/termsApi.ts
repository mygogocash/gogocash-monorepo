import { ADMIN_V2_SUMMARY_PATHS } from "@gogocash/contracts";
import type {
  AdminV2CategoriesSummary,
  AdminV2SummaryResponse,
} from "@gogocash/contracts";

import client from "@/lib/axios/client";
import { multipartPostConfig } from "@/lib/multipartFormHeaders";
import { buildPolicyAggregateFormData } from "@/lib/policyAggregateCommand";
import type { CategoryIconKey } from "@/components/policy/CategoryIcon";
import type { ResCategoryList } from "@/types/category";

import { activeTermsCategories, type CategoryPolicyEntry } from "./termsModel";

/**
 * The brand count (#4361 summary) is a bounded read on the server; the page
 * gives it 5 seconds and shows "could not load", never 0, when it runs out.
 */
export const TERMS_COUNT_TIMEOUT_MS = 5_000;

/** The category list Category (page 33) shows, active and legacy only. */
export async function listTermsCategories(): Promise<ResCategoryList[]> {
  const { data } = await client.get<ResCategoryList[]>(
    "/offer/admin/category/list",
  );
  return Array.isArray(data) ? activeTermsCategories(data) : [];
}

/** Every saved policy: banner and terms blocks per category. */
export async function listCategoryPolicies(): Promise<CategoryPolicyEntry[]> {
  const { data } = await client.get<CategoryPolicyEntry[]>(
    "/policy/category-list",
  );
  return Array.isArray(data) ? data : [];
}

/** `items[<category id>].counts.terms_brands`; a category with no number is left out. */
export async function listTermsBrandCounts(): Promise<Record<string, number>> {
  const { data } = await client.get<
    AdminV2SummaryResponse<AdminV2CategoriesSummary>
  >(ADMIN_V2_SUMMARY_PATHS.categories, { timeout: TERMS_COUNT_TIMEOUT_MS });
  const counts: Record<string, number> = {};
  for (const [id, item] of Object.entries(data.summary?.items ?? {})) {
    const value = item?.counts?.terms_brands;
    if (typeof value === "number" && Number.isFinite(value)) counts[id] = value;
  }
  return counts;
}

export type SaveCategoryTermsInput = {
  categoryId: string;
  /** The category's own name, sent unchanged: this page never renames. */
  categoryName: string;
  /** The category's own icon, sent unchanged. */
  iconKey: CategoryIconKey;
  policy: Record<string, unknown>;
  defaultBanner: File | null;
  /** Idempotency key: the same key for a retry of the same save. */
  requestKey: string;
};

/**
 * One atomic write, the same command the classic Policy Management save
 * sends (`PUT /policy/aggregate`): the policy blocks and the optional banner
 * picture together.
 */
export async function saveCategoryTerms(
  input: SaveCategoryTermsInput,
): Promise<void> {
  const form = buildPolicyAggregateFormData(input);
  await client.put("/policy/aggregate", form, multipartPostConfig());
}
