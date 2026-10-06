import NoData from "@/components/common/NoData";
import Input from "../../form/input/InputField";
import Switch from "../../form/switch/Switch";
import { defaultLookupFromBrandAndCountry } from "@/lib/createBrandLookupSlug";
import { CashbackAllowedChoice } from "../CashbackAllowedChoice";
import { FieldLabel } from "./formOfferUi";
import type { OfferFormModel } from "./useOfferForm";

/** #3112: why the Live switch cannot be turned on yet. */
const SWITCH_ON_REASON =
  "Answer “Partner allows cashback” before switching this on.";

/** Brand Info edit controls: name, brand category, lookup slug and the Active / Top Brands / Platform brand switches. */
export function BrandInfoEditFields({ model }: { model: OfferFormModel }) {
  const {
    form,
    setForm,
    isLoading,
    inBrand,
    offer,
    offerCountry,
    syncLookupFromBrandCountry,
    setSyncLookupFromBrandCountry,
    policyCategoriesPending,
    brandEditKey,
    categoriesForTagSelect,
    legacyBrandCategoryLabel,
  } = model;
  const cashbackAllowed = form.cashback_allowed ?? null;
  // #3112: an Off programme cannot be switched on until "Partner allows
  // cashback" is answered (the API refuses with 409). Judged against the
  // saved state, so switching a live programme off and back on is never
  // blocked, as on the server.
  const switchOnLocked =
    offer?.disabled === true && form.disabled && cashbackAllowed === null;
  return (
    <>
      {!inBrand && (
        <div
          key={`brand-edit-fields-${brandEditKey}`}
          className="mt-2 space-y-[18px]"
        >
          <div>
            <FieldLabel
              label="Name of offer"
              description="Display name shown to users in the app."
            />
            <Input
              type="text"
              name="offer_name_display"
              value={form.offer_name_display}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  offer_name_display: e.target.value,
                }))
              }
            />
          </div>
          {/* Brand category dropdown — picks the system-category tag; the
        on/off toggle lives with the other tags under Offer tags. */}
          <div>
            <div className="mb-1.5">
              <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
                Brand category
              </p>
              <p className="text-theme-xs text-gray-500 dark:text-gray-400">
                Partner feed:{" "}
                <span className="font-medium text-gray-700 dark:text-gray-300">
                  {offer?.categories?.trim() ? offer.categories : "—"}
                </span>
                . Pick a system category, or keep “Use partner feed”. Enable the
                tag under Offer tags.
              </p>
            </div>
            <label htmlFor="offer_tag_brand_category" className="sr-only">
              Brand category tag
            </label>
            <select
              id="offer_tag_brand_category"
              name="offer_tag_brand_category"
              className="shadow-theme-xs w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
              value={form.offer_display_tags.brand_category_label}
              onChange={(e) => {
                const label = e.target.value;
                setForm({
                  ...form,
                  offer_display_tags: {
                    ...form.offer_display_tags,
                    brand_category_label: label,
                    // #728/#724: picking a GoGoCash brand category auto-
                    // enables it as the browse + policy key (reverting to
                    // "Use partner feed" disables it). Prevents the
                    // "category set but Active Tags: None" gotcha where a
                    // brand never appears on its category page.
                    brand_category_enabled: label.trim() !== "",
                  },
                });
              }}
              disabled={isLoading || policyCategoriesPending}
            >
              <option value="">
                Use partner feed
                {offer?.categories?.trim()
                  ? ` (${offer.categories.trim()})`
                  : ""}
              </option>
              {legacyBrandCategoryLabel ? (
                <option value={legacyBrandCategoryLabel}>
                  {legacyBrandCategoryLabel} (not in category list — choose a
                  listed value to replace)
                </option>
              ) : null}
              {categoriesForTagSelect.map((cat) => (
                <option key={cat._id} value={cat.name}>
                  {cat.name}
                </option>
              ))}
            </select>
            {policyCategoriesPending ? (
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                Loading categories…
              </p>
            ) : categoriesForTagSelect.length === 0 ? (
              <NoData className="mt-1">
                No categories yet. Manage them under Policy Management (Brands →
                Policy tab), or use the partner feed.
              </NoData>
            ) : null}
          </div>
        </div>
      )}
      <div className="mt-[18px]">
        <div className="mb-1.5">
          <label
            htmlFor="offer-lookup"
            className="text-sm font-medium text-gray-800 dark:text-gray-200"
          >
            Lookup slug (optional)
          </label>
          <p
            id="offer-lookup-hint"
            className="mt-0.5 text-xs text-gray-500 dark:text-gray-400"
          >
            With the default option on, the slug stays{" "}
            <code className="rounded bg-gray-100 px-1 py-0.5 text-[0.7rem] dark:bg-white/[0.02]">
              brandname_countrycode
            </code>{" "}
            (lowercase, non-alphanumeric → underscore) and updates when the
            offer name or country changes.
          </p>
        </div>
        <input
          id="offer-lookup"
          type="text"
          value={form.lookup_value}
          onChange={(e) => setForm({ ...form, lookup_value: e.target.value })}
          readOnly={syncLookupFromBrandCountry}
          disabled={isLoading}
          aria-describedby="offer-lookup-hint"
          title={
            syncLookupFromBrandCountry
              ? 'Uncheck "Default: brand + country" to edit manually'
              : undefined
          }
          className="shadow-theme-xs focus:border-brand-300 focus:ring-brand-500/10 h-11 w-full rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm text-gray-800 read-only:bg-gray-50 read-only:text-gray-700 focus:ring-3 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90 dark:read-only:bg-gray-800 dark:read-only:text-gray-200"
          placeholder="my_brand_th — used in app open URLs"
        />
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <label
            htmlFor="offer-sync-lookup"
            className="flex cursor-pointer items-center gap-2 text-xs text-gray-600 dark:text-gray-400"
          >
            <input
              id="offer-sync-lookup"
              type="checkbox"
              checked={syncLookupFromBrandCountry}
              onChange={(e) => setSyncLookupFromBrandCountry(e.target.checked)}
              className="text-brand-600 focus:ring-brand-500 h-4 w-4 rounded border-gray-300 dark:border-gray-600 dark:bg-gray-900"
            />
            <span>Default: brand + country (e.g. apple_th)</span>
          </label>
          <button
            type="button"
            onClick={() =>
              setForm((prev) => ({
                ...prev,
                lookup_value: defaultLookupFromBrandAndCountry(
                  prev.offer_name_display,
                  offerCountry,
                ),
              }))
            }
            disabled={isLoading || syncLookupFromBrandCountry}
            className="text-brand-600 hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
          >
            Apply once
          </button>
        </div>
      </div>
      <div className="mt-[18px]">
        <CashbackAllowedChoice
          name={`offer-cashback-allowed-${form.id}`}
          value={cashbackAllowed}
          onChange={(next) =>
            setForm((prev) => ({ ...prev, cashback_allowed: next }))
          }
          disabled={isLoading}
        />
      </div>
      <div className="mt-[18px] flex flex-col gap-5 sm:flex-row sm:flex-wrap sm:items-start sm:gap-6">
        <div className="flex min-w-0 items-start gap-3 sm:max-w-md">
          <Switch
            key={`brand-active-${brandEditKey}`}
            label=""
            ariaLabel={inBrand ? "Live" : "Active offer"}
            checked={!form.disabled}
            disabled={switchOnLocked}
            onChange={(checked) =>
              setForm((prev) => ({ ...prev, disabled: !checked }))
            }
          />
          <div className="min-w-0">
            <p className="text-sm font-medium text-gray-700 dark:text-gray-400">
              {inBrand ? "Live" : "Active offer"}
            </p>
            <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              {inBrand
                ? "On = shown to users. Off = inactive: never chosen as the main link."
                : "Show this offer to users."}
            </p>
            {switchOnLocked ? (
              <p className="text-head-sm-desc mt-1 text-amber-700 dark:text-amber-600">
                {SWITCH_ON_REASON}
              </p>
            ) : null}
          </div>
        </div>
        {!inBrand && (
          <>
            <div className="flex min-w-0 items-start gap-3 sm:max-w-md">
              <Switch
                key={`brand-top-${brandEditKey}`}
                label=""
                checked={form.extra_store}
                onChange={(checked) =>
                  setForm((prev) => ({
                    ...prev,
                    extra_store: checked,
                  }))
                }
              />
              <div className="min-w-0">
                <p className="text-sm font-medium text-gray-700 dark:text-gray-400">
                  Top Brands
                </p>
                <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                  Highlight this offer in top-brand placements in the app.
                </p>
              </div>
            </div>
            <div className="flex min-w-0 items-start gap-3 sm:max-w-md">
              <Switch
                key={`brand-platform-${brandEditKey}`}
                label=""
                checked={form.is_platform ?? false}
                onChange={(checked) =>
                  setForm((prev) => ({
                    ...prev,
                    is_platform: checked,
                  }))
                }
              />
              <div className="min-w-0">
                <p className="text-sm font-medium text-gray-700 dark:text-gray-400">
                  Platform brand
                </p>
                <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                  Marketplace such as Shopee, Lazada, or TikTok Shop. Related
                  suggestions show its own shops and products instead of similar
                  brands.
                </p>
              </div>
            </div>
          </>
        )}
      </div>
    </>
  );
}
