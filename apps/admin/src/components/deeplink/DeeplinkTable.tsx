"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import { useQuery } from "@tanstack/react-query";
import React, { useEffect, useState } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Modal } from "@/components/ui/modal";
import Button from "@/components/ui/button/Button";
import NoData from "@/components/common/NoData";
import { AdminPaginationBar } from "@/components/common/AdminPaginationBar";
import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import { getTrackingLinks } from "@/lib/api/adminModulesApi";
import { formatDateTime } from "@/lib/dateFormat";
import { trackingLinkSourceLabel } from "@/lib/trackingLinkSource";
import type { TrackingLinkRow } from "@/types/adminModules";

const PAGE_SIZE = 20;

export default function DeeplinkTable() {
  const cardList = useAdminCardList();
  const [page, setPage] = useState(1);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [detailRow, setDetailRow] = useState<TrackingLinkRow | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
      setPage(1);
    }, 400);
    return () => clearTimeout(t);
  }, [searchQuery]);

  const linksQ = useQuery({
    queryKey: ["admin", "tracking-links", page, debouncedSearch],
    queryFn: () =>
      getTrackingLinks({ page, limit: PAGE_SIZE, search: debouncedSearch }),
  });
  const rows = linksQ.data?.data ?? [];

  return (
    <div className="min-w-0 overflow-hidden rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="flex flex-col gap-4 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6 sm:py-5">
        <div className="min-w-0">
          <h3 className="truncate text-base font-medium text-gray-800 dark:text-white/90">
            Tracking link records
          </h3>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            Total: {linksQ.data?.total ?? "—"}
          </p>
        </div>
        <div className="min-w-0 sm:max-w-xs">
          <input
            type="search"
            placeholder="Search by User ID, email, or source..."
            aria-label="Search tracking links"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="focus:border-brand-300 focus:ring-brand-500/20 dark:focus:ring-brand-400/30 h-11 w-full rounded-lg border border-gray-200 bg-transparent px-4 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:ring-3 focus:outline-none dark:border-gray-600 dark:bg-gray-800 dark:text-white dark:placeholder:text-gray-400"
          />
        </div>
      </div>
      {linksQ.isLoading ? (
        <AdminTableSkeleton rows={5} />
      ) : linksQ.isError ? (
        <AdminQueryError
          title="Could not load tracking links"
          onRetry={() => void linksQ.refetch()}
        />
      ) : rows.length === 0 ? (
        <NoData>
          {debouncedSearch
            ? "No tracking links match your search."
            : "No tracking links yet."}
        </NoData>
      ) : cardList ? (
        <div className="flex flex-col gap-3 p-4">
          {rows.map((d) => (
            <AdminListCard
              key={d.id}
              title={d.offerName || `Offer ${d.offerId ?? "—"}`}
              subtitle={d.email}
              facts={[
                { label: "User ID", value: d.userId },
                { label: "Source", value: trackingLinkSourceLabel(d.source) },
                { label: "Tracking link", value: d.deeplink },
              ]}
              onClick={() => setDetailRow(d)}
            />
          ))}
        </div>
      ) : (
        <div
          className={`${ADMIN_TABLE_SCROLL_CLASS} border-t border-gray-100 dark:border-gray-700 dark:bg-white/[0.02]`}
        >
          <Table className="min-w-[820px]">
            <TableHeader className="border-gray-100 dark:border-gray-800">
              <TableRow>
                <TableCell
                  isHeader
                  className="text-theme-xs py-3 text-center font-medium text-gray-500 dark:text-gray-400"
                >
                  USER ID
                </TableCell>
                <TableCell
                  isHeader
                  className="text-theme-xs py-3 text-center font-medium text-gray-500 dark:text-gray-400"
                >
                  EMAIL
                </TableCell>
                <TableCell
                  isHeader
                  className="text-theme-xs py-3 text-center font-medium text-gray-500 dark:text-gray-400"
                >
                  Source
                </TableCell>
                <TableCell
                  isHeader
                  className="text-theme-xs py-3 text-center font-medium text-gray-500 dark:text-gray-400"
                >
                  Offer / shop / brand
                </TableCell>
                <TableCell
                  isHeader
                  className="text-theme-xs py-3 text-center font-medium text-gray-500 dark:text-gray-400"
                >
                  Tracking link
                </TableCell>
                <TableCell
                  isHeader
                  className="text-theme-xs py-3 text-center font-medium text-gray-500 dark:text-gray-400"
                >
                  Click
                </TableCell>
                <TableCell
                  isHeader
                  className="text-theme-xs py-3 text-center font-medium text-gray-500 dark:text-gray-400"
                >
                  Create Date
                </TableCell>
                <TableCell
                  isHeader
                  className="text-theme-xs py-3 text-center font-medium text-gray-500 dark:text-gray-400"
                >
                  Update Date
                </TableCell>
              </TableRow>
            </TableHeader>
            <TableBody className="divide-y divide-gray-100 dark:divide-gray-800">
              {rows.map((d) => (
                <TableRow
                  key={d.id}
                  title="Click row for quick view"
                  className="cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800/80"
                  onClick={() => setDetailRow(d)}
                >
                  <TableCell className="text-theme-sm py-3 text-center font-mono whitespace-nowrap text-gray-800 dark:text-white/90">
                    <span
                      className="inline-block max-w-full truncate px-1 sm:max-w-[180px]"
                      title={d.userId}
                    >
                      {d.userId}
                    </span>
                  </TableCell>
                  <TableCell className="text-theme-sm py-3 text-center whitespace-nowrap text-gray-600 dark:text-gray-300">
                    <span
                      className="inline-block max-w-full truncate px-1 sm:max-w-none"
                      title={d.email}
                    >
                      {d.email}
                    </span>
                  </TableCell>
                  <TableCell className="text-theme-sm py-3 text-center whitespace-nowrap text-gray-600 dark:text-gray-300">
                    <span className="text-theme-xs inline-flex rounded-full bg-gray-100 px-2 py-0.5 font-medium text-gray-700 dark:bg-gray-800 dark:text-gray-200">
                      {trackingLinkSourceLabel(d.source)}
                    </span>
                  </TableCell>
                  <TableCell className="text-theme-sm py-3 text-center whitespace-nowrap text-gray-600 dark:text-gray-300">
                    {d.offerName}
                  </TableCell>
                  <TableCell className="text-theme-sm py-3 text-center text-gray-600 dark:text-gray-300">
                    <a
                      href={d.deeplink}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(ev) => ev.stopPropagation()}
                      className="text-brand-600 dark:text-brand-400 inline-block max-w-full truncate px-1 hover:underline sm:max-w-[220px]"
                      title={d.deeplink}
                    >
                      {d.deeplink}
                    </a>
                  </TableCell>
                  <TableCell className="text-theme-sm py-3 text-center font-medium whitespace-nowrap text-gray-800 dark:text-gray-200">
                    {d.clicks}
                  </TableCell>
                  <TableCell className="text-theme-sm py-3 text-center whitespace-nowrap text-gray-600 dark:text-gray-300">
                    {formatDateTime(d.createDate)}
                  </TableCell>
                  <TableCell className="text-theme-sm py-3 text-center whitespace-nowrap text-gray-600 dark:text-gray-300">
                    {formatDateTime(d.updateDate)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {linksQ.data && linksQ.data.totalPages > 1 && (
        <AdminPaginationBar
          page={linksQ.data.page}
          totalPages={linksQ.data.totalPages}
          total={linksQ.data.total}
          limit={linksQ.data.limit}
          onPageChange={(p) => setPage(p)}
        />
      )}

      <Modal
        isOpen={detailRow != null}
        onClose={() => setDetailRow(null)}
        className="max-h-[90vh] overflow-y-auto"
      >
        {detailRow && (
          <div className="p-2 sm:p-4">
            <h4 className="text-lg font-semibold text-gray-900 dark:text-white">
              Tracking link record
            </h4>
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              Read-only view of this tracking link.
            </p>
            <dl className="mt-4 space-y-3 text-sm">
              <div>
                <dt className="font-medium text-gray-500 dark:text-gray-400">
                  User ID
                </dt>
                <dd className="mt-0.5 font-mono break-all text-gray-900 dark:text-gray-100">
                  {detailRow.userId}
                </dd>
              </div>
              <div>
                <dt className="font-medium text-gray-500 dark:text-gray-400">
                  Email
                </dt>
                <dd className="mt-0.5 break-all text-gray-900 dark:text-gray-100">
                  {detailRow.email}
                </dd>
              </div>
              <div>
                <dt className="font-medium text-gray-500 dark:text-gray-400">
                  Source
                </dt>
                <dd className="mt-0.5 text-gray-900 dark:text-gray-100">
                  {trackingLinkSourceLabel(detailRow.source)}
                </dd>
              </div>
              <div>
                <dt className="font-medium text-gray-500 dark:text-gray-400">
                  Offer / shop / brand
                </dt>
                <dd className="mt-0.5 text-gray-900 dark:text-gray-100">
                  {detailRow.offerName}
                </dd>
              </div>
              <div>
                <dt className="font-medium text-gray-500 dark:text-gray-400">
                  Tracking link
                </dt>
                <dd className="mt-0.5 break-all">
                  <a
                    href={detailRow.deeplink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-brand-600 dark:text-brand-400 hover:underline"
                  >
                    {detailRow.deeplink}
                  </a>
                </dd>
              </div>
              <div>
                <dt className="font-medium text-gray-500 dark:text-gray-400">
                  Clicks
                </dt>
                <dd className="mt-0.5 text-gray-900 tabular-nums dark:text-gray-100">
                  {detailRow.clicks}
                </dd>
              </div>
              <div>
                <dt className="font-medium text-gray-500 dark:text-gray-400">
                  Create / update
                </dt>
                <dd className="mt-0.5 text-gray-900 dark:text-gray-100">
                  {formatDateTime(detailRow.createDate)} ·{" "}
                  {formatDateTime(detailRow.updateDate)}
                </dd>
              </div>
            </dl>
            <div className="mt-6 flex justify-end">
              <Button
                size="sm"
                variant="outline"
                type="button"
                onClick={() => setDetailRow(null)}
              >
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
