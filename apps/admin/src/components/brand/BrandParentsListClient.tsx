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
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Brands created with Create Brand only (or catalog shop drafts) have no
          Offer row, so they never appear under Brands. Open a parent to attach
          a tracking URL.{" "}
          <Link
            href="/brands/bulk-attach-tracking"
            className="text-brand-600 hover:underline dark:text-brand-400"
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
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
            Search name
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="mt-1.5 block w-64 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-900 dark:text-white"
              placeholder="Exact or partial brand name"
            />
          </label>
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
            <input
              type="checkbox"
              checked={withoutOfferOnly}
              onChange={(event) => setWithoutOfferOnly(event.target.checked)}
            />
            No offer only
          </label>
          <button
            type="submit"
            className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-medium text-white hover:bg-brand-600"
          >
            Search
          </button>
        </form>

        {brandsQuery.isLoading ? (
          <p className="text-sm text-gray-500">Loading…</p>
        ) : brandsQuery.isError ? (
          <p className="text-sm text-red-600">
            {getApiErrorMessage(brandsQuery.error, "Could not load brands.")}
          </p>
        ) : (brandsQuery.data?.data.length ?? 0) === 0 ? (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            No brand parents match this filter.
          </p>
        ) : (
          <div className={ADMIN_TABLE_SCROLL_CLASS}>
            <table className="min-w-full text-left text-sm">
              <thead className="text-xs text-gray-500 uppercase dark:text-gray-400">
                <tr>
                  <th className="px-3 py-2">Brand</th>
                  <th className="px-3 py-2">Slug</th>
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
                      {brand.default_country || "—"}
                    </td>
                    <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                      {brand.variants?.length ?? 0}
                    </td>
                    <td className="px-3 py-3 text-right">
                      <Link
                        href={`/brands/parent/${brand._id}`}
                        className="text-brand-600 hover:underline dark:text-brand-400"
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
