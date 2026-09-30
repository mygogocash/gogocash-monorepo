import { useEffect, useMemo, useState } from "react";
import client, { fetcher } from "@/lib/axios/client";
import { OfferRequestForm } from "@/types/api";
import { useObjectUrl } from "@/hooks/useObjectUrl";
import { useQuery } from "@tanstack/react-query";
import type { ResCategoryList } from "@/types/category";
import {
  extractDeeplinkStoreIds,
  mergeDeeplinkStoreOptions,
} from "@/data/deeplinkStores";
import {
  AFFILIATE_NETWORKS,
  affiliateNetworkIdForOfferId,
} from "@/data/affiliateNetworks";
import { buildSuggestedAppDeeplink } from "@/lib/offerDeeplink";
import { defaultLookupFromBrandAndCountry } from "@/lib/createBrandLookupSlug";
import { inspectTrackingUrl } from "@/lib/affiliateTrackingHosts";
import { useSystemFeePercent } from "@/hooks/useSystemFeePercent";
import { highestCashbackPercent } from "@/lib/productTypeDraft";
import { COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY } from "@/lib/query/offersQueries";
import type { IdLabelOption } from "./formOfferUi";
import type { FormOfferProps } from "./types";

/** Props, the offer being edited, partner deeplink drafts and the saved-form baseline. */
export function useOfferFormCore({
  fetchOffers,
  openModal,
  setOpenModal,
  form,
  setForm,
  isLoading,
  brandContext,
  pageLayout = false,
}: FormOfferProps) {
  const inBrand = Boolean(brandContext);
  // Platform fee % from Fee Structure (falls back to 30 while loading / on error).
  const { feePercent, isFallback: feeIsFallback } = useSystemFeePercent();
  const logoDesktopUrl = useObjectUrl(form.logo_desktop);
  const bannerUrl = useObjectUrl(form.banner);
  const offer = openModal && typeof openModal === "object" ? openModal : null;
  const persistedBannerPath =
    offer?.banner ?? offer?.banner_mobile ?? offer?.logo_circle ?? "";
  const offerCountry = offer?.countries ?? "";
  // Lookup slug: when synced, the slug is derived from the offer name + country
  // (brandname_countrycode) and the input is read-only; off by default so an
  // existing offer's saved slug is preserved and freely editable.
  const [syncLookupFromBrandCountry, setSyncLookupFromBrandCountry] =
    useState(false);
  useEffect(() => {
    if (!syncLookupFromBrandCountry) return;
    setForm((prev) => ({
      ...prev,
      lookup_value: defaultLookupFromBrandAndCountry(
        prev.offer_name_display,
        offerCountry,
      ),
    }));
  }, [
    syncLookupFromBrandCountry,
    form.offer_name_display,
    offerCountry,
    setForm,
  ]);
  const networkId = offer
    ? form.affiliate_network_id.trim() ||
      affiliateNetworkIdForOfferId(offer._id)
    : "";

  const { data: brandsRes } = useQuery({
    queryKey: [...COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY, networkId],
    queryFn: async () => {
      const { data } = await client.get<{
        data: { id: string; appDeeplink: string }[];
      }>("/admin/commission-management/brands", { params: { networkId } });
      return data;
    },
    enabled: Boolean(offer && networkId),
    staleTime: 30_000,
  });

  const brandRowForOffer = useMemo(() => {
    if (!offer) return null;
    return brandsRes?.data?.find((b) => b.id === offer._id) ?? null;
  }, [brandsRes?.data, offer]);

  // When per-row product types are in play ("All product types" off), the single
  // offer commission isn't hand-entered — it tracks the highest per-row cashback
  // %. It is derived here rather than written into `form` while rendering: `form`
  // is the parent's state, so a render-time write can never settle inside this
  // component and React gives up with #301 (#2884). A cashback Save persists it.
  const highestRowCashback = useMemo(
    () => highestCashbackPercent(form.product_types ?? []),
    [form.product_types],
  );
  // The single-commission controls are read-only when per-row rates drive the
  // value ("All product types" off) — it's auto-filled from the highest line.
  const commissionLockedToRows = !form.all_product_types;
  const rowCommissionStore = commissionLockedToRows ? highestRowCashback : null;
  /** The net offer commission shown and saved: the highest row when rows drive it. */
  const commissionStore = rowCommissionStore ?? form.commission_store;

  const partnerPreviewDeeplink = useMemo(() => {
    if (!offer) return "";
    const nw =
      form.affiliate_network_id.trim() ||
      affiliateNetworkIdForOfferId(offer._id);
    return buildSuggestedAppDeeplink(
      offer,
      nw,
      commissionStore,
      form.deeplink_store_id,
    );
  }, [
    offer,
    form.affiliate_network_id,
    commissionStore,
    form.deeplink_store_id,
  ]);

  const affiliateSelectOptions = useMemo<IdLabelOption[]>(
    () => AFFILIATE_NETWORKS.map((n) => ({ id: n.id, label: n.name })),
    [],
  );
  /**
   * The picker used to be the hardcoded DEEPLINK_STORE_OPTIONS snapshot, so any
   * advertiser added on the network was unselectable — and `resolveDeeplinkStoreId`
   * then keyword-guessed, silently landing on `global`. Derive the live set from
   * the `store=` param of our own brand deeplinks (already fetched via
   * `brandsRes`), and always include the offer's saved value.
   */
  const advertiserSelectOptions = useMemo<IdLabelOption[]>(
    () =>
      mergeDeeplinkStoreOptions({
        currentId: form.deeplink_store_id,
        derivedIds: extractDeeplinkStoreIds(
          (brandsRes?.data ?? []).map((b) => b.appDeeplink),
        ),
      }),
    [brandsRes?.data, form.deeplink_store_id],
  );

  /** Names from Brand Info → Product Type rows, for Upsize line picker.
   *  Excludes tagline (group-heading) rows — those aren't selectable product types. */
  const upsizeProductTypeNameOptions = useMemo(() => {
    const names = (form.product_types ?? [])
      .filter((r) => !r.is_tagline)
      .map((r) => r.name.trim())
      .filter(Boolean);
    return [...new Set(names)];
  }, [form.product_types]);

  /** When there are no product-type rows, the app tracking link is stored via commission API (same as Commission Management). */
  const serverSuggestedDeeplink = useMemo(() => {
    if (!offer) return null;
    const saved = brandRowForOffer?.appDeeplink?.trim() ?? "";
    if (!saved || saved === partnerPreviewDeeplink) return null;
    return saved;
  }, [offer, brandRowForOffer?.appDeeplink, partnerPreviewDeeplink]);

  /** Scoped to `offer._id` so switching offers does not reuse a stale typed URL (no reset effect). */
  const [deeplinkOverride, setDeeplinkOverride] = useState<{
    offerId: string;
    value: string;
  } | null>(null);

  const offerDeeplinkDraft = useMemo(() => {
    if (deeplinkOverride && offer && deeplinkOverride.offerId === offer._id) {
      return deeplinkOverride.value;
    }
    return serverSuggestedDeeplink ?? partnerPreviewDeeplink;
  }, [
    deeplinkOverride,
    offer,
    serverSuggestedDeeplink,
    partnerPreviewDeeplink,
  ]);

  /**
   * Edit-mode raw partner tracking URL (#518). Seeded from `offer.tracking_link`
   * (the raw affiliate URL, exposed separately from the generated app deeplink,
   * `types/api.ts`). Scoped to `offer._id` so switching offers never reuses a
   * stale typed URL. The GoGoCash app link stays auto-generated server-side
   * (#517 parity) — this is the single source the admin edits.
   */
  const [affiliateUrlOverride, setAffiliateUrlOverride] = useState<{
    offerId: string;
    value: string;
  } | null>(null);

  const affiliateUrlDraft = useMemo(() => {
    if (
      affiliateUrlOverride &&
      offer &&
      affiliateUrlOverride.offerId === offer._id
    ) {
      return affiliateUrlOverride.value;
    }
    return offer?.tracking_link ?? "";
  }, [affiliateUrlOverride, offer]);

  // #1331 — classify the pasted tracking URL for inline feedback: is it a valid
  // https link, and which affiliate partner's host is it? Lets an admin paste a
  // deeplink from any network and immediately see it is valid and which partner
  // it maps to, then one-click align the partner select when they differ.
  const trackingUrlInfo = useMemo(
    () => inspectTrackingUrl(affiliateUrlDraft),
    [affiliateUrlDraft],
  );

  const [merchantDomainsOverride, setMerchantDomainsOverride] = useState<{
    offerId: string;
    value: string;
  } | null>(null);
  const merchantDomainsDraft =
    merchantDomainsOverride &&
    offer &&
    merchantDomainsOverride.offerId === offer._id
      ? merchantDomainsOverride.value
      : (offer?.merchant_domains ?? []).join(", ");

  // #3054: same offerId-scoped override as the merchant domains above.
  const [shopNowUrlOverride, setShopNowUrlOverride] = useState<{
    offerId: string;
    value: string;
  } | null>(null);
  const shopNowUrlDraft =
    shopNowUrlOverride && offer && shopNowUrlOverride.offerId === offer._id
      ? shopNowUrlOverride.value
      : (offer?.shop_now_url ?? "");

  /**
   * Baseline snapshot of the loaded `form`, captured once per offer id (the
   * parent populates `form` before opening the modal, so the first render for a
   * given id already holds the loaded values). Drives "disable Save until the
   * form has unsaved changes". Re-snapshotting only when `form.id` changes uses
   * React's supported "adjust state during render" pattern.
   */
  const [formBaseline, setFormBaseline] = useState<{
    id: string;
    snapshot: OfferRequestForm;
  }>({ id: form.id, snapshot: form });
  if (formBaseline.id !== form.id) {
    setFormBaseline({ id: form.id, snapshot: form });
  }

  const { data: policyCategories = [], isPending: policyCategoriesPending } =
    useQuery<ResCategoryList[]>({
      queryKey: ["getCategory", "form-offer-policy"],
      queryFn: () => fetcher("/offer/admin/category/list"),
      staleTime: 60_000,
    });

  return {
    fetchOffers,
    openModal,
    setOpenModal,
    form,
    setForm,
    isLoading,
    brandContext,
    pageLayout,
    inBrand,
    feePercent,
    feeIsFallback,
    logoDesktopUrl,
    bannerUrl,
    offer,
    persistedBannerPath,
    offerCountry,
    syncLookupFromBrandCountry,
    setSyncLookupFromBrandCountry,
    networkId,
    brandsRes,
    brandRowForOffer,
    highestRowCashback,
    commissionLockedToRows,
    rowCommissionStore,
    commissionStore,
    partnerPreviewDeeplink,
    affiliateSelectOptions,
    advertiserSelectOptions,
    upsizeProductTypeNameOptions,
    serverSuggestedDeeplink,
    deeplinkOverride,
    setDeeplinkOverride,
    offerDeeplinkDraft,
    affiliateUrlOverride,
    setAffiliateUrlOverride,
    affiliateUrlDraft,
    trackingUrlInfo,
    merchantDomainsOverride,
    setMerchantDomainsOverride,
    merchantDomainsDraft,
    shopNowUrlOverride,
    setShopNowUrlOverride,
    shopNowUrlDraft,
    formBaseline,
    setFormBaseline,
    policyCategories,
    policyCategoriesPending,
  };
}

export type OfferFormCore = ReturnType<typeof useOfferFormCore>;
