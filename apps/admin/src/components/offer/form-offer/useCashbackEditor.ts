import { useState } from "react";
import client from "@/lib/axios/client";
import { devError } from "@/lib/devConsole";
import toast from "react-hot-toast";
import { OfferRequestForm, type OfferCompetitorCaveat } from "@/types/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { formatPercentAmount } from "@/lib/commissionFee";
import { appendCashbackPatchFields } from "@/lib/offerCashbackSave";
import {
  isMaxCapOn,
  MAX_CAP_REQUIRED_MESSAGE,
  maxCapCurrency,
} from "@/lib/offerMaxCap";
import {
  shopbackRateFromList,
  upsertShopbackRate,
} from "@/lib/competitorRates";
import { isDirty } from "@/lib/isDirty";
import type { OfferFormCore } from "./useOfferFormCore";
import type { OfferCommission } from "./useOfferCommission";

type Deps = Pick<
  OfferFormCore,
  | "fetchOffers"
  | "setOpenModal"
  | "form"
  | "setForm"
  | "offer"
  | "rowCommissionStore"
  | "commissionStore"
  | "setFormBaseline"
> &
  Pick<
    OfferCommission,
    | "commissionRaw"
    | "setCommissionRaw"
    | "setCommissionManualText"
    | "syncAutoCommissionFromPartner"
  >;

