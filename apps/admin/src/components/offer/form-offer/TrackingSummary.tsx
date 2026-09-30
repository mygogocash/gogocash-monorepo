import CopyButton from "@/components/ui/CopyButton";
import type { OfferFormModel } from "./useOfferForm";

/** Read-only partner and tracking link summary. */
export function TrackingSummary({ model }: { model: OfferFormModel }) {
  const {
    form,
    affiliateSelectOptions,
    advertiserSelectOptions,
    offerDeeplinkDraft,
    affiliateUrlDraft,
    merchantDomainsDraft,
    shopNowUrlDraft,
  } = model;
  return (
    <div className="mt-5 space-y-4">
      <dl className="grid gap-4 sm:grid-cols-2">
        <div>
          <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
            Affiliate partner
          </dt>
          <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
            {affiliateSelectOptions.find(
              (o) => o.id === form.affiliate_network_id,
            )?.label ?? "—"}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
            Affiliate brand name
          </dt>
          <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
            {advertiserSelectOptions.find(
              (o) => o.id === form.deeplink_store_id,
            )?.label ??
              (form.deeplink_store_id.trim() ? form.deeplink_store_id : "—")}
          </dd>
        </div>
      </dl>
      {/* #746 / #1204 — brand-level only: raw partner URL + generated
          app link. Product-type rows never own their own tracking URL. */}
      <div className="space-y-4">
        <div>
          <p className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
            Affiliate tracking URL
          </p>
          <div className="mt-0.5 flex items-start">
            <p className="text-sm break-all text-gray-900 dark:text-gray-100">
              {affiliateUrlDraft.trim() ? affiliateUrlDraft : "—"}
            </p>
            <CopyButton
              value={affiliateUrlDraft}
              title="Copy affiliate tracking URL"
              iconClassName="h-3.5 w-3.5"
            />
          </div>
        </div>
        <div>
          <p className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
            Merchant website domains
          </p>
          <p className="mt-0.5 text-sm break-all text-gray-900 dark:text-gray-100">
            {merchantDomainsDraft.trim() ? merchantDomainsDraft : "—"}
          </p>
        </div>
        <div>
          <p className="text-head-sm-desc font-medium tracking-wide text-gray-600 uppercase dark:text-gray-400">
            Shop now page
          </p>
          <p className="text-head-sm mt-0.5 break-all text-gray-900 dark:text-white">
            {shopNowUrlDraft.trim() ? shopNowUrlDraft : "—"}
          </p>
        </div>
        <div>
          <p className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
            GoGoCash app tracking link
          </p>
          <div className="mt-0.5 flex items-start">
            <p className="text-sm break-all text-gray-900 dark:text-gray-100">
              {offerDeeplinkDraft.trim() ? offerDeeplinkDraft : "—"}
            </p>
            <CopyButton
              value={offerDeeplinkDraft}
              title="Copy GoGoCash app tracking link"
              iconClassName="h-3.5 w-3.5"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
