"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import OffersManagementTabs from "@/components/offer/OffersManagementTabs";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

export default function BrandParentsListClient() {
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [withoutOfferOnly, setWithoutOfferOnly] = useState(true);

  const brandsQuery = useQuery({
    queryKey: ["brand", "parents", submittedSearch, withoutOfferOnly],
    queryFn: () =>
      apiClient.listCanonicalBrands({
        page: 1,
        limit: 100,
        search: submittedSearch || undefined,
        without_offer: withoutOfferOnly ? true : undefined,
      }),
  });

  return (
    <div>
      <PageBreadcrumb
        pageTitle="Brand parents"
        items={[
          { label: "Brands Management", href: "/brands" },
          { label: "Brand parents" },
        ]}
      />
      <OffersManagementTabs />

      <div className="mt-6 space-y-4 rounded-2xl border border-gray-200 bg-white p-5 dark:border-gray-800 dark:bg-white/[0.03]">
        <p className="text-head-sm text-gray-600 dark:text-gray-400">
          Brands created with Create Brand only (or catalog shop drafts) have no
          Offer row, so they never appear under Brands. Open a parent to attach
          a tracking URL or edit the shop slug.{" "}
          <Link
            href="/brands/bulk-attach-tracking"
            className="text-brand-700 dark:text-brand-400 hover:underline"
          >
            Bulk attach Impact CSV
          </Link>
        </p>

        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            setSubmittedSearch(search.trim());
          }}
        >
          <label className="text-head-sm block font-medium text-gray-800 dark:text-gray-300">
            Search name
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="text-head-sm mt-1.5 block w-64 rounded-lg border border-gray-300 bg-white px-3 py-2 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
              placeholder="Exact or partial brand name"
            />
          </label>
          <label className="text-head-sm flex items-center gap-2 text-gray-800 dark:text-gray-300">
            <input
              type="checkbox"
              checked={withoutOfferOnly}
              onChange={(event) => setWithoutOfferOnly(event.target.checked)}
            />
            No offer only
          </label>
          <button
            type="submit"
            className="text-head-sm bg-brand-500 hover:bg-brand-600 rounded-lg px-4 py-2 font-medium text-white"
          >
            Search
          </button>
        </form>

        {brandsQuery.isLoading ? (
          <p className="text-head-sm text-gray-600">Loading…</p>
        ) : brandsQuery.isError ? (
          <p className="text-head-sm text-red-600">
            {getApiErrorMessage(brandsQuery.error, "Could not load brands.")}
          </p>
        ) : (brandsQuery.data?.data.length ?? 0) === 0 ? (
          <p className="text-head-sm text-gray-600 dark:text-gray-400">
            No brand parents match this filter.
          </p>
        ) : (
          <div className={ADMIN_TABLE_SCROLL_CLASS}>
            <table className="text-head-sm min-w-full text-left">
              <thead className="text-head-sm-desc text-gray-600 uppercase dark:text-gray-400">
                <tr>
                  <th className="px-3 py-2">Brand</th>
                  <th className="px-3 py-2">Brand slug</th>
                  <th className="px-3 py-2">Shop slug</th>
                  <th className="px-3 py-2">Default country</th>
                  <th className="px-3 py-2">Offers</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {brandsQuery.data?.data.map((brand) => (
                  <tr key={brand._id}>
                    <td className="px-3 py-3 font-medium text-gray-900 dark:text-white/90">
                      {brand.brand_name}
                    </td>
                    <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                      {brand.brand_slug}
                    </td>
                    <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                      {brand.shop_slug || "—"}
                    </td>
                    <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                      {brand.default_country || "—"}
                    </td>
                    <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                      {brand.variants?.length ?? 0}
                    </td>
                    <td className="px-3 py-3 text-right">
                      <Link
                        href={`/brands/parent/${brand._id}`}
                        className="text-brand-700 dark:text-brand-400 hover:underline"
                      >
                        Open / attach
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
