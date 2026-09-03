"use client";

import Link from "next/link";
import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AdminNotificationInboxResponse,
  AdminNotificationItem,
  AdminNotificationKind,
} from "@gogocash/contracts";

import NoData from "@/components/common/NoData";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  ADMIN_NOTIFICATIONS_POLL_MS,
  ADMIN_NOTIFICATIONS_QUERY_KEY,
  applyOptimisticRead,
  fetchAdminNotifications,
  formatUnreadBadge,
  markAdminNotificationsRead,
  markAllAdminNotificationsRead,
  partitionByKind,
} from "@/lib/query/adminNotificationQueries";
import { Dropdown } from "../ui/dropdown/Dropdown";
import { DropdownItem } from "../ui/dropdown/DropdownItem";

type NotificationInboxFilter = "unread" | "all";

/** Relative time from the server-supplied ISO timestamp. */
function formatRelative(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "";
  const diffMs = Math.max(0, Date.now() - parsed.getTime());
  const minutes = Math.floor(diffMs / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days} day${days === 1 ? "" : "s"} ago`;
  if (hours > 0) return `${hours} hr${hours === 1 ? "" : "s"} ago`;
  if (minutes > 0) return `${minutes} min ago`;
  return "Just now";
}

/**
 * Typed as a total map over the kinds, so adding one to the shared contract
 * fails the build here rather than rendering a row with no icon.
 */
const ICON_BY_KIND: Record<
  AdminNotificationKind,
  { wrapper: string; stroke: string; path: string }
> = {
  withdrawal_pending: {
    wrapper: "bg-amber-100 dark:bg-amber-900/30",
    stroke: "text-amber-600 dark:text-amber-400",
    path: "M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z",
  },
  offer_pending_review: {
    wrapper: "bg-brand-100 dark:bg-brand-900/40",
    stroke: "text-brand-600 dark:text-brand-400",
    path: "M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z",
  },
  // A customer asking where their cashback went — the only queue here they
  // raised themselves, and the only one whose absence they can see.
  missing_order_claim: {
    wrapper: "bg-blue-100 dark:bg-blue-900/30",
    stroke: "text-blue-600 dark:text-blue-400",
    path: "M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z",
  },
  // Frozen money: the shop is paying us, the member's share is stopped.
  conversion_on_hold: {
    wrapper: "bg-warning-100 dark:bg-warning-900/30",
    stroke: "text-warning-600 dark:text-warning-400",
    path: "M10 9v6m4-6v6m7-3a9 9 0 11-18 0 9 9 0 0118 0z",
  },
  // A member locked out of a brand until someone clears the row.
  affiliate_reservation_stuck: {
    wrapper: "bg-error-100 dark:bg-error-900/30",
    stroke: "text-error-600 dark:text-error-400",
    path: "M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z",
  },
};

function InboxRow({
  item,
  onClose,
  onMarkRead,
}: {
  item: AdminNotificationItem;
  onClose: () => void;
  onMarkRead: () => void;
}) {
  const icon = ICON_BY_KIND[item.kind];
  const when = formatRelative(item.occurredAt);

  return (
    <DropdownItem
      tag="a"
      // Server-owned route, so a change to the admin URL structure needs no
      // matching edit here.
      href={item.href}
      onItemClick={() => {
        onMarkRead();
        onClose();
      }}
      className={`flex gap-3 rounded-lg border-b border-gray-100 p-3 px-4.5 py-3 hover:bg-gray-100 dark:border-gray-800 dark:hover:bg-white/5 ${
        item.read ? "opacity-80" : ""
      }`}
    >
      <span
        className={`relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${icon.wrapper}`}
      >
        {!item.read ? (
          <span className="bg-brand-500 absolute top-0 right-0 h-2 w-2 rounded-full ring-2 ring-white dark:ring-gray-900" />
        ) : null}
        <svg
          className={`h-5 w-5 ${icon.stroke}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d={icon.path}
          />
        </svg>
      </span>
      <span className="block min-w-0 flex-1">
        <span className="text-theme-sm mb-1.5 block text-gray-700 dark:text-gray-300">
          <span className="font-medium text-gray-800 dark:text-white/90">
            {item.title}
          </span>
          <span className="text-gray-500 dark:text-gray-400"> — </span>
          <span className="font-medium text-gray-800 dark:text-white/90">
            {item.primary}
          </span>
        </span>
        <span className="text-theme-xs block text-gray-500 dark:text-gray-400">
          {item.secondary}
        </span>
        <span className="text-theme-xs mt-0.5 block text-gray-400 dark:text-gray-500">
          {when}
        </span>
      </span>
      {item.read ? (
        <span className="shrink-0 self-start rounded-md bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-gray-500 uppercase dark:bg-white/[0.02] dark:text-gray-400">
          Read
        </span>
      ) : null}
    </DropdownItem>
  );
}

