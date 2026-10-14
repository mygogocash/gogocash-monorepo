// The catalog.offers read GET /admin/landing-rails makes (W1 S2b): Nest's
// offerModel.find({ _id: { $in: ids } }), as the rows the admin-api Worker
// rebuilds each offer document from (apps/admin-api/src/w1/offer-row.ts). It
// lives here, beside the table's DDL, so a SECURITY DEFINER read (W1 S4a,
// src/ddl/w1-reads.ts) can run it verbatim and grant exactly the columns it
// names. Dependency-free: the Worker bundles it.

/** How a slot's cells hold its value (packages/data-model/src/transform/model.ts SlotShape, for catalog.offers). */
export type OfferSlotKind = "id" | "integer" | "text" | "boolean" | "objectId" | "timestamptz" | "numeric" | "structured";

/**
 * The offers transform model's slots, in its order: the _extra_bson order
 * envelope's token k names slot k-1 (packages/data-model/src/transform/
 * codec.ts encodeFields). apps/admin-api/test/offer-row.spec.ts checks this
 * list against modelFor(contracts/code/offers.json).
 */
export const OFFER_SLOTS: readonly (readonly [name: string, kind: OfferSlotKind])[] = [
  ["_id", "id"],
  ["__v", "integer"],
  ["affiliate_network_id", "text"],
  ["all_product_types", "boolean"],
  ["allows_deep_linking", "boolean"],
  ["app_deeplink", "text"],
  ["banner", "text"],
  ["banner_asset", "structured"],
  ["banner_mobile", "text"],
  ["brand_id", "objectId"],
  ["cashback_allowed", "boolean"],
  ["categories", "text"],
  ["categories_normalized", "text"],
  ["commission_store", "numeric"],
  ["commission_tracking", "text"],
  ["commissions", "structured"],
  ["competitor_rates", "structured"],
  ["confirm_days", "numeric"],
  ["confirm_mode", "text"],
  ["confirm_subtitle", "text"],
  ["consecutive_mint_failures", "numeric"],
  ["countries", "text"],
  ["countries_iso", "structured"],
  ["createdAt", "timestamptz"],
  ["currency", "text"],
  ["custom_terms", "text"],
  ["datetime_created", "timestamptz"],
  ["datetime_updated", "timestamptz"],
  ["deeplink_store_id", "text"],
  ["default_country", "text"],
  ["description", "text"],
  ["directory_page", "text"],
  ["disabled", "boolean"],
  ["extra_point", "numeric"],
  ["extra_store", "boolean"],
  ["extra_store_sort", "numeric"],
  ["flow_type", "text"],
  ["is_global", "boolean"],
  ["is_platform", "boolean"],
  ["is_require_approval", "numeric"],
  ["logo", "text"],
  ["logo_asset", "structured"],
  ["logo_circle", "text"],
  ["logo_desktop", "text"],
  ["logo_mobile", "text"],
  ["lookup_value", "text"],
  ["manual_policy_reserved_by_offer_id", "numeric"],
  ["marketplace_store_offer", "boolean"],
  ["max_cap", "numeric"],
  ["merchant_domains", "structured"],
  ["merchant_id", "numeric"],
  ["mint_circuit_last_failure_at", "timestamptz"],
  ["mint_circuit_updated_at", "timestamptz"],
  ["note_to_user", "text"],
  ["offer_display_tags", "structured"],
  ["offer_id", "numeric"],
  ["offer_name", "text"],
  ["offer_name_display", "text"],
  ["ops_alerted_at", "timestamptz"],
  ["partner_availability", "text"],
  ["partner_description", "text"],
  ["partner_display_name", "text"],
  ["partner_last_sync_error", "text"],
  ["partner_last_sync_state", "text"],
  ["partner_last_synced_at", "timestamptz"],
  ["payment_terms", "numeric"],
  ["policy_category_id", "text"],
  ["preview_url", "text"],
  ["product_type", "structured"],
  ["provider_external_id", "text"],
  ["provider_merchant_id", "numeric"],
  ["provider_offer_id", "numeric"],
  ["rejection_reason", "text"],
  ["reviewed_at", "timestamptz"],
  ["reviewed_by", "text"],
  ["shop_now_url", "text"],
  ["source", "text"],
  ["special_commissions", "structured"],
  ["status", "text"],
  ["sync_mode", "text"],
  ["tracking_days", "numeric"],
  ["tracking_hop_class", "text"],
  ["tracking_hop_error", "text"],
  ["tracking_hop_host", "text"],
  ["tracking_hop_probed_at", "timestamptz"],
  ["tracking_hop_remap_next_offer_id", "numeric"],
  ["tracking_hop_remap_previous_offer_id", "numeric"],
  ["tracking_hop_status", "numeric"],
  ["tracking_link", "text"],
  ["tracking_liveness_applied_at", "timestamptz"],
  ["tracking_liveness_applied_by_id", "text"],
  ["tracking_liveness_applied_by_label", "text"],
  ["tracking_liveness_applied_by_type", "text"],
  ["tracking_liveness_skip_auto_hide", "boolean"],
  ["tracking_liveness_unhide_override_reason", "text"],
  ["tracking_mode", "text"],
  ["tracking_period_mode", "text"],
  ["tracking_relink_from_offer_id", "numeric"],
  ["tracking_relink_to_offer_id", "numeric"],
  ["tracking_relinked_at", "timestamptz"],
  ["tracking_subtitle", "text"],
  ["tracking_type", "text"],
  ["type", "text"],
  ["updatedAt", "timestamptz"],
  ["upsize_all_product_types", "boolean"],
  ["upsize_end_date", "text"],
  ["upsize_end_time", "text"],
  ["upsize_max_cap", "numeric"],
  ["upsize_product_types", "structured"],
  ["upsize_special_commission", "numeric"],
  ["upsize_start_date", "text"],
  ["upsize_start_time", "text"],
  ["validation_terms", "numeric"],
];

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const quoted = (name: string): string => {
  if (!IDENTIFIER.test(name)) throw new Error(`offers-by-ids: ${name} is not a plain identifier`);
  return `"${name}"`;
};

