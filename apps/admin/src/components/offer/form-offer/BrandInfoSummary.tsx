import { STATUS_BADGE_BASE } from "@/lib/statusBadge";
import type { OfferFormModel } from "./useOfferForm";

/** Read-only Brand Info summary shown outside edit mode. */
export function BrandInfoSummary({ model }: { model: OfferFormModel }) {
  const { form, inBrand, offer, offerTagPreviewChips } = model;
  return (
    <dl
      aria-label="Brand Info summary"
      className="mt-2 grid gap-x-6 gap-y-4 sm:grid-cols-2"
    >
      {!inBrand && (
        <>
          <div>
            <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
              Name of offer
            </dt>
            <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
              {form.offer_name_display?.trim() || "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
              Brand category
            </dt>
            <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
              {(() => {
                // #734: when a GoGoCash brand category overrides the partner
                // feed, show the two as a linked pair (GoGoCash value +
                // partner reference) rather than two unrelated labels. The
                // GoGoCash value is the one that drives browse + policy.
                const gogocash =
                  form.offer_display_tags.brand_category_label?.trim();
                const partner = offer?.categories?.trim();
                if (!gogocash) {
                  return partner
                    ? `Use partner feed (${partner})`
                    : "Use partner feed";
                }
                const overrides =
                  partner && partner.toLowerCase() !== gogocash.toLowerCase();
                return (
                  <>
                    {gogocash}
                    {overrides ? (
                      <span className="mt-0.5 block text-xs font-normal text-gray-500 dark:text-gray-400">
                        GoGoCash override — partner feed: {partner}
                      </span>
                    ) : null}
                  </>
                );
              })()}
            </dd>
          </div>
        </>
      )}
      <div>
        <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
          Lookup slug
        </dt>
        <dd className="mt-0.5 text-sm break-all text-gray-900 dark:text-gray-100">
          {form.lookup_value?.trim() || "—"}
        </dd>
      </div>
      <div>
        <dt className="text-head-sm-desc font-medium tracking-wide text-gray-600 uppercase dark:text-gray-400">
          Partner allows cashback
        </dt>
        <dd className="text-head-sm mt-0.5 text-gray-900 dark:text-white">
          {form.cashback_allowed === true
            ? "Yes"
            : form.cashback_allowed === false
              ? "No"
              : "Not answered"}
        </dd>
      </div>
      <div>
        <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
          Visibility
        </dt>
        <dd className="mt-1 flex flex-wrap gap-1.5">
          <span
            className={`${STATUS_BADGE_BASE} ${
              form.disabled
                ? "bg-gray-100 text-gray-600 dark:bg-white/[0.02] dark:text-gray-300"
                : "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
            }`}
          >
            {form.disabled ? "Disabled" : "Active"}
          </span>
          {form.extra_store && !inBrand ? (
            <span
              className={`${STATUS_BADGE_BASE} bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200`}
            >
              Top brand
            </span>
          ) : null}
          {form.is_platform && !inBrand ? (
            <span
              className={`${STATUS_BADGE_BASE} bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200`}
            >
              Platform
            </span>
          ) : null}
        </dd>
      </div>
      {!inBrand && (
        <div className="sm:col-span-2">
          <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
            Active tags
          </dt>
          <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
            {offerTagPreviewChips.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {offerTagPreviewChips.map((c, i) => (
                  <span
                    key={`brand-summary-tag-${i}`}
                    className="text-brand-900 dark:bg-brand-950/60 dark:text-brand-100 rounded-full bg-white/90 px-2.5 py-1 text-xs font-medium shadow-sm"
                  >
                    {c}
                  </span>
                ))}
              </div>
            ) : (
              "None enabled"
            )}
          </dd>
        </div>
      )}
    </dl>
  );
}
