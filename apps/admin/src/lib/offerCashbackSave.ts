import type { OfferRequestForm } from "@/types/api";
import { serializeCompetitorRates } from "@/lib/competitorRates";
import { serializeOfferProductTypes } from "@/lib/productTypeDraft";

export type CashbackPatchFields = Pick<
  OfferRequestForm,
  "commission_store" | "max_cap" | "all_product_types" | "product_types"
> & {
  /**
   * #5525: sent only when given. A save that does not edit the competitor
   * rates leaves them out, and the API keeps the stored ones, so it never
   * writes back rates read before another admin saved them.
   */
  competitor_rates?: OfferRequestForm["competitor_rates"];
};

/** Multipart fields for PATCH /admin/update-offer cashback economics. */
export function appendCashbackPatchFields(
  fd: FormData,
  fields: CashbackPatchFields,
): void {
  if (
    fields.commission_store != null &&
    Number.isFinite(fields.commission_store)
  ) {
    fd.append("commission_store", String(fields.commission_store));
  }
  if (fields.max_cap != null && Number.isFinite(fields.max_cap)) {
    fd.append("max_cap", String(fields.max_cap));
  }
  fd.append("all_product_types", String(fields.all_product_types));
  fd.append(
    "product_types",
    JSON.stringify(serializeOfferProductTypes(fields.product_types ?? [])),
  );
  if (fields.competitor_rates !== undefined) {
    fd.append(
      "competitor_rates",
      serializeCompetitorRates(fields.competitor_rates),
    );
  }
}
