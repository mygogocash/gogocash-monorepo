import Input from "../../form/input/InputField";
import { offerNeedsReviewedMerchantDomains } from "@/lib/offerDisplay";
import { FieldLabel } from "./formOfferUi";
import type { OfferFormModel } from "./useOfferForm";

/** Edit controls for the affiliate network, brand, tracking URL and merchant domains. */
export function TrackingEditFields({ model }: { model: OfferFormModel }) {
  const {
    form,
    setForm,
    isLoading,
    offer,
    partnerPreviewDeeplink,
    affiliateSelectOptions,
    advertiserSelectOptions,
    setAffiliateUrlOverride,
    affiliateUrlDraft,
    trackingUrlInfo,
    merchantDomainsOverride,
    setMerchantDomainsOverride,
    merchantDomainsDraft,
    setShopNowUrlOverride,
    shopNowUrlDraft,
  } = model;
  return (
    <>
      <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-2 lg:gap-6">
        <div className="min-w-0">
          <FieldLabel
            label="Affiliate partner"
            description="Network that supplies rates and tracking."
          />
          <select
            id="offer-affiliate-network"
            name="offer-affiliate-network"
            className="shadow-theme-xs w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
            value={form.affiliate_network_id}
            onChange={(e) =>
              setForm({ ...form, affiliate_network_id: e.target.value })
            }
            disabled={isLoading}
          >
            {affiliateSelectOptions.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-0">
          <FieldLabel
            label="Affiliate brand name"
            description="Store on the network; sets store= in the tracking link."
          />
          {/* input+datalist rather than <select>: `store=` is written
              through verbatim by buildSuggestedAppDeeplink and is not
              validated by the API, so a brand-new network advertiser must
              be enterable without a code change. The datalist still offers
              the curated + in-use ids. */}
          <input
            id="offer-deeplink-advertiser"
            name="offer-deeplink-advertiser"
            list="offer-deeplink-advertiser-options"
            className="shadow-theme-xs w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
            value={form.deeplink_store_id}
            placeholder="global"
            onChange={(e) =>
              setForm({ ...form, deeplink_store_id: e.target.value })
            }
            disabled={isLoading}
            autoComplete="off"
          />
          <datalist id="offer-deeplink-advertiser-options">
            {advertiserSelectOptions.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </datalist>
        </div>
      </div>
      <div className="mt-4 space-y-4">
        <div>
          <FieldLabel
            label="Affiliate tracking URL"
            description="Paste the tracking deeplink from any partner — Involve (invl.me), AccessTrade (atth.me), Optimise, or any https link. The network is detected below; the GoGoCash app link regenerates from partner data on save (#518/#1203/#1331). Note: on a managed integration this is not the click-out destination — the network mints a fresh per-user link from the campaign's offer/merchant identity on every click, and this value is kept for reference. It is the live destination only on a manual pasted-link integration, which cannot mint cashback at all."
          />
          <Input
            type="url"
            name="offer_affiliate_tracking_url"
            placeholder="https://…"
            value={affiliateUrlDraft}
            onChange={(e) =>
              setAffiliateUrlOverride(
                offer ? { offerId: offer._id, value: e.target.value } : null,
              )
            }
            disabled={isLoading}
            autoComplete="off"
          />
          {/* #1331 — inline partner detection so an admin can paste a
              deeplink from any network and see it is valid + which
              partner it maps to, and align the partner select in one
              click when they differ. */}
          <div aria-live="polite" className="mt-1.5 min-h-[1rem]">
            {trackingUrlInfo.status === "invalid" && (
              <p className="text-xs text-red-600 dark:text-red-400">
                Enter a full link that starts with https:// (e.g.
                https://invl.me/…).
              </p>
            )}
            {trackingUrlInfo.status === "recognized" &&
              trackingUrlInfo.networkId === form.affiliate_network_id && (
                <p className="text-xs text-green-600 dark:text-green-400">
                  ✓ Recognized as {trackingUrlInfo.networkName}.
                </p>
              )}
            {trackingUrlInfo.status === "recognized" &&
              trackingUrlInfo.networkId !== form.affiliate_network_id && (
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-amber-600 dark:text-amber-400">
                  <span>
                    This looks like a {trackingUrlInfo.networkName} link, but
                    the partner is set to{" "}
                    {affiliateSelectOptions.find(
                      (o) => o.id === form.affiliate_network_id,
                    )?.label ?? "—"}
                    .
                  </span>
                  <button
                    type="button"
                    className="font-medium underline underline-offset-2 hover:no-underline"
                    onClick={() =>
                      setForm({
                        ...form,
                        affiliate_network_id: trackingUrlInfo.networkId,
                      })
                    }
                  >
                    Set partner to {trackingUrlInfo.networkName}
                  </button>
                </p>
              )}
            {trackingUrlInfo.status === "unrecognized" && (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Unrecognized host ({trackingUrlInfo.host}) — fine for a new
                partner; just confirm the partner select above is correct.
              </p>
            )}
          </div>
        </div>
        <div>
          <FieldLabel
            label="Merchant website domains"
            description="Reviewed advertiser hostnames only (no URLs), separated by commas. These authorize product redirects; they are never inferred from tracking or preview links. Required for Accesstrade product-level tracking."
          />
          <Input
            type="text"
            name="offer_merchant_domains"
            placeholder="shopee.co.th, seller.shopee.co.th"
            value={merchantDomainsDraft}
            onChange={(e) =>
              setMerchantDomainsOverride(
                offer ? { offerId: offer._id, value: e.target.value } : null,
              )
            }
            disabled={isLoading}
            autoComplete="off"
          />
          {/* #1835 — the consequence, stated where the fix happens.
              Measured 2026-08-15, no offer in production has reviewed
              domains, so an operator arriving from the dashboard alert
              lands here and needs to know what the empty field costs.

              Two states, because a hint that keeps describing the SAVED
              state while someone is mid-edit is just wrong: once the
              draft diverges from what the server holds, say so instead
              of asserting either condition. The predicate is the shared
              one from offerDisplay so this and the row pill can never
              disagree, and it is read from the loaded offer — never
              re-derived from the draft string, which would need a copy
              of the backend's hostname validator to be meaningful. */}
          <div aria-live="polite" className="mt-1.5 min-h-[1rem]">
            {merchantDomainsOverride !== null &&
            merchantDomainsOverride.offerId === offer?._id ? (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Unsaved — the reviewed authority updates after you save.
              </p>
            ) : (
              offerNeedsReviewedMerchantDomains(offer) && (
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  {offer?.source === "accesstrade"
                    ? "No reviewed domains. This source has no preview_url fallback, so every product-level redirect for this offer is rejected."
                    : "No reviewed domains. Product redirects fall back to preview_url as the only allowed host, so links to any other host are rejected."}
                </p>
              )
            )}
          </div>
        </div>
        <div>
          {/* #3054: unlike the tracking URL above, this IS where members
              land: a Shop now with no product picked mints the member's link
              to this page instead of the partner's default link. */}
          <FieldLabel
            label="Shop now page"
            description="The product page Shop now opens when a member has not picked a product. It replaces the partner's default link, so use it when that link lands in the wrong place. It must be a product page on the merchant website domains above; store, campaign and share links are refused. Leave empty to use the partner's default link."
          />
          <Input
            type="url"
            name="offer_shop_now_url"
            placeholder="https://…"
            value={shopNowUrlDraft}
            onChange={(e) =>
              setShopNowUrlOverride(
                offer ? { offerId: offer._id, value: e.target.value } : null,
              )
            }
            disabled={isLoading}
            autoComplete="off"
          />
        </div>
        <div>
          <FieldLabel
            label="GoGoCash app tracking link"
            description="Auto-generated from partner data (affiliate network, advertiser store, rate) on save — no manual entry."
          />
          <input
            type="url"
            name="offer_deeplink_preview"
            value={partnerPreviewDeeplink}
            readOnly
            aria-label="GoGoCash app tracking link (auto-generated)"
            className="shadow-theme-xs w-full rounded-lg border border-gray-300 bg-gray-50 px-3 py-2.5 text-sm break-all text-gray-700 read-only:cursor-default dark:border-gray-600 dark:bg-white/[0.02] dark:text-gray-200"
            autoComplete="off"
          />
        </div>
      </div>
    </>
  );
}
