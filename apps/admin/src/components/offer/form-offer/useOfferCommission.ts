import { useCallback, useState } from "react";
import { isAxiosError } from "axios";
import type { FetchBestResponse } from "@/components/commission/CommissionManagementClient";
import client from "@/lib/axios/client";
import toast from "react-hot-toast";
import { useMutation } from "@tanstack/react-query";
import { affiliateNetworkIdForOfferId } from "@/data/affiliateNetworks";
import {
  bestPartnerRawFromCommissions,
  commissionFieldsFromPartnerRaw,
} from "@/lib/autoCommissionFromPartner";
import {
  applyPlatformFee,
  formatPercentAmount,
  reconcileCommissionOnFeeChange,
  reversePlatformFee,
} from "@/lib/commissionFee";
import { offerFormHasUpsize } from "./formOfferUi";
import type { OfferFormCore } from "./useOfferFormCore";

type Deps = Pick<
  OfferFormCore,
  | "fetchOffers"
  | "form"
  | "setForm"
  | "feePercent"
  | "offer"
  | "commissionLockedToRows"
  | "rowCommissionStore"
>;

/** Raw / net commission state, platform-fee reconciliation and the partner-rate sync. */
export function useOfferCommission({
  fetchOffers,
  form,
  setForm,
  feePercent,
  offer,
  commissionLockedToRows,
  rowCommissionStore,
}: Deps) {
  /**
   * Auto fee mode: the raw partner number the admin types. The saved
   * commission (`commission_store`) is this minus the platform fee
   * (raw × (1 − fee/100), Fee Structure rate). Held as a string for clean
   * typing; re-derived from the saved net whenever a different offer loads
   * (same `form.id` cadence as the form baseline in useOfferFormCore).
   */
  const [commissionRaw, setCommissionRaw] = useState(() =>
    form.commission_store != null
      ? formatPercentAmount(
          reversePlatformFee(form.commission_store, feePercent),
        )
      : "",
  );
  const [commissionManualText, setCommissionManualText] = useState(() =>
    form.commission_store != null
      ? formatPercentAmount(form.commission_store)
      : "",
  );
  // Upsize "Special commission" mirrors the main commission entry: Auto applies
  // the platform fee to a raw partner %, Manual takes the net directly. Mode +
  // raw are local (the net lives in form.upsize_special_commission).
  const [upsizeCommissionMode, setUpsizeCommissionMode] = useState<
    "auto" | "manual"
  >("auto");
  const [upsizeCommissionRaw, setUpsizeCommissionRaw] = useState(() =>
    form.upsize_special_commission != null
      ? String(reversePlatformFee(form.upsize_special_commission, feePercent))
      : "",
  );
  // "Launch Upsize Event" master toggle — when off the whole upsize config is
  // hidden; launched by default if the offer already carries upsize data.
  const [upsizeLaunched, setUpsizeLaunched] = useState(() =>
    offerFormHasUpsize(form),
  );
  const [commissionRawEdited, setCommissionRawEdited] = useState(false);
  const [upsizeCommissionRawEdited, setUpsizeCommissionRawEdited] =
    useState(false);
  const [commissionRawId, setCommissionRawId] = useState(form.id);
  if (commissionRawId !== form.id) {
    setCommissionRawId(form.id);
    setUpsizeLaunched(offerFormHasUpsize(form));
    setCommissionRaw(
      form.commission_store != null
        ? formatPercentAmount(
            reversePlatformFee(form.commission_store, feePercent),
          )
        : "",
    );
    setCommissionManualText(
      form.commission_store != null
        ? formatPercentAmount(form.commission_store)
        : "",
    );
    setUpsizeCommissionRaw(
      form.upsize_special_commission != null
        ? String(reversePlatformFee(form.upsize_special_commission, feePercent))
        : "",
    );
    setUpsizeCommissionMode("auto");
    setCommissionRawEdited(false);
    setUpsizeCommissionRawEdited(false);
  }
  // The Fee Structure rate resolves asynchronously. When it changes (the 30%
  // fallback giving way to the configured value), reconcile raw ↔ net: a raw
  // the admin authored this session (typed / partner-synced) is ground truth
  // and the stored net is recomputed with the real fee; a raw that was only
  // seeded from the stored net is re-derived so a passive open never rewrites
  // stored economics.
  const [seededFeePercent, setSeededFeePercent] = useState(feePercent);
  if (seededFeePercent !== feePercent) {
    setSeededFeePercent(feePercent);
    const main = reconcileCommissionOnFeeChange({
      rawEdited: commissionRawEdited,
      raw: commissionRaw,
      storedNet: form.commission_store,
      feePercent,
    });
    const upsize = reconcileCommissionOnFeeChange({
      rawEdited: upsizeCommissionRawEdited,
      raw: upsizeCommissionRaw,
      storedNet: form.upsize_special_commission,
      feePercent,
    });
    setCommissionRaw(main.raw);
    setUpsizeCommissionRaw(upsize.raw);
    if (
      main.storedNet !== (form.commission_store ?? null) ||
      upsize.storedNet !== (form.upsize_special_commission ?? null)
    ) {
      setForm((prev) => ({
        ...prev,
        commission_store: main.storedNet,
        upsize_special_commission: upsize.storedNet,
      }));
    }
  }
  // What the Raw % and Manual boxes show: the highest row's figures while rows
  // drive the commission, otherwise the text the admin typed.
  const commissionRawShown =
    rowCommissionStore != null
      ? formatPercentAmount(reversePlatformFee(rowCommissionStore, feePercent))
      : commissionRaw;
  const commissionManualShown =
    rowCommissionStore != null
      ? formatPercentAmount(rowCommissionStore)
      : commissionManualText;

  const applyPartnerCommissionToForm = useCallback(
    (rawPercent: number): boolean => {
      const fields = commissionFieldsFromPartnerRaw(rawPercent, feePercent);
      if (!fields) return false;
      setCommissionRawEdited(true);
      setCommissionRaw(fields.commissionRaw);
      setForm((prev) => ({
        ...prev,
        commission_entry_mode: "auto",
        commission_store: fields.commission_store,
      }));
      return true;
    },
    [setForm, feePercent],
  );

  const fetchBestCommission = useMutation({
    mutationFn: async (payload: {
      offerId: string;
      affiliateNetworkId: string;
    }) => {
      const { data } = await client.post<FetchBestResponse>(
        "/admin/commission-management/fetch-best",
        payload,
      );
      return data;
    },
  });

  const syncAutoCommissionFromPartner = useCallback(async () => {
    if (!offer || commissionLockedToRows) return;

    const localRaw = bestPartnerRawFromCommissions(offer.commissions ?? []);
    const affiliateNetworkId =
      form.affiliate_network_id.trim() ||
      affiliateNetworkIdForOfferId(offer._id);

    if (!form.id) {
      if (localRaw > 0) applyPartnerCommissionToForm(localRaw);
      return;
    }

    try {
      const data = await fetchBestCommission.mutateAsync({
        offerId: form.id,
        affiliateNetworkId,
      });
      if (data.bestRatePercent > 0) {
        applyPartnerCommissionToForm(data.bestRatePercent);
        fetchOffers();
        toast.success(
          `Loaded partner rate ${data.bestRatePercent}% (user-facing ${applyPlatformFee(data.bestRatePercent, feePercent)}% after ${feePercent}% fee)`,
        );
        return;
      }
      if (localRaw > 0) {
        applyPartnerCommissionToForm(localRaw);
        // NOT a success: nothing came back from the partner for this merchant,
        // so this is the brand's own stored rate being re-displayed. Framing it
        // as a successful fetch is what let a real cross-merchant defect in the
        // Involve lookup hide behind a green toast and a plausible number.
        toast(
          `Showing the rate on file ${localRaw}% (user-facing ${applyPlatformFee(localRaw, feePercent)}%) — the partner returned no rate for this merchant`,
          { icon: "⚠️" },
        );
        return;
      }
      toast.error(
        "No partner rate found. Set commission in Commission Management or switch to Manual.",
      );
    } catch (err) {
      if (localRaw > 0) {
        applyPartnerCommissionToForm(localRaw);
        // Also not a success — the live lookup failed outright.
        toast(
          `Showing the rate on file ${localRaw}% — live partner sync unavailable, this is not a fresh partner rate`,
          { icon: "⚠️" },
        );
        return;
      }
      const msg =
        isAxiosError(err) &&
        err.response?.data &&
        typeof err.response.data === "object" &&
        "message" in err.response.data
          ? String((err.response.data as { message?: string }).message)
          : "Could not fetch partner rate. Try again or enter manually.";
      toast.error(msg);
    }
  }, [
    offer,
    commissionLockedToRows,
    form.id,
    form.affiliate_network_id,
    fetchBestCommission,
    applyPartnerCommissionToForm,
    fetchOffers,
    feePercent,
  ]);

  return {
    commissionRaw,
    setCommissionRaw,
    commissionManualText,
    setCommissionManualText,
    upsizeCommissionMode,
    setUpsizeCommissionMode,
    upsizeCommissionRaw,
    setUpsizeCommissionRaw,
    upsizeLaunched,
    setUpsizeLaunched,
    commissionRawEdited,
    setCommissionRawEdited,
    upsizeCommissionRawEdited,
    setUpsizeCommissionRawEdited,
    commissionRawId,
    setCommissionRawId,
    seededFeePercent,
    setSeededFeePercent,
    commissionRawShown,
    commissionManualShown,
    applyPartnerCommissionToForm,
    fetchBestCommission,
    syncAutoCommissionFromPartner,
  };
}

export type OfferCommission = ReturnType<typeof useOfferCommission>;