/**
 * The admin notification bell, backed by `GET /admin/notifications`.
 *
 * Items are derived server-side from pending withdrawals and pending-review
 * offers, so the list cannot show work another admin has already handled. Read
 * state is SHARED across admins: pressing "Read all" clears the badge for the
 * whole team, which is the intended model for a small ops team.
 *
 * Marking read requires the API role `support`+. The frontend cannot pre-check
 * that — `lib/rbac/roles.ts` collapses API `support` and `approver` into one
 * frontend `viewer` — so the button stays enabled and a 403 is rendered inline
 * rather than being hidden behind a disabled control that lies about why.
 */
/**
 * The bell's sections, in the order an operator should meet them.
 *
 * Rendered from this list rather than hand-copied blocks: two copies was
 * tolerable, five is not, and a sixth would be copied wrong. The order puts the
 * queues where a PERSON is blocked above the catalogue work where nobody is.
 */
const INBOX_SECTIONS: readonly {
  kind: AdminNotificationKind;
  heading: string;
  emptyUnread: string;
  emptyAll: string;
}[] = [
  {
    kind: "withdrawal_pending",
    heading: "Withdrawals",
    emptyUnread: "No new withdrawal alerts.",
    emptyAll: "No withdrawals awaiting review.",
  },
  {
    kind: "missing_order_claim",
    heading: "Missing cashback claims",
    emptyUnread: "No new claims.",
    emptyAll: "No claims waiting for review.",
  },
  {
    kind: "conversion_on_hold",
    heading: "Cashback on hold",
    emptyUnread: "No new cashback on hold.",
    emptyAll: "No cashback waiting to be released.",
  },
  {
    kind: "affiliate_reservation_stuck",
    heading: "Members blocked from a brand",
    emptyUnread: "No newly blocked members.",
    emptyAll: "No members blocked from a brand.",
  },
  {
    kind: "offer_pending_review",
    heading: "Pending brand review",
    emptyUnread: "No new pending brands.",
    emptyAll: "No brands awaiting review.",
  },
];