type Column = { readonly column: string; readonly type: string; readonly select: string; readonly reads: readonly string[] };

/** The cells one slot needs: a timestamptz as epoch milliseconds text and a numeric as its text, so no driver parser moves either. */
function columnsOf(name: string, kind: OfferSlotKind): Column[] {
  switch (kind) {
    case "id":
      return [{ column: "id", type: "text", select: "id", reads: ["id"] }];
    case "integer":
      return [{ column: name, type: "integer", select: quoted(name), reads: [name] }];
    case "text":
    case "objectId":
      return [{ column: name, type: "text", select: quoted(name), reads: [name] }];
    case "boolean":
      return [{ column: name, type: "boolean", select: quoted(name), reads: [name] }];
    case "timestamptz":
      return [{ column: `${name}__ms`, type: "text", select: `(extract(epoch FROM ${quoted(name)}) * 1000)::int8::text AS ${quoted(`${name}__ms`)}`, reads: [name] }];
    case "numeric":
      return [
        { column: name, type: "text", select: `${quoted(name)}::text AS ${quoted(name)}`, reads: [name] },
        { column: `${name}__t`, type: "smallint", select: quoted(`${name}__t`), reads: [`${name}__t`] },
        { column: `${name}_neg_zero`, type: "boolean", select: quoted(`${name}_neg_zero`), reads: [`${name}_neg_zero`] },
      ];
    case "structured":
      return [
        { column: `${name}_ejson`, type: "text", select: `${quoted(`${name}_ejson`)}::text AS ${quoted(`${name}_ejson`)}`, reads: [`${name}_ejson`] },
        { column: `${name}_state`, type: "text", select: quoted(`${name}_state`), reads: [`${name}_state`] },
      ];
  }
}

const COLUMNS: readonly Column[] = [
  ...OFFER_SLOTS.flatMap(([name, kind]) => columnsOf(name, kind)),
  { column: "_null_present", type: "text[]", select: "_null_present", reads: ["_null_present"] },
  { column: "_extra_ejson", type: "text", select: "_extra_ejson::text AS _extra_ejson", reads: ["_extra_ejson"] },
  { column: "_extra_bson", type: "bytea", select: "_extra_bson", reads: ["_extra_bson"] },
];

/** The statement's output columns, in order, with their exact types (a definer's RETURNS TABLE). */
export const OFFER_ROW_COLUMNS: readonly (readonly [column: string, type: string])[] = COLUMNS.map(({ column, type }) => [column, type]);

/** The catalog.offers columns the statement reads (a definer's owner SELECT), in table-agnostic slot order. */
export const OFFERS_BY_IDS_READS: readonly string[] = COLUMNS.flatMap(({ reads }) => reads);

/**
 * offerModel.find({ _id: { $in: ids } }): $1 is the ids, lower-cased (an
 * ObjectId cast takes either case). The order only makes the rows
 * deterministic; getLandingRails orders items by its own ids.
 */
export const OFFERS_BY_IDS_SQL = `SELECT ${COLUMNS.map(({ select }) => select).join(", ")}
    FROM catalog.offers
   WHERE id = ANY($1::text[])
   ORDER BY id COLLATE "C" ASC`;
