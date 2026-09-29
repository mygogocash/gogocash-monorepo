"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import RowActionsMenu from "@/components/ui/table/RowActionsMenu";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import React, { useState } from "react";
import { TablePagination } from "@/components/common/TablePagination";
import NoData from "@/components/common/NoData";
import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import { OffersQuery } from "@/types/api";
import Form from "./FormCategory";
import { fetcher } from "@/lib/axios/client";
import { useQuery } from "@tanstack/react-query";
import { pathImage } from "@/utils/helper";
import { CategoryRequestForm, ResCategoryList } from "@/types/category";
import { usePermissions } from "@/hooks/usePermissions";

export default function CategoryTable() {
  const cardList = useAdminCardList();
  const { canMutateGlobal } = usePermissions();
  const mayMutateGlobal = canMutateGlobal ?? true;
  const [openModal, setOpenModal] = useState<ResCategoryList | boolean>(false);
  const [isLoading, setIsLoading] = useState(false);
  const [form, setForm] = useState<CategoryRequestForm>({
    image: null,
    banner: null,
  });

  const [query, setQuery] = useState<OffersQuery>({
    search: "",
    limit: 10,
    page: 1,
  });

  const {
    data: categoryData,
    refetch,
    isLoading: isLoadingCategory,
  } = useQuery<ResCategoryList[]>({
    queryKey: ["getCategory", query.search ?? ""],
    queryFn: () => fetcher(categoryListPath(query.search)),
  });

  // The category list endpoint takes only `search` and returns every match,
  // so the table pages the rows it already holds.
  const total = categoryData?.length ?? 0;
  const limit = query.limit ?? 10;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(query.page ?? 1, totalPages);
  const pageStart = (page - 1) * limit;
  const pageRows = categoryData?.slice(pageStart, pageStart + limit);
  // Handle search
  const handleSearch = (searchValue: string) => {
    const newQuery = { ...query, search: searchValue, page: 1 };
    setQuery(newQuery);
  };

  const openCategoryQuickView = (offer: ResCategoryList) => {
    setOpenModal(offer);
    setForm({ image: null, banner: null });
  };

  return (
    <div className="rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      {/* Header */}
      <Form
        fetchOffers={refetch}
        openModal={openModal}
        setOpenModal={setOpenModal}
        form={form}
        setForm={setForm}
        isLoading={isLoading}
        setIsLoading={setIsLoading}
      />
      <div className="flex items-center justify-between px-6 py-5">
        <div>
          <h3 className="text-base font-medium text-gray-800 dark:text-white/90">
            Categories
          </h3>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            Total: {categoryData?.length} categories
          </p>
          {!mayMutateGlobal ? (
            <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
              Country teams cannot change worldwide categories.
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-4">
          <input
            type="text"
            placeholder="Search"
            onChange={(e) => handleSearch(e.target.value)}
            className="focus:ring-brand-500/20 dark:focus:ring-brand-400/30 h-11 w-full rounded-lg border border-gray-200 bg-transparent px-5 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:ring-3 focus:outline-hidden xl:w-[300px] dark:border-gray-600 dark:bg-white/[0.03] dark:text-white dark:placeholder:text-gray-400"
          />
        </div>
      </div>

      {/* Content */}
      <div className="border-t border-gray-100 p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.02]">
        {isLoadingCategory ? (
          <div className="flex items-center justify-center py-8">
            <div className="border-t-brand-500 dark:border-t-brand-400 h-8 w-8 animate-spin rounded-full border-2 border-gray-200 dark:border-gray-800"></div>
            <span className="ml-2 text-sm text-gray-600 dark:text-gray-400">
              Loading...
            </span>
          </div>
        ) : (
          <>
            {cardList && (categoryData?.length ?? 0) > 0 ? (
              <div className="flex flex-col gap-3">
                {pageRows?.map((offer) => (
                  <AdminListCard
                    key={offer._id}
                    title={offer.name}
                    onClick={
                      mayMutateGlobal
                        ? () => openCategoryQuickView(offer)
                        : undefined
                    }
                    facts={[
                      {
                        label: "Banner",
                        value: offer.banner ? "Uploaded" : "—",
                      },
                    ]}
                    actions={
                      mayMutateGlobal ? (
                        <RowActionsMenu
                          actions={[
                            {
                              key: "edit",
                              label: "Edit",
                              onSelect: () => openCategoryQuickView(offer),
                            },
                          ]}
                        />
                      ) : undefined
                    }
                  />
                ))}
              </div>
            ) : null}
            {/* Brands table */}
            {!cardList ? (
              <div className={ADMIN_TABLE_SCROLL_CLASS}>
                <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                  <thead className="bg-gray-50 dark:bg-white/[0.02]">
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        #
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        Category
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                        Banner
                      </th>
                      {mayMutateGlobal ? (
                        <th className="px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                          Actions
                        </th>
                      ) : null}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200 bg-white dark:divide-gray-700 dark:bg-gray-900">
                    {pageRows?.map((offer, index) => (
                      <tr
                        key={offer._id}
                        title={
                          mayMutateGlobal
                            ? "Click row for quick view"
                            : undefined
                        }
                        className={
                          mayMutateGlobal
                            ? "cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800"
                            : "hover:bg-gray-50 dark:hover:bg-gray-800"
                        }
                        onClick={
                          mayMutateGlobal
                            ? () => openCategoryQuickView(offer)
                            : undefined
                        }
                      >
                        <td className="px-6 py-4 whitespace-nowrap">
                          {pageStart + index + 1}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="flex items-center">
                            <div className="h-12 w-12 flex-shrink-0">
                              {offer.image ? (
                                <RemoteOrBlobImage
                                  className="h-12 w-12 rounded-lg object-cover"
                                  src={pathImage(offer.image)}
                                  alt={offer.name}
                                  width={48}
                                  height={48}
                                />
                              ) : (
                                <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-gray-300 dark:bg-gray-600">
                                  <span className="text-xs font-medium text-gray-700 dark:text-gray-200">
                                    {offer.name.charAt(0).toUpperCase()}
                                  </span>
                                </div>
                              )}
                            </div>
                            <div className="ml-4">
                              <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                                {offer.name}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          {offer.banner ? (
                            <RemoteOrBlobImage
                              className="h-14 w-36 rounded-lg border border-gray-200 object-cover dark:border-gray-600"
                              src={pathImage(offer.banner, "banner")}
                              alt={`${offer.name} banner`}
                              width={144}
                              height={56}
                            />
                          ) : (
                            <span className="text-sm text-gray-400 dark:text-gray-500">
                              —
                            </span>
                          )}
                        </td>
                        {mayMutateGlobal ? (
                          <td className="relative px-6 py-4 text-sm font-medium whitespace-nowrap">
                            <RowActionsMenu
                              actions={[
                                {
                                  key: "edit",
                                  label: "Edit",
                                  onSelect: () => openCategoryQuickView(offer),
                                },
                              ]}
                            />
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {categoryData?.length === 0 && !isLoadingCategory && (
              <NoData>No categories found</NoData>
            )}

            <TablePagination
              page={page}
              totalPages={totalPages}
              firstShown={total === 0 ? 0 : pageStart + 1}
              lastShown={Math.min(pageStart + limit, total)}
              total={total}
              noun="categories"
              onPageChange={(next) => setQuery((q) => ({ ...q, page: next }))}
            />
          </>
        )}
      </div>
    </div>
  );
}

/** Category list URL; `search` is user input, so it is URL-encoded. */
function categoryListPath(search?: string): string {
  return search
    ? `/offer/admin/category/list?search=${encodeURIComponent(search)}`
    : "/offer/admin/category/list";
}
