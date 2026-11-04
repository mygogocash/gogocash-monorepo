"use client";

import { useState } from "react";

import { formatDate } from "@/lib/dateFormat";
import {
  SHOPBACK_CAVEAT_LABELS,
  shopbackRateFromList,
  upsertShopbackRate,
} from "@/lib/competitorRates";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { offerToEditForm } from "@/lib/offerEditForm";
import type { Offer, OfferCompetitorCaveat } from "@/types/api";

import FormField from "../../ui/FormField";
import KeyValueList from "../../ui/KeyValueList";
import { ErrorLine, SectionHead } from "../parts";
import { cashbackBody, parseDisplayDate, parseRate } from "./fields";
import { patchOffer } from "./patchOffer";
import SectionActions, { type SectionEdit } from "./SectionActions";

const CAVEATS = Object.entries(SHOPBACK_CAVEAT_LABELS) as Array<
  [OfferCompetitorCaveat, string]
>;

/** ShopBack rate for GoGoCompare. Saved with the current cashback fields so a partial patch keeps them. Called from ProgramPage. */
export default function CompetitorSection({
  offer,
  edit,
}: {
  offer: Offer;
  edit: SectionEdit;
}) {
  const form = offerToEditForm(offer);
  const current = shopbackRateFromList(form.competitor_rates);
  const [rate, setRate] = useState(
    current ? String(current.net_rate_percent) : "",
  );
  const [asOf, setAsOf] = useState(
    current?.as_of ? formatDate(current.as_of, "") : "",
  );
  const [caveat, setCaveat] = useState<OfferCompetitorCaveat>(
    current?.caveat ?? "none",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const text = rate.trim();
    let next = upsertShopbackRate(form.competitor_rates, null);
    if (text) {
      const parsed = parseRate(text);
      const day = parseDisplayDate(asOf);
      if (parsed == null) {
        setError("Above 0, up to 100, up to 2 decimals.");
        return;
      }
      if (!day) {
        setError("As of uses dd/mm/yyyy.");
        return;
      }
      next = upsertShopbackRate(form.competitor_rates, {
        platform: "shopback",
        net_rate_percent: parsed,
        as_of: day,
        caveat,
      });
    }
    setSaving(true);
    setError(null);
    try {
      await patchOffer(
        offer._id,
        cashbackBody({
          commissionStore: form.commission_store,
          maxCap: form.max_cap,
          allProductTypes: form.all_product_types,
          productTypes: form.product_types ?? [],
          competitorRates: next,
        }),
      );
      edit.onSaved(
        text ? "Competitor rate saved." : "Competitor rate cleared.",
      );
    } catch (failure) {
      setError(
        getApiErrorMessage(failure, "The competitor rate could not be saved."),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-labelledby="program-competitor-title"
      className="flex flex-col gap-3"
    >
      <SectionHead
        id="program-competitor-title"
        title="Competitor rate"
        description="For GoGoCompare only. Members don't see it."
        actions={
          <SectionActions
            title="Competitor rate"
            editing={edit.open}
            canEdit={edit.canEdit}
            blocked={edit.blocked}
            blockedReason={edit.blockedReason}
            saving={saving}
            onEdit={edit.onEdit}
            onCancel={edit.onClose}
            onSave={() => void save()}
          />
        }
      />
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {edit.open ? (
        <div className="rounded-ggc-xl border-ggc-accent grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4 border px-4 py-4">
          <FormField
            label="ShopBack rate"
            inputMode="decimal"
            value={rate}
            onChange={(event) => setRate(event.target.value)}
            help="What ShopBack members get. Empty clears the saved rate."
          />
          <FormField
            label="As of"
            value={asOf}
            placeholder="dd/mm/yyyy"
            onChange={(event) => setAsOf(event.target.value)}
          />
          <FormField
            label="Caveat"
            as="select"
            value={caveat}
            options={CAVEATS.map(([value, label]) => ({ value, label }))}
            onChange={(event) =>
              setCaveat(event.target.value as OfferCompetitorCaveat)
            }
          />
        </div>
      ) : (
        <KeyValueList
          labelWidth={170}
          parts={[
            {
              items: current
                ? [
                    {
                      label: "ShopBack rate",
                      value: `${current.net_rate_percent}%`,
                    },
                    { label: "As of", value: formatDate(current.as_of) },
                    {
                      label: "Caveat",
                      value: SHOPBACK_CAVEAT_LABELS[current.caveat],
                    },
                  ]
                : [{ label: "ShopBack rate", value: "None", tone: "muted" }],
            },
          ]}
        />
      )}
    </section>
  );
}
