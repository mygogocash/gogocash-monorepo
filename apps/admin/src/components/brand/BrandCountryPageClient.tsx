"use client";

import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import OffersManagementTabs from "@/components/offer/OffersManagementTabs";
import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type { BrandPageInfoInput, BrandPageView } from "@/types/brandPages";

import BrandDeleteCard from "./BrandDeleteCard";
import BrandHeaderCard, { type BrandMediaFiles } from "./BrandHeaderCard";
import BrandInfoCard from "./BrandInfoCard";
import { CARD_CLASS, CardDescription, CardTitle } from "./brandPageUi";
import ProgrammesCard from "./ProgrammesCard";
import { ALL_TAB } from "./brandPageDisplay";
import ShopsInsideCard from "../shop-links/ShopsInsideCard";
import { marketplaceForBrand } from "../shop-links/shopLinkDisplay";

const brandPageQueryKey = (brandId: string, country: string) =>
  ["brand-pages", "page", brandId, country] as const;

/**
 * One page per brand. `country` is the tab being shown: `ALL` or the country
 * the admin came from.
 */
export default function BrandCountryPageClient({
  brandId,
  country,
}: {
  brandId: string;
  country: string;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { apiRole, can } = usePermissions();
  // #2890: the brand-page saves (PATCH /admin/brand-pages/:brandId/:country
  // and PUT .../main-link) are Super Admin only on the API, so only a Super
  // Admin sees Brand info Edit and "Make main link".
  const canEditBrandPage = isSuperadminApiRole(apiRole);
  const key = brandPageQueryKey(brandId, country);
  const {
    data: page,
    isPending,
    isError,
  } = useQuery({
    queryKey: key,
    queryFn: () => apiClient.getBrandPage(brandId, country),
    enabled: Boolean(brandId && country),
  });

  // A save changes every link of the brand, so the tabs of this page (all
  // but `fresh`, when the save already returned it) and the programme pages
  // must not be served from the old cache.
  const reloadBrand = (fresh?: string) => {
    void queryClient.invalidateQueries({
      predicate: (q) =>
        q.queryKey[0] === "brand-pages" &&
        q.queryKey[1] === "page" &&
        q.queryKey[2] === brandId &&
        q.queryKey[3] !== fresh,
      refetchType: "all",
    });
    queryClient.removeQueries({ queryKey: ["getOffersDetailData"] });
    void queryClient.invalidateQueries({ queryKey: ["brand-pages", "list"] });
    void queryClient.invalidateQueries({ queryKey: ["offers", "list"] });
  };

  const settle = (next: BrandPageView) => {
    queryClient.setQueryData(key, next);
    reloadBrand(country);
  };

  const saveMedia = async (files: BrandMediaFiles) => {
    await apiClient.uploadBrandMedia(brandId, files);
    reloadBrand();
  };

  const saveInfo = async (input: BrandPageInfoInput) => {
    settle(await apiClient.updateBrandPageInfo(brandId, country, input));
  };

  const makeMain = async (offerId: string) => {
    settle(await apiClient.setBrandMainLink(brandId, country, offerId));
  };

  const deleteBrand = (options: { force: boolean }) =>
    apiClient.deleteBrand(brandId, options);

  const deleteWarnings = () => apiClient.getBrandDeleteWarnings(brandId);

  const afterDelete = () => {
    reloadBrand();
    router.push("/brands");
  };

  const pickTab = (code: string) => {
    router.replace(`/brands/brand/${brandId}/${code}`, { scroll: false });
  };

  const brandName = page?.brand.name || page?.info.name || "Brand";
  // Shop links exist only for shops inside Shopee and Lazada (#2835).
  const shopMarketplace = page ? marketplaceForBrand(brandName) : null;

  return (
    <div>
      <PageBreadcrumb
        pageTitle={page ? brandName : "Brand"}
        items={[
          { label: "Home", href: "/" },
          { label: "Brands Management", href: "/brands" },
          { label: brandName },
        ]}
      />
      <div className="space-y-6">
        <OffersManagementTabs />
        {isPending ? (
          <div className="space-y-6">
            <div className="h-56 animate-pulse rounded-2xl bg-gray-100 dark:bg-white/[0.02]" />
            <div className="h-64 animate-pulse rounded-2xl bg-gray-100 dark:bg-white/[0.02]" />
          </div>
        ) : isError || !page ? (
          <section className={CARD_CLASS}>
            <CardTitle>This brand page could not be loaded</CardTitle>
            <CardDescription>
              The brand may have no programme in {country}, or the link is
              wrong.
            </CardDescription>
          </section>
        ) : (
          <>
            <BrandHeaderCard
              page={page}
              // The API says which brand-wide media this admin may change
              // (#2876); the permission alone is the fallback.
              canEdit={can("brands:manage") && page.media_edit?.logo !== false}
              canEditCover={page.media_edit?.cover !== false}
              onSaveMedia={saveMedia}
            />
            <BrandInfoCard
              key={JSON.stringify(page.info)}
              page={page}
              onSave={saveInfo}
              // #2890: the role, then this admin's markets as the API decides
              // them (`can_edit_info`); an older API without it keeps the role.
              canEdit={canEditBrandPage && page.can_edit_info !== false}
              outsideMarkets={canEditBrandPage && page.can_edit_info === false}
            />
            <ProgrammesCard
              page={page}
              onMakeMain={makeMain}
              onPickTab={pickTab}
              canPickMainLink={canEditBrandPage}
            />
            {shopMarketplace ? (
              <ShopsInsideCard
                brandName={brandName}
                marketplace={shopMarketplace}
                country={page.view === ALL_TAB ? undefined : page.view}
              />
            ) : null}
            {/* DELETE /brand/:id is `brands:manage`; forcing it is superadmin. */}
            {can("brands:manage") ? (
              <BrandDeleteCard
                brandName={brandName}
                canForce={isSuperadminApiRole(apiRole)}
                onDelete={deleteBrand}
                onDeleted={afterDelete}
                loadWarnings={deleteWarnings}
              />
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
