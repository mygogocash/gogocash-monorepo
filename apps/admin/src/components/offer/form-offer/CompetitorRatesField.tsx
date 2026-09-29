import Input from "../../form/input/InputField";
import DatePicker from "../../form/date-picker";
import type { OfferCompetitorCaveat } from "@/types/api";
import {
  SHOPBACK_CAVEAT_LABELS,
  shopbackRateFromList,
} from "@/lib/competitorRates";
import { FieldLabel, CASHBACK_READONLY_VALUE } from "./formOfferUi";
import type { OfferFormModel } from "./useOfferForm";

/** Shopback competitor rate inputs (net %, as-of date, caveat). */
export function CompetitorRatesField({ model }: { model: OfferFormModel }) {
  const {
    form,
    editingCashback,
    shopbackPercentDraft,
    setShopbackPercentDraft,
    shopbackAsOfDraft,
    setShopbackAsOfDraft,
    shopbackCaveatDraft,
    setShopbackCaveatDraft,
  } = model;
  return (
    <div>
      <FieldLabel
        label="Competitor rates"
        description="Customer-facing net % on Shopback for GoGoCompare. Shop Now still mints GoGoCash only. Date is YYYY-MM-DD."
      />
      {(() => {
        const shopback = shopbackRateFromList(form.competitor_rates);
        return (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="min-w-0">
              <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                Shopback net %
              </p>
              {editingCashback ? (
                <Input
                  type="text"
                  inputMode="decimal"
                  name="competitor_shopback_percent"
                  ariaLabel="Shopback net percent"
                  value={shopbackPercentDraft}
                  onChange={(e) => setShopbackPercentDraft(e.target.value)}
                  placeholder="e.g. 8"
                />
              ) : (
                <p className={CASHBACK_READONLY_VALUE}>
                  {shopback != null ? `${shopback.net_rate_percent}%` : "—"}
                </p>
              )}
            </div>
            <div className="min-w-0">
              <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                As of
              </p>
              {editingCashback ? (
                <DatePicker
                  id="competitor-shopback-as-of"
                  name="competitor_shopback_as_of"
                  ariaLabel="Shopback rate as-of date"
                  value={shopbackAsOfDraft}
                  clearable
                  onValueChange={setShopbackAsOfDraft}
                />
              ) : (
                <p className={CASHBACK_READONLY_VALUE}>
                  {shopback?.as_of || "—"}
                </p>
              )}
            </div>
            <div className="min-w-0">
              <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                Caveat
              </p>
              {editingCashback ? (
                <select
                  name="competitor_shopback_caveat"
                  aria-label="Shopback rate caveat"
                  className="shadow-theme-xs w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                  value={shopbackCaveatDraft}
                  onChange={(e) =>
                    setShopbackCaveatDraft(
                      e.target.value as OfferCompetitorCaveat,
                    )
                  }
                >
                  {(
                    Object.keys(
                      SHOPBACK_CAVEAT_LABELS,
                    ) as OfferCompetitorCaveat[]
                  ).map((key) => (
                    <option key={key} value={key}>
                      {SHOPBACK_CAVEAT_LABELS[key]}
                    </option>
                  ))}
                </select>
              ) : (
                <p className={CASHBACK_READONLY_VALUE}>
                  {shopback ? SHOPBACK_CAVEAT_LABELS[shopback.caveat] : "—"}
                </p>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
}
