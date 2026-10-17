"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";

import AttachTrackingUrlPanel from "@/components/brand/AttachTrackingUrlPanel";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import OffersManagementTabs from "@/components/offer/OffersManagementTabs";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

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
      <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/20 dark:text-red-200">
        {getApiErrorMessage(
          brandQuery.error,
          "Brand parent could not be loaded.",
        )}
      </div>
    );
  }

  const brand = brandQuery.data as BrandParent;
  const variants = brand.variants ?? [];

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
            <h1 className="text-lg font-semibold text-gray-900 dark:text-white">
              {brand.brand_name}
            </h1>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              Brand parent · slug `{brand.brand_slug}`
              {brand.default_country ? ` · ${brand.default_country}` : ""}
              {brand.shop_slug ? ` · shop /${brand.shop_slug}` : ""}
            </p>
          </div>

          <div>
            <h2 className="text-sm font-medium text-gray-900 dark:text-white">
              Attached integrations ({variants.length})
            </h2>
            {variants.length === 0 ? (
              <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                No offer yet — this Brand was created with Create Brand only (or
                as a catalog shop draft). Attach a tracking URL to list it under
                Brands.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-gray-100 dark:divide-gray-800">
                {variants.map((variant) => (
                  <li
                    key={variant._id}
                    className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
                  >
                    <div>
                      <Link
                        href={`/brands/${variant._id}`}
                        className="font-medium text-brand-600 hover:underline dark:text-brand-400"
                      >
                        {variant.offer_name_display ||
                          variant.offer_name ||
                          variant._id}
                      </Link>
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        {[variant.source, variant.countries, variant.status]
                          .filter(Boolean)
                          .join(" · ")}
                        {variant.disabled ? " · hidden" : " · live"}
                      </p>
                    </div>
                    {variant.tracking_link ? (
                      <a
                        href={variant.tracking_link}
                        target="_blank"
                        rel="noreferrer"
                        className="max-w-xs truncate text-xs text-gray-500 hover:underline dark:text-gray-400"
                      >
                        {variant.tracking_link}
                      </a>
                    ) : null}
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