export default function NotificationDropdown() {
  const [isOpen, setIsOpen] = useState(false);
  const [inboxFilter, setInboxFilter] =
    useState<NotificationInboxFilter>("unread");
  const [writeError, setWriteError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const queryKey = useMemo(
    () => [...ADMIN_NOTIFICATIONS_QUERY_KEY, inboxFilter],
    [inboxFilter],
  );

  const { data, isLoading, isError, error } = useQuery({
    queryKey,
    queryFn: () => fetchAdminNotifications(inboxFilter),
    refetchInterval: ADMIN_NOTIFICATIONS_POLL_MS,
    refetchOnWindowFocus: true,
    staleTime: 10_000,
  });

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ADMIN_NOTIFICATIONS_QUERY_KEY });

  const markRead = useMutation({
    mutationFn: (keys: readonly string[]) => markAdminNotificationsRead(keys),
    onMutate: (keys) => {
      setWriteError(null);
      const previous =
        queryClient.getQueryData<AdminNotificationInboxResponse>(queryKey);
      if (previous) {
        queryClient.setQueryData<AdminNotificationInboxResponse>(
          queryKey,
          applyOptimisticRead(previous, keys, inboxFilter),
        );
      }
      return { previous };
    },
    onError: (err, _keys, context) => {
      // Roll back, then say why. A silently reverted badge would look like a
      // rendering glitch rather than a permission boundary.
      if (context?.previous) {
        queryClient.setQueryData(queryKey, context.previous);
      }
      setWriteError(
        getApiErrorMessage(err, "Could not mark notifications as read."),
      );
    },
    onSuccess: () => void invalidate(),
  });

  const markAll = useMutation({
    mutationFn: () => markAllAdminNotificationsRead(),
    onMutate: () => {
      setWriteError(null);
      // Same optimistic contract as markRead above: the badge has to answer the
      // press immediately. Keys come from the snapshot rather than the rendered
      // `items`, which is derived further down and would be a stale closure.
      const previous =
        queryClient.getQueryData<AdminNotificationInboxResponse>(queryKey);
      if (previous) {
        queryClient.setQueryData<AdminNotificationInboxResponse>(
          queryKey,
          applyOptimisticRead(
            previous,
            previous.items.map((item) => item.key),
            inboxFilter,
          ),
        );
      }
      return { previous };
    },
    onError: (err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(queryKey, context.previous);
      }
      setWriteError(
        getApiErrorMessage(err, "Could not mark notifications as read."),
      );
    },
    onSuccess: () => void invalidate(),
  });

  const items = data?.items ?? [];
  const byKind = partitionByKind(items);
  const unreadCount = data?.unreadCount ?? 0;
  const badge = formatUnreadBadge(unreadCount, data?.hasMore ?? false);
  const showDot = unreadCount > 0;

  function closeDropdown() {
    setIsOpen(false);
  }

  return (
    <div className="relative">
      <button
        className="dropdown-toggle relative flex h-11 w-11 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-700 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-white"
        onClick={() => setIsOpen((open) => !open)}
        aria-label={
          unreadCount > 0
            ? `Notifications, ${badge} unread`
            : "Notifications, none unread"
        }
      >
        <span
          className={`absolute top-0.5 right-0 z-10 h-2 w-2 rounded-full bg-orange-400 ${
            !showDot ? "hidden" : "flex"
          }`}
        >
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-orange-400 opacity-75"></span>
        </span>
        <svg
          className="fill-current"
          width="20"
          height="20"
          viewBox="0 0 20 20"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M10.75 2.29248C10.75 1.87827 10.4143 1.54248 10 1.54248C9.58583 1.54248 9.25004 1.87827 9.25004 2.29248V2.83613C6.08266 3.20733 3.62504 5.9004 3.62504 9.16748V14.4591H3.33337C2.91916 14.4591 2.58337 14.7949 2.58337 15.2091C2.58337 15.6234 2.91916 15.9591 3.33337 15.9591H4.37504H15.625H16.6667C17.0809 15.9591 17.4167 15.6234 17.4167 15.2091C17.4167 14.7949 17.0809 14.4591 16.6667 14.4591H16.375V9.16748C16.375 5.9004 13.9174 3.20733 10.75 2.83613V2.29248ZM14.875 14.4591V9.16748C14.875 6.47509 12.6924 4.29248 10 4.29248C7.30765 4.29248 5.12504 6.47509 5.12504 9.16748V14.4591H14.875ZM8.00004 17.7085C8.00004 18.1228 8.33583 18.4585 8.75004 18.4585H11.25C11.6643 18.4585 12 18.1228 12 17.7085C12 17.2943 11.6643 16.9585 11.25 16.9585H8.75004C8.33583 16.9585 8.00004 17.2943 8.00004 17.7085Z"
            fill="currentColor"
          />
        </svg>
      </button>
      <Dropdown
        isOpen={isOpen}
        onClose={closeDropdown}
        className="shadow-theme-lg dark:bg-gray-dark absolute -right-[240px] mt-[17px] flex h-[480px] min-h-0 w-[350px] flex-col rounded-2xl border border-gray-200 bg-white p-3 sm:w-[361px] lg:right-0 dark:border-gray-800"
      >
        <div className="mb-3 shrink-0 border-b border-gray-100 pb-3 dark:border-gray-800">
          <div className="flex items-center justify-between gap-2">
            <h5 className="text-lg font-semibold text-gray-800 dark:text-gray-200">
              Notification
            </h5>
            <div className="flex shrink-0 items-center gap-1 sm:gap-2">
              <button
                type="button"
                onClick={() => markAll.mutate()}
                disabled={unreadCount === 0 || markAll.isPending}
                className="text-theme-xs text-brand-600 hover:bg-brand-50 dark:text-brand-400 rounded-md px-2 py-1 font-medium disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/5"
              >
                Read all
              </button>
              <button
                type="button"
                onClick={closeDropdown}
                className="dropdown-toggle text-gray-500 transition hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
                aria-label="Close notifications"
              >
                <svg
                  className="fill-current"
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path
                    fillRule="evenodd"
                    clipRule="evenodd"
                    d="M6.21967 7.28131C5.92678 6.98841 5.92678 6.51354 6.21967 6.22065C6.51256 5.92775 6.98744 5.92775 7.28033 6.22065L11.999 10.9393L16.7176 6.22078C17.0105 5.92789 17.4854 5.92788 17.7782 6.22078C18.0711 6.51367 18.0711 6.98855 17.7782 7.28144L13.0597 12L17.7782 16.7186C18.0711 17.0115 18.0711 17.4863 17.7782 17.7792C17.4854 18.0721 17.0105 18.0721 16.7176 17.7792L11.999 13.0607L7.28033 17.7794C6.98744 18.0722 6.51256 18.0722 6.21967 17.7794C5.92678 17.4865 5.92678 17.0116 6.21967 16.7187L10.9384 12L6.21967 7.28131Z"
                    fill="currentColor"
                  />
                </svg>
              </button>
            </div>
          </div>
          <div
            className="mt-2.5 flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Inbox view"
          >
            <span className="text-theme-xs text-gray-500 dark:text-gray-400">
              View:
            </span>
            {(["unread", "all"] as const).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setInboxFilter(value)}
                aria-pressed={inboxFilter === value}
                className={`text-theme-xs rounded-md px-2.5 py-1 font-medium capitalize transition ${
                  inboxFilter === value
                    ? "bg-gray-200 text-gray-900 dark:bg-white/[0.03] dark:text-white"
                    : "text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-white/5"
                }`}
              >
                {value}
                {value === "unread" && badge ? ` (${badge})` : ""}
              </button>
            ))}
          </div>
        </div>
        <div className="mb-2 flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
          {writeError ? (
            <p
              role="alert"
              className="border-error-200 bg-error-50 text-theme-xs text-error-800 dark:border-error-800 dark:bg-error-950/30 dark:text-error-200 shrink-0 rounded-lg border px-3 py-2"
            >
              {writeError}
            </p>
          ) : null}
          <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto">
            {isLoading ? (
              <div className="space-y-2 p-1">
                {[1, 2, 3].map((key) => (
                  <div
                    key={key}
                    className="h-16 animate-pulse rounded-lg bg-gray-100 dark:bg-white/[0.04]"
                  />
                ))}
              </div>
            ) : isError ? (
              <p
                role="alert"
                className="border-error-200 bg-error-50 text-theme-xs text-error-800 dark:border-error-800 dark:bg-error-950/30 dark:text-error-200 rounded-lg border px-3 py-2"
              >
                {getApiErrorMessage(error, "Could not load notifications.")}
              </p>
            ) : (
              <>
                {INBOX_SECTIONS.map((section, i) => {
                  const rows = byKind[section.kind] ?? [];
                  return (
                    <div key={section.kind}>
                      <p
                        className={`${i === 0 ? "mb-1" : "mt-3 mb-1"} px-1 text-[11px] font-semibold tracking-wide text-gray-400 uppercase dark:text-gray-500`}
                      >
                        {section.heading}
                      </p>
                      {rows.length > 0 ? (
                        <ul className="flex flex-col">
                          {rows.map((item) => (
                            <li key={item.key}>
                              <InboxRow
                                item={item}
                                onClose={closeDropdown}
                                onMarkRead={() => markRead.mutate([item.key])}
                              />
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <NoData className={i === 0 ? "mb-2" : "mt-3"}>
                          {inboxFilter === "unread"
                            ? section.emptyUnread
                            : section.emptyAll}
                        </NoData>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        </div>
        <div className="mt-3 flex shrink-0 flex-col gap-2">
          <Link
            href="/withdraw"
            className="block rounded-lg border border-gray-300 bg-white px-4 py-2 text-center text-sm font-medium text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-400 dark:hover:bg-gray-700"
            onClick={closeDropdown}
          >
            View Withdrawal Management
          </Link>
          <Link
            href="/brands"
            className="block rounded-lg border border-gray-300 bg-white px-4 py-2 text-center text-sm font-medium text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-400 dark:hover:bg-gray-700"
            onClick={closeDropdown}
          >
            View Brands
          </Link>
        </div>
      </Dropdown>
    </div>
  );
}
