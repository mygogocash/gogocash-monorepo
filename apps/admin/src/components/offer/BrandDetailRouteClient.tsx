"use client";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import FormOffer from "@/components/offer/FormOffer";
import OfferTermsHistoryCard from "@/components/offer/OfferTermsHistoryCard";
import OffersManagementTabs from "@/components/offer/OffersManagementTabs";
import ProgrammeBrandHeader from "@/components/brand/ProgrammeBrandHeader";
import SingleLinkHeader from "@/components/brand/SingleLinkHeader";
import { apiClient } from "@/lib/api";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import { countryNameToLaunchCode } from "@/lib/rbac/geoScope";
import { fetcher } from "@/lib/axios/client";
import { emptyOfferRequestForm, offerToEditForm } from "@/lib/offerEditForm";
import { getOfferDisplayName } from "@/lib/offerDisplay";
import { offerTermsHistoryKey } from "@/lib/offerTermsHistory";
import type { Offer } from "@/types/api";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { usePermissions } from "@/hooks/usePermissions";
import { useState } from "react";

type BrandDetailRouteClientProps = {
  offerId: string;
};

export default function BrandDetailRouteClient({
  offerId,
}: BrandDetailRouteClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { countrySet, isHq, can, apiRole } = usePermissions();
  const queryClient = useQueryClient();
  const [form, setForm] = useState(emptyOfferRequestForm);
  const [isLoading, setIsLoading] = useState(false);
  const [loadedOfferId, setLoadedOfferId] = useState<string | null>(null);

  const {
    data: offer,
    isPending,
    isError,
  } = useQuery<Offer>({
    queryKey: ["getOffersDetailData", offerId],
    // The public detail payload deliberately omits commercial controls such as
    // merchant_domains. The authenticated admin route returns the full saved
    // editor state so opening and saving this page cannot erase an allowlist
    // the form was never allowed to read.
    queryFn: () => fetcher(`/offer/admin/${offerId}`),
    enabled: Boolean(offerId),
  });

  // A link in a brand with several links is a programme: it shows which brand
  // it belongs to, and the brand-level fields are edited on the brand page. A
  // brand with one link keeps today's page, with its logo and cover on top.
  const brandId = offer?.brand_id ?? null;
  const brandCountry = offer
    ? brandViewFor(offer, searchParams?.get("country"), countrySet, isHq)
    : "";
  const { data: brandPage, isPending: brandPending } = useQuery({
    queryKey: ["brand-pages", "page", brandId, brandCountry],
    queryFn: () => apiClient.getBrandPage(brandId as string, brandCountry),
    enabled: Boolean(brandId && brandCountry),
  });

  // Until we know whether the link is a programme of a multi-link brand, the
  // form waits, so brand-level sections never flash on a programme page.
  const brandLoading = Boolean(brandId && brandCountry) && brandPending;

  if (offer && offer._id !== loadedOfferId) {
    setLoadedOfferId(offer._id);
    setForm(offerToEditForm(offer));
  }

  const invalidateOffer = () => {
    void queryClient.invalidateQueries({
      queryKey: ["getOffersDetailData", offerId],
    });
    void queryClient.invalidateQueries({ queryKey: ["offers", "list"] });
    void queryClient.invalidateQueries({ queryKey: ["brand-pages"] });
    // A save may have recorded a Max cap or member rate version: read the
    // history again, whatever Max cap and member rate the offer now shows.
    void queryClient.invalidateQueries({
      queryKey: offerTermsHistoryKey(offer?._id ?? offerId),
    });
  };

  if (isPending || brandLoading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-64 animate-pulse rounded-lg bg-gray-100 dark:bg-white/[0.02]" />
        <div className="h-96 animate-pulse rounded-2xl bg-gray-100 dark:bg-white/[0.02]" />
      </div>
    );
  }

  if (isError || !offer) {
    return (
      <div className="space-y-6">
        <PageBreadcrumb
          pageTitle="Brand not found"
          items={[
            { label: "Home", href: "/" },
            { label: "Brands Management", href: "/brands" },
            { label: "Not found" },
          ]}
        />
        <div className="rounded-2xl border border-dashed border-gray-200 bg-gray-50/80 p-8 text-center dark:border-gray-800 dark:bg-white/[0.02]">
          <p className="text-sm text-gray-700 dark:text-gray-300">
            This brand could not be loaded. The link may be invalid or the offer
            was removed.
          </p>
          <button
            type="button"
            onClick={() => router.push("/brands")}
            className="bg-brand-500 hover:bg-brand-600 mt-4 rounded-lg px-4 py-2 text-sm font-medium text-white"
          >
            Back to Brands
          </button>
        </div>
      </div>
    );
  }

  const title = getOfferDisplayName(offer, offer._id);
  const inBrand = Boolean(brandPage && brandPage.link_total > 1);
  const brandHref = brandPage
    ? `/brands/brand/${brandPage.brand._id}/${brandPage.view}`
    : "";

  return (
    <div className="space-y-6">
      <PageBreadcrumb
        pageTitle={title}
        items={
          inBrand && brandPage
            ? [
                { label: "Home", href: "/" },
                { label: "Brands Management", href: "/brands" },
                { label: brandPage.brand.name, href: brandHref },
                { label: title },
              ]
            : [
                { label: "Home", href: "/" },
                { label: "Brands Management", href: "/brands" },
                { label: title },
              ]
        }
      />
      <OffersManagementTabs />
      {inBrand && brandPage ? (
        <ProgrammeBrandHeader
          page={brandPage}
          offerId={offer._id}
          fallbackName={offer.offer_name || title}
        />
      ) : !brandId || brandPage ? (
        <SingleLinkHeader
          offer={offer}
          brand={brandPage}
          // With a brand, the save is `POST /brand/:id/media` (support or
          // brands:manage), and the brand page says which images this admin
          // may change (#2876: a country admin gets a worldwide brand's logo
          // only). Without one, it is `PATCH /admin/update-offer/:id`, which
          // is superadmin only (#2890 role check).
          canEdit={
            brandPage
              ? can("brands:manage") && brandPage.media_edit?.logo !== false
              : isSuperadminApiRole(apiRole)
          }
          canEditCover={!brandPage || brandPage.media_edit?.cover !== false}
          onSaveMedia={async (files) => {
            if (brandPage) {
              await apiClient.uploadBrandMedia(brandPage.brand._id, files);
            } else {
              await apiClient.uploadOfferMedia(offer._id, files);
            }
            invalidateOffer();
          }}
        />
      ) : null}
      <FormOffer
        fetchOffers={invalidateOffer}
        openModal={offer}
        setOpenModal={(next) => {
          if (next === false) {
            router.push("/brands");
          }
        }}
        form={form}
        setForm={setForm}
        isLoading={isLoading}
        setIsLoading={setIsLoading}
        pageLayout
        // Every section saves through `PATCH /admin/update-offer/:id`, which
        // the API allows for superadmin only (#2890 role check).
        canEdit={isSuperadminApiRole(apiRole)}
        // #6498: except the Upsize event, which saves through
        // `PATCH /admin/offer/:id/upsize` — any admin who manages brands.
        canEditUpsize={can("brands:manage")}
        brandContext={
          inBrand && brandPage
            ? {
                brandName: brandPage.brand.name,
                country: brandPage.view,
                href: brandHref,
              }
            : undefined
        }
      />
      <OfferTermsHistoryCard
        offerId={offer._id}
        maxCap={offer.max_cap}
        memberRate={offer.commission_store}
      />
    </div>
  );
}

const WORLDWIDE = ["GLOBAL", "INTERNATIONAL"];

/**
 * Which tab of the brand page this programme is seen from: the country it was
 * opened from, else its own first country (All for a worldwide link) — always
 * one the admin may see.
 */
function brandViewFor(
  offer: Offer,
  requested: string | null | undefined,
  countrySet: "all" | readonly string[],
  isHq: boolean,
): string {
  const allowed = (code: string) =>
    isHq ||
    (code !== "ALL" && countrySet !== "all" && countrySet.includes(code));
  const asked = (requested ?? "").trim().toUpperCase();
  if (asked && allowed(asked)) return asked;
  const tokens = (offer.countries_iso ?? []).map((c) => c.toUpperCase());
  const worldwide =
    offer.is_global || tokens.some((c) => WORLDWIDE.includes(c));
  const codes = tokens.length
    ? tokens.filter((c) => /^[A-Z]{2}$/.test(c))
    : [countryNameToLaunchCode(offer.countries) ?? ""].filter(Boolean);
  if (isHq) return worldwide ? "ALL" : (codes[0] ?? "").toUpperCase();
  if (worldwide) return countrySet === "all" ? "ALL" : (countrySet[0] ?? "");
  return codes.find((c) => allowed(c)) ?? "";
}
