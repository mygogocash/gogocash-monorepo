import type { OfferRequestForm } from "@/types/api";
import { serializeCompetitorRates } from "@/lib/competitorRates";
import { isMaxCapOn } from "@/lib/offerMaxCap";
import { serializeOfferProductTypes } from "@/lib/productTypeDraft";

export type CashbackPatchFields = Pick<
  OfferRequestForm,
  | "commission_store"
  | "max_cap"
  | "all_product_types"
  | "product_types"
  | "competitor_rates"
>;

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
  // #2837: Max cap is a switch. On sends the amount; Off sends "" so the
  // server stores no cap (a missing field would keep the old one).
  fd.append(
    "max_cap",
    isMaxCapOn(fields.max_cap) ? String(fields.max_cap) : "",
  );
  fd.append("all_product_types", String(fields.all_product_types));
  fd.append(
    "product_types",
    JSON.stringify(serializeOfferProductTypes(fields.product_types ?? [])),
  );
  fd.append(
    "competitor_rates",
    serializeCompetitorRates(fields.competitor_rates),
  );
}