/** Cashback edit state, dirty tracking, validation and save. */
export function useCashbackEditor({
  fetchOffers,
  setOpenModal,
  form,
  setForm,
  offer,
  rowCommissionStore,
  commissionStore,
  setFormBaseline,
  commissionRaw,
  setCommissionRaw,
  setCommissionManualText,
  syncAutoCommissionFromPartner,
}: Deps) {
  // Cashback Management edit toggle — locks/unlocks the fields. Save persists
  // commission/max-cap/product-type lines via a partial PATCH (mirrors Brand Info).
  const [editingCashback, setEditingCashback] = useState(false);
  const [savingCashback, setSavingCashback] = useState(false);
  const [cashbackSaveError, setCashbackSaveError] = useState<string | null>(
    null,
  );
  // Bump to remount the locked fieldset so uncontrolled controls (the Switch's
  // defaultChecked, defaultValue inputs) re-read the form after a Cancel revert.
  const [cashbackEditKey, setCashbackEditKey] = useState(0);
  // #2837: Max cap is a switch. null = follow the saved cap (On when > 0);
  // true/false = what the admin set while editing.
  const [maxCapSwitch, setMaxCapSwitch] = useState<boolean | null>(null);
  // The amount as typed, so "7." keeps its dot until the next digit.
  const [maxCapText, setMaxCapText] = useState("");
  const maxCapOn = maxCapSwitch ?? isMaxCapOn(form.max_cap);
  const capCurrency = maxCapCurrency(offer?.currency);
  const [shopbackPercentDraft, setShopbackPercentDraft] = useState("");
  const [shopbackAsOfDraft, setShopbackAsOfDraft] = useState("");
  const [shopbackCaveatDraft, setShopbackCaveatDraft] =
    useState<OfferCompetitorCaveat>("in_app_only");
  const [cashbackSnapshot, setCashbackSnapshot] = useState<
    | (Pick<
        OfferRequestForm,
        | "commission_store"
        | "all_product_types"
        | "max_cap"
        | "product_types"
        | "commission_entry_mode"
        | "competitor_rates"
      > & { commissionRaw: string })
    | null
  >(null);

  const beginEditCashback = () => {
    const existingShopback = shopbackRateFromList(form.competitor_rates);
    setShopbackPercentDraft(
      existingShopback != null ? String(existingShopback.net_rate_percent) : "",
    );
    setShopbackAsOfDraft(existingShopback?.as_of ?? "");
    setShopbackCaveatDraft(existingShopback?.caveat ?? "in_app_only");
    setCashbackSnapshot({
      commission_store: form.commission_store,
      all_product_types: form.all_product_types,
      max_cap: form.max_cap,
      product_types: form.product_types,
      commission_entry_mode: form.commission_entry_mode,
      competitor_rates: form.competitor_rates,
      commissionRaw,
    });
    setCashbackSaveError(null);
    // Pin the switch for the edit, so clearing the amount does not flip it Off.
    setMaxCapSwitch(isMaxCapOn(form.max_cap));
    setMaxCapText(isMaxCapOn(form.max_cap) ? String(form.max_cap) : "");
    setEditingCashback(true);
    if (
      form.commission_entry_mode === "auto" &&
      (form.commission_store == null || form.commission_store === 0) &&
      !commissionRaw.trim()
    ) {
      void syncAutoCommissionFromPartner();
    }
  };

  const cancelEditCashback = () => {
    if (cashbackSnapshot) {
      setForm((prev) => ({
        ...prev,
        commission_store: cashbackSnapshot.commission_store,
        all_product_types: cashbackSnapshot.all_product_types,
        max_cap: cashbackSnapshot.max_cap,
        product_types: cashbackSnapshot.product_types,
        commission_entry_mode: cashbackSnapshot.commission_entry_mode,
        competitor_rates: cashbackSnapshot.competitor_rates,
      }));
      setCommissionRaw(cashbackSnapshot.commissionRaw);
      setCommissionManualText(
        cashbackSnapshot.commission_store != null
          ? formatPercentAmount(cashbackSnapshot.commission_store)
          : "",
      );
    }
    setCashbackSaveError(null);
    setMaxCapSwitch(null);
    setCashbackEditKey((k) => k + 1);
    setEditingCashback(false);
  };

  const saveCashbackEdit = async () => {
    if (!form.id) return;
    const percentRaw = shopbackPercentDraft.trim();
    const parsedPercent = Number(percentRaw);
    const hasShopbackRate = percentRaw !== "" && Number.isFinite(parsedPercent);
    if (hasShopbackRate) {
      if (parsedPercent < 0 || parsedPercent > 100) {
        setCashbackSaveError("competitor_rates net_rate_percent must be 0–100");
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(shopbackAsOfDraft)) {
        setCashbackSaveError("competitor_rates as_of must be YYYY-MM-DD");
        return;
      }
    }
    if (maxCapOn && !isMaxCapOn(form.max_cap)) {
      setCashbackSaveError(MAX_CAP_REQUIRED_MESSAGE);
      return;
    }
    const savedMaxCap = maxCapOn ? form.max_cap : null;
    const competitorRates = upsertShopbackRate(
      form.competitor_rates,
      hasShopbackRate
        ? {
            platform: "shopback",
            net_rate_percent: Number(parsedPercent.toFixed(2)),
            as_of: shopbackAsOfDraft,
            caveat: shopbackCaveatDraft,
          }
        : null,
    );
    setSavingCashback(true);
    setCashbackSaveError(null);
    try {
      const fd = new FormData();
      appendCashbackPatchFields(fd, {
        commission_store: commissionStore,
        max_cap: savedMaxCap,
        all_product_types: form.all_product_types,
        product_types: form.product_types,
        competitor_rates: competitorRates,
      });
      await client.patch(`/admin/update-offer/${form.id}`, fd, {
        headers: {
          "Content-Type": "multipart/form-data",
        },
      });
      setForm((prev) => ({
        ...prev,
        commission_store: commissionStore,
        max_cap: savedMaxCap,
        competitor_rates: competitorRates,
      }));
      setFormBaseline((prev) => ({
        ...prev,
        snapshot: {
          ...prev.snapshot,
          commission_store: commissionStore,
          all_product_types: form.all_product_types,
          max_cap: savedMaxCap,
          product_types: form.product_types,
          commission_entry_mode: form.commission_entry_mode,
          competitor_rates: competitorRates,
        },
      }));
      setOpenModal((prev) =>
        prev && typeof prev === "object"
          ? {
              ...prev,
              commission_store: commissionStore,
              max_cap: savedMaxCap,
              all_product_types: form.all_product_types,
              product_types: form.product_types,
              competitor_rates: competitorRates,
            }
          : prev,
      );
      setMaxCapSwitch(null);
      setEditingCashback(false);
      fetchOffers();
      toast.success("Cashback updated successfully");
    } catch (err) {
      devError("Failed to update cashback:", err);
      setCashbackSaveError(
        getApiErrorMessage(err, "Could not update cashback. Please try again."),
      );
    } finally {
      setSavingCashback(false);
    }
  };

  const cashbackShopbackSnapshot = shopbackRateFromList(
    cashbackSnapshot?.competitor_rates,
  );
  // Compares what Save would send with what was loaded, so a brand whose saved
  // commission disagrees with its highest row opens Save ready to correct it.
  const cashbackDirty =
    !!cashbackSnapshot &&
    (isDirty(
      {
        commission_store: commissionStore,
        all_product_types: form.all_product_types,
        max_cap: form.max_cap,
        product_types: form.product_types,
        commission_entry_mode: form.commission_entry_mode,
        competitor_rates: form.competitor_rates,
        commissionRaw,
      },
      cashbackSnapshot,
    ) ||
      shopbackPercentDraft !==
        (cashbackShopbackSnapshot != null
          ? String(cashbackShopbackSnapshot.net_rate_percent)
          : "") ||
      shopbackAsOfDraft !== (cashbackShopbackSnapshot?.as_of ?? "") ||
      shopbackCaveatDraft !==
        (cashbackShopbackSnapshot?.caveat ?? "in_app_only"));
  // Older brands can hold a saved rate that no row matches. Customers see the
  // saved rate, so say so rather than let a Cashback save move it silently.
  // While editing, `form` is the working copy, so read the rate from Edit time.
  const savedCommission =
    editingCashback && cashbackSnapshot
      ? cashbackSnapshot.commission_store
      : form.commission_store;
  const savedCommissionNotice =
    rowCommissionStore != null &&
    savedCommission != null &&
    savedCommission !== rowCommissionStore
      ? ` Customers still see the saved ${formatPercentAmount(savedCommission)}% until Cashback is saved.`
      : "";

  return {
    editingCashback,
    setEditingCashback,
    savingCashback,
    setSavingCashback,
    cashbackSaveError,
    setCashbackSaveError,
    cashbackEditKey,
    setCashbackEditKey,
    maxCapSwitch,
    setMaxCapSwitch,
    maxCapText,
    setMaxCapText,
    maxCapOn,
    capCurrency,
    shopbackPercentDraft,
    setShopbackPercentDraft,
    shopbackAsOfDraft,
    setShopbackAsOfDraft,
    shopbackCaveatDraft,
    setShopbackCaveatDraft,
    cashbackSnapshot,
    setCashbackSnapshot,
    beginEditCashback,
    cancelEditCashback,
    saveCashbackEdit,
    cashbackShopbackSnapshot,
    cashbackDirty,
    savedCommission,
    savedCommissionNotice,
  };
}
