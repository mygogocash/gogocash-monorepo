"use client";

import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo, useState } from "react";

import Badge from "@/components/ui/badge/Badge";
import { ControlButton } from "@/components/ui/control/Control";
import { usePermissions } from "@/hooks/usePermissions";
import apiClient from "@/lib/api";
import { formatDateTime } from "@/lib/dateFormat";

import CustomerInboxThreadView from "./CustomerInboxThreadView";
import {
  CHANNEL_LABELS,
  CUSTOMER_INBOX_LIST_POLL_MS,
  CUSTOMER_INBOX_PAGE_SIZE,
  INBOX_FILTERS,
  customerInboxKeys,
  describeInboxError,
  filterQuery,
  hasUnreadActivity,
  mergeInboxHead,
  threadMemberLabel,
  threadStatusBadge,
  type InboxFilterId,
} from "./customerInboxModel";

/**
 * Customer Inbox: LINE OA, Messenger and in-app threads in one list (plan
 * 2026-09-27 §11). Filters map to the paged API (`paged=1`), the list polls
 * every 15s and the open thread every 5s, both only while the tab is visible.
 * The list poll re-reads the first page only, however many pages are loaded
 * (`mergeInboxHead`).
 */
export default function CustomerInboxPanel() {
  const { can } = usePermissions();
  const canManage = can("inbox:manage");
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<InboxFilterId>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const listQuery = useInfiniteQuery({
    queryKey: customerInboxKeys.list(filter),
    queryFn: async ({ pageParam }) => {
      const page = await apiClient.listCustomerInboxThreads({
        ...filterQuery(filter),
        cursor: pageParam,
        limit: CUSTOMER_INBOX_PAGE_SIZE,
      });
      // A full load's first page is also the newest head the poll starts from.
      if (pageParam === undefined) {
        queryClient.setQueryData(customerInboxKeys.listHead(filter), page);
      }
      return page;
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    // No refetchInterval here: refetching an infinite query re-reads every
    // loaded page (17 calls with 500 threads loaded). The head query polls.
    refetchOnMount: true,
    refetchOnWindowFocus: true,
    staleTime: 0,
  });

  const headQuery = useQuery({
    queryKey: customerInboxKeys.listHead(filter),
    queryFn: () =>
      apiClient.listCustomerInboxThreads({
        ...filterQuery(filter),
        cursor: undefined,
        limit: CUSTOMER_INBOX_PAGE_SIZE,
      }),
    // Seeded by the full load above, so it starts fresh and only polls. It
    // keeps polling after a failed full reload (the loaded rows stay).
    enabled: listQuery.data !== undefined,
    refetchInterval: CUSTOMER_INBOX_LIST_POLL_MS,
    refetchIntervalInBackground: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    staleTime: CUSTOMER_INBOX_LIST_POLL_MS,
  });

  const pages = listQuery.data?.pages;
  const head = headQuery.data;
  const threads = useMemo(
    () => (pages ? mergeInboxHead(head, pages) : []),
    [head, pages],
  );
  // Only a first-load failure replaces the list; a failed poll or "load more"
  // keeps what is already on screen and says so.
  const listError = listQuery.isLoadingError
    ? describeInboxError(listQuery.error, "list")
    : null;
  // Live updates come from the head poll. A failed full reload (focus or
  // mount) stays in error until the next focus, so it only counts while it is
  // newer than the last successful head poll.
  const livePaused =
    headQuery.isRefetchError ||
    (listQuery.isRefetchError &&
      listQuery.errorUpdatedAt > headQuery.dataUpdatedAt);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(16rem,22rem)_1fr]">
      <div className="flex min-w-0 flex-col gap-3 rounded-2xl border border-gray-200 bg-white p-3 dark:border-gray-800 dark:bg-white/[0.03]">
        <div
          role="group"
          aria-label="Filter threads"
          className="flex flex-wrap gap-2"
        >
          {INBOX_FILTERS.map((entry) => (
            <ControlButton
              key={entry.id}
              size="S"
              role={filter === entry.id ? "primary" : "secondary"}
              aria-pressed={filter === entry.id}
              onClick={() => setFilter(entry.id)}
            >
              {entry.label}
            </ControlButton>
          ))}
        </div>

        {listQuery.isPending ? (
          <p
            className="text-head-sm text-gray-600 dark:text-gray-400"
            aria-busy="true"
          >
            Loading threads…
          </p>
        ) : listError ? (
          <div role="alert" className="space-y-2">
            <p className="text-head-sm font-medium text-red-600 dark:text-red-300">
              {listError.title}
            </p>
            <p className="text-head-sm-desc text-red-600 dark:text-red-300">
              {listError.detail}
            </p>
            <ControlButton
              size="S"
              role="secondary"
              onClick={() => void listQuery.refetch()}
            >
              Try again
            </ControlButton>
          </div>
        ) : threads.length === 0 ? (
          <p className="text-head-sm text-gray-600 dark:text-gray-400">
            {filter === "all"
              ? "No threads yet."
              : "No threads match this filter."}
          </p>
        ) : (
          <ul
            className="divide-y divide-gray-100 dark:divide-gray-800"
            aria-label="Threads"
          >
            {threads.map((thread) => {
              const status = threadStatusBadge(thread.status);
              const unread = hasUnreadActivity(thread);
              const selected = thread.id === selectedId;
              return (
                <li key={thread.id}>
                  <button
                    type="button"
                    aria-current={selected ? "true" : undefined}
                    onClick={() => setSelectedId(thread.id)}
                    className={
                      selected
                        ? "w-full rounded-lg bg-gray-50 px-3 py-2 text-left hover:bg-gray-50 dark:bg-white/[0.02] dark:hover:bg-white/[0.04]"
                        : "w-full rounded-lg px-3 py-2 text-left hover:bg-gray-50 dark:hover:bg-white/[0.04]"
                    }
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-head-sm font-medium text-gray-900 dark:text-white">
                        {CHANNEL_LABELS[thread.channel] ?? thread.channel}
                        {unread ? (
                          <span className="text-brand-500 dark:text-brand-400">
                            {" · Unread"}
                          </span>
                        ) : null}
                      </span>
                      <Badge size="sm" color={status.color}>
                        {status.label}
                      </Badge>
                    </span>
                    <span className="text-head-sm-desc block truncate text-gray-600 dark:text-gray-400">
                      {threadMemberLabel(thread)} ·{" "}
                      {formatDateTime(
                        thread.lastMessageAt ?? thread.lastInboundAt,
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {livePaused ? (
          <p className="text-head-sm-desc text-amber-700 dark:text-amber-600">
            Live updates paused: the last refresh failed. It retries
            automatically.
          </p>
        ) : null}

        {listQuery.isFetchNextPageError ? (
          <p
            role="alert"
            className="text-head-sm-desc text-red-600 dark:text-red-300"
          >
            Couldn&apos;t load more threads.{" "}
            {describeInboxError(listQuery.error, "list").detail}
          </p>
        ) : null}

        {listQuery.hasNextPage ? (
          <ControlButton
            size="S"
            role="ghost"
            disabled={listQuery.isFetchingNextPage}
            onClick={() => void listQuery.fetchNextPage()}
          >
            {listQuery.isFetchingNextPage ? "Loading…" : "Load more threads"}
          </ControlButton>
        ) : null}
      </div>

      <div className="min-w-0 rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]">
        {selectedId ? (
          <CustomerInboxThreadView
            key={selectedId}
            threadId={selectedId}
            canManage={canManage}
          />
        ) : (
          <p className="text-head-sm text-gray-600 dark:text-gray-400">
            Select a thread.
          </p>
        )}
      </div>
    </div>
  );
}
