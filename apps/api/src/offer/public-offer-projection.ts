/**
 * Exclusion projection for every public (signed-out) Offer read that returns
 * whole documents: the offer LIST endpoints and `GET /brand/resolve/:slug`.
 *
 * Raw tracking-period config stays admin-only, and so does every raw partner
 * link (#3130): `tracking_link`, `directory_page`, `preview_url` (admin-created
 * rows copy the affiliate link into it), `shop_now_url` and `app_deeplink`
 * (admin-writable to any URL) carry no member tag. Shop Now mints a
 * member-tagged link server-side instead.
 *
 * This is a denylist, so a new raw-URL field leaks by default. The #3130 guard
 * specs in offer.service.spec.ts and brand.service.spec.ts are what catch that.
 */
export const PUBLIC_LIST_EXCLUDED_FIELDS_SELECT =
  '-tracking_link -directory_page -preview_url -app_deeplink -tracking_period_mode -tracking_mode -confirm_mode -tracking_days -confirm_days -flow_type -tracking_subtitle -confirm_subtitle -provider_offer_id -provider_merchant_id -manual_policy_reserved_by_offer_id -merchant_domains -shop_now_url -tracking_hop_class -tracking_hop_probed_at -tracking_hop_status -tracking_hop_host -tracking_hop_error -tracking_hop_remap_previous_offer_id -tracking_hop_remap_next_offer_id -tracking_relinked_at -tracking_relink_from_offer_id -tracking_relink_to_offer_id -tracking_liveness_applied_by_type -tracking_liveness_applied_by_id -tracking_liveness_applied_by_label -tracking_liveness_applied_at -tracking_liveness_unhide_override_reason -tracking_liveness_skip_auto_hide -competitor_rates';
