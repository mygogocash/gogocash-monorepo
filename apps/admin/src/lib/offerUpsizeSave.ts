import type { OfferRequestForm } from "@/types/api";
import type { MaxCapCurrency } from "@/lib/offerMaxCap";
import { serializeOfferProductTypes } from "@/lib/productTypeDraft";

export type UpsizePatchFields = Pick<
  OfferRequestForm,
  | "upsize_start_date"
  | "upsize_end_date"
  | "upsize_start_time"
  | "upsize_end_time"
  | "upsize_all_product_types"
  | "upsize_special_commission"
  | "upsize_max_cap"
  | "upsize_product_types"
>;

/**
 * Multipart fields for PATCH /admin/update-offer upsize event (#471).
 *
 * #4365: `capCurrency` is the currency the payout counts the upsize Max cap
 * in (`maxCapCurrency` of the program currency), the one the form shows. It
 * goes with a positive cap, so the API checks the currency the admin was
 * shown (`checkAdminV2UpsizeMaxCapCurrency`) and refuses a save made under a
 * label that no longer matches the program. No cap, no currency: the API
 * needs none to clear one. Both upsize saves (the classic program form and
 * the program page) build their body here.
 *
 * The API refuses a positive cap sent with no currency (review round 5), and
 * reads the sent text as a number. So "positive" is judged on that text, as
 * the API reads it: a cap held as text ("500") goes with its currency too.
 */
export function appendUpsizePatchFields(
  fd: FormData,
  fields: UpsizePatchFields,
  capCurrency: MaxCapCurrency,
): void {
  fd.append("upsize_start_date", fields.upsize_start_date ?? "");
  fd.append("upsize_end_date", fields.upsize_end_date ?? "");
  fd.append("upsize_start_time", fields.upsize_start_time ?? "");
  fd.append("upsize_end_time", fields.upsize_end_time ?? "");
  fd.append(
    "upsize_all_product_types",
    String(fields.upsize_all_product_types ?? true),
  );
  fd.append(
    "upsize_special_commission",
    fields.upsize_special_commission == null
      ? ""
      : String(fields.upsize_special_commission),
  );
  const cap =
    fields.upsize_max_cap == null ? "" : String(fields.upsize_max_cap);
  fd.append("upsize_max_cap", cap);
  const capAsRead = Number(cap);
  if (Number.isFinite(capAsRead) && capAsRead > 0) {
    fd.append("upsize_max_cap_currency", capCurrency);
  }
  fd.append(
    "upsize_product_types",
    JSON.stringify(
      serializeOfferProductTypes(fields.upsize_product_types ?? []),
    ),
  );
}
