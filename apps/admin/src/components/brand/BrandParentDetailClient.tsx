"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import AttachTrackingUrlPanel from "@/components/brand/AttachTrackingUrlPanel";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import OffersManagementTabs from "@/components/offer/OffersManagementTabs";
import Button from "@/components/ui/button/Button";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { safeHttpUrl } from "@/lib/securityPrimitives";
import { usePermissions } from "@/hooks/usePermissions";

type BrandVariant = {
  _id: string;
  offer_name?: string;
  offer_name_display?: string;
  source?: string;
  tracking_link?: string;
  disabled?: boolean;
  status?: string;
  countries?: string;
};

type BrandParent = {
  _id: string;
  brand_name: string;
  brand_slug: string;
  default_country?: string;
  is_global?: boolean;
  shop_slug?: string;
  shop_visible?: boolean;
  variants?: BrandVariant[];
};

type Props = {
  brandId: string;
};

export default function BrandParentDetailClient({ brandId }: Props) {
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const canEditShop = can("brands:manage") || can("catalog:manage");
  const [shopSlugDraft, setShopSlugDraft] = useState<string | null>(null);
  const [savingSlug, setSavingSlug] = useState(false);

  const brandQuery = useQuery({
    queryKey: ["brand", "parent", brandId],
    queryFn: () => apiClient.getCanonicalBrand(brandId),
  });

  if (brandQuery.isLoading) {
    return (
      <div className="animate-pulse rounded-2xl border border-gray-200 bg-white p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <div className="h-7 w-48 rounded bg-gray-200 dark:bg-white/[0.03]" />
        <div className="mt-4 h-32 rounded bg-gray-100 dark:bg-white/[0.02]" />
      </div>
    );
  }

  if (brandQuery.isError || !brandQuery.data) {
    return (
      <div className="text-head-sm rounded-2xl border border-red-200 bg-red-50 p-5 text-red-800 dark:border-red-900/50 dark:bg-red-950/20 dark:text-red-300">
        {getApiErrorMessage(
          brandQuery.error,
          "Brand parent could not be loaded.",
        )}
      </div>
    );
  }

  const brand = brandQuery.data as BrandParent;
  const variants = brand.variants ?? [];
  const shopSlugValue =
    shopSlugDraft === null ? (brand.shop_slug ?? "") : shopSlugDraft;

  const saveShopSlug = async () => {
    const next = shopSlugValue.trim();
    if (!next) {
      toast.error("Enter a shop slug (letters or digits).");
      return;
    }
    setSavingSlug(true);
    try {
      await apiClient.updateCanonicalBrand(brand._id, { shop_slug: next });
      toast.success("Shop slug saved.");
      setShopSlugDraft(null);
      await queryClient.invalidateQueries({
        queryKey: ["brand", "parent", brandId],
      });
    } catch (error) {
      toast.error(getApiErrorMessage(error, "Could not save shop slug."));
    } finally {
      setSavingSlug(false);
    }
  };

  return (
    <div>
      <PageBreadcrumb
        pageTitle={brand.brand_name}
        items={[
          { label: "Brands Management", href: "/brands" },
          { label: "No-offer brands", href: "/brands/parents" },
          { label: brand.brand_name },
        ]}
      />
      <OffersManagementTabs />

      <div className="mt-6 grid gap-6 lg:grid-cols-[1.2fr_1fr]">
        <section className="space-y-4 rounded-2xl border border-gray-200 bg-white p-5 dark:border-gray-800 dark:bg-white/[0.03]">
          <div>
            <h1 className="text-head-md font-semibold text-gray-900 dark:text-white">
              {brand.brand_name}
            </h1>
            <p className="text-head-md-desc mt-1 text-gray-600 dark:text-gray-400">
              Brand parent · brand slug `{brand.brand_slug}`
              {brand.default_country ? ` · ${brand.default_country}` : ""}
              {brand.shop_visible ? " · Visible shop" : ""}
            </p>
          </div>

          <div className="space-y-2 rounded-xl border border-gray-100 p-4 dark:border-gray-800">
            <h2 className="text-head-sm font-medium text-gray-900 dark:text-white">
              Shop slug
            </h2>
            <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
              Public catalog path segment. Auto-generated brand slugs are now
              kebab-case; edit here to fix underscore leftovers. Uniqueness is
              enforced by the API.
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-head-sm block min-w-[16rem] flex-1 font-medium text-gray-800 dark:text-gray-300">
                slug
                <input
                  value={shopSlugValue}
                  disabled={!canEditShop || savingSlug}
                  onChange={(event) => setShopSlugDraft(event.target.value)}
                  className="text-head-sm mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-900 disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                  placeholder="baby-deep-sleep"
                />
              </label>
              {canEditShop ? (
                <Button
                  type="button"
                  disabled={savingSlug}
                  onClick={() => void saveShopSlug()}
                >
                  {savingSlug ? "Saving…" : "Save slug"}
                </Button>
              ) : null}
            </div>
          </div>

          <div>
            <h2 className="text-head-sm font-medium text-gray-900 dark:text-white">
              Attached integrations ({variants.length})
            </h2>
            {variants.length === 0 ? (
              <p className="text-head-sm mt-2 text-gray-600 dark:text-gray-400">
                No offer yet — this Brand was created with Create Brand only (or
                as a catalog shop draft). Attach a tracking URL to list it under
                Brands.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-gray-100 dark:divide-gray-800">
                {variants.map((variant) => (
                  <li
                    key={variant._id}
                    className="text-head-sm flex flex-wrap items-center justify-between gap-2 py-3"
                  >
                    <div>
                      <Link
                        href={`/brands/${variant._id}`}
                        className="text-brand-700 dark:text-brand-400 font-medium hover:underline"
                      >
                        {variant.offer_name_display ||
                          variant.offer_name ||
                          variant._id}
                      </Link>
                      <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
                        {[variant.source, variant.countries, variant.status]
                          .filter(Boolean)
                          .join(" · ")}
                        {variant.disabled ? " · hidden" : " · live"}
                      </p>
                    </div>
                    {(() => {
                      const safeTrackingLink = safeHttpUrl(
                        variant.tracking_link,
                      );
                      if (!safeTrackingLink) {
                        return variant.tracking_link ? (
                          <span className="text-head-sm-desc max-w-xs truncate text-gray-600 dark:text-gray-400">
                            {variant.tracking_link}
                          </span>
                        ) : null;
                      }
                      return (
                        <a
                          href={safeTrackingLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-head-sm-desc max-w-xs truncate text-gray-600 hover:underline dark:text-gray-400"
                        >
                          {variant.tracking_link}
                        </a>
                      );
                    })()}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <AttachTrackingUrlPanel
          brandId={brand._id}
          defaultCountry={brand.default_country}
        />
      </div>
    </div>
  );
}
