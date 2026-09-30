import { useState } from "react";
import client from "@/lib/axios/client";
import { devError } from "@/lib/devConsole";
import toast from "react-hot-toast";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { OfferFormCore } from "./useOfferFormCore";

type Deps = Pick<
  OfferFormCore,
  | "fetchOffers"
  | "form"
  | "setForm"
  | "offer"
  | "deeplinkOverride"
  | "setDeeplinkOverride"
  | "affiliateUrlOverride"
  | "setAffiliateUrlOverride"
  | "affiliateUrlDraft"
  | "merchantDomainsOverride"
  | "setMerchantDomainsOverride"
  | "merchantDomainsDraft"
  | "shopNowUrlOverride"
  | "setShopNowUrlOverride"
  | "shopNowUrlDraft"
  | "setFormBaseline"
>;

/** Partner & tracking link edit state and save. */
export function useTrackingEditor({
  fetchOffers,
  form,
  setForm,
  offer,
  deeplinkOverride,
  setDeeplinkOverride,
  affiliateUrlOverride,
  setAffiliateUrlOverride,
  affiliateUrlDraft,
  merchantDomainsOverride,
  setMerchantDomainsOverride,
  merchantDomainsDraft,
  shopNowUrlOverride,
  setShopNowUrlOverride,
  shopNowUrlDraft,
  setFormBaseline,
}: Deps) {
  // Info from partner: read-only by default with its own Edit → Cancel/Save
  // (mirrors the Policy section). Save persists the brand-level affiliate
  // network/store + tracking_link; the API regenerates app_deeplink (#1203).
  const [editingTracking, setEditingTracking] = useState(false);
  const [savingTracking, setSavingTracking] = useState(false);
  const [trackingSnapshot, setTrackingSnapshot] = useState<{
    affiliate_network_id: string;
    deeplink_store_id: string;
    deeplink: string | null;
    affiliateUrl: string | null;
    merchantDomains: string | null;
    shopNowUrl: string | null;
  } | null>(null);
  const [trackingSaveError, setTrackingSaveError] = useState<string | null>(
    null,
  );

  const beginEditTracking = () => {
    setTrackingSnapshot({
      affiliate_network_id: form.affiliate_network_id,
      deeplink_store_id: form.deeplink_store_id,
      deeplink:
        deeplinkOverride && offer && deeplinkOverride.offerId === offer._id
          ? deeplinkOverride.value
          : null,
      affiliateUrl:
        affiliateUrlOverride &&
        offer &&
        affiliateUrlOverride.offerId === offer._id
          ? affiliateUrlOverride.value
          : null,
      merchantDomains:
        merchantDomainsOverride &&
        offer &&
        merchantDomainsOverride.offerId === offer._id
          ? merchantDomainsOverride.value
          : null,
      shopNowUrl:
        shopNowUrlOverride && offer && shopNowUrlOverride.offerId === offer._id
          ? shopNowUrlOverride.value
          : null,
    });
    setTrackingSaveError(null);
    setEditingTracking(true);
  };

  const cancelEditTracking = () => {
    if (trackingSnapshot) {
      setForm((prev) => ({
        ...prev,
        affiliate_network_id: trackingSnapshot.affiliate_network_id,
        deeplink_store_id: trackingSnapshot.deeplink_store_id,
      }));
      setDeeplinkOverride(
        trackingSnapshot.deeplink !== null && offer
          ? { offerId: offer._id, value: trackingSnapshot.deeplink }
          : null,
      );
      setAffiliateUrlOverride(
        trackingSnapshot.affiliateUrl !== null && offer
          ? { offerId: offer._id, value: trackingSnapshot.affiliateUrl }
          : null,
      );
      setMerchantDomainsOverride(
        trackingSnapshot.merchantDomains !== null && offer
          ? { offerId: offer._id, value: trackingSnapshot.merchantDomains }
          : null,
      );
      setShopNowUrlOverride(
        trackingSnapshot.shopNowUrl !== null && offer
          ? { offerId: offer._id, value: trackingSnapshot.shopNowUrl }
          : null,
      );
    }
    setTrackingSaveError(null);
    setEditingTracking(false);
  };

  const saveTrackingEdit = async () => {
    if (!form.id) return;
    setSavingTracking(true);
    setTrackingSaveError(null);
    try {
      const fd = new FormData();
      fd.append(
        "affiliate_network_id",
        form.affiliate_network_id.trim() || "involve_asia",
      );
      fd.append("deeplink_store_id", form.deeplink_store_id.trim() || "global");
      // Brand-level only (#1203/#1204): one affiliate tracking URL per offer.
      // Product-type rows differ by cashback rate, not by tracking URL. The
      // GoGoCash app deeplink is regenerated server-side from network/store/rate.
      // Only send a real URL: the API keeps the existing tracking_link when the
      // value is empty, so an accidental blank never wipes it.
      const raw = affiliateUrlDraft.trim();
      if (raw) fd.append("tracking_link", raw);
      if (merchantDomainsOverride !== null) {
        fd.append("merchant_domains", merchantDomainsDraft);
      }
      // #3054: sent only when edited, so this save never wipes a page it did
      // not touch. An empty value clears it (the API stores null).
      const shopNowUrl = shopNowUrlDraft.trim();
      if (shopNowUrlOverride !== null) {
        fd.append("shop_now_url", shopNowUrl);
      }
      await client.patch(`/admin/update-offer/${form.id}`, fd, {
        headers: {
          "Content-Type": "multipart/form-data",
        },
      });
      // Re-baseline saved fields so the form-wide "Save changes" doesn't
      // re-flag this now-persisted partner info as dirty.
      setFormBaseline((prev) => ({
        ...prev,
        snapshot: {
          ...prev.snapshot,
          affiliate_network_id: form.affiliate_network_id,
          deeplink_store_id: form.deeplink_store_id,
        },
      }));
      // #1331 — `fetchOffers` only invalidates the offers LIST query; it never
      // writes the refreshed row back into the parent's `openModal`/`form`
      // snapshot this field reads from. Clearing the override therefore snapped
      // the input back to the pre-edit `offer.tracking_link` the instant Save
      // returned, so a correctly-persisted edit looked like it reverted. Retain
      // the just-saved values instead. A blank tracking URL legitimately keeps
      // the server-side value, so fall back to the snapshot only then.
      setAffiliateUrlOverride(
        raw && offer ? { offerId: offer._id, value: raw } : null,
      );
      setMerchantDomainsOverride(
        merchantDomainsOverride !== null && offer
          ? { offerId: offer._id, value: merchantDomainsDraft }
          : null,
      );
      setShopNowUrlOverride(
        shopNowUrlOverride !== null && offer
          ? { offerId: offer._id, value: shopNowUrl }
          : null,
      );
      setDeeplinkOverride(null);
      setEditingTracking(false);
      fetchOffers();
      toast.success("Partner info updated successfully");
    } catch (err) {
      devError("Failed to update partner info:", err);
      // Surface the API's actual message. The hardcoded string here is exactly
      // why #516 went undiagnosed — a 400 naming the rejected fields
      // (affiliate_network_id / deeplink_store_id) was hidden behind "Please try
      // again", so nobody saw the cause.
      setTrackingSaveError(
        getApiErrorMessage(
          err,
          "Could not update partner info. Please try again, or contact an administrator if it continues.",
        ),
      );
    } finally {
      setSavingTracking(false);
    }
  };

  return {
    editingTracking,
    setEditingTracking,
    savingTracking,
    setSavingTracking,
    trackingSnapshot,
    setTrackingSnapshot,
    trackingSaveError,
    setTrackingSaveError,
    beginEditTracking,
    cancelEditTracking,
    saveTrackingEdit,
  };
}
