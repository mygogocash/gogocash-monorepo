"use client";

import {
  ADMIN_SUBNAV_SCROLL_CLASS,
  ADMIN_SUBNAV_TAB_CLASS,
  scrollAdminSubnavTabIntoView,
} from "@/lib/adminResponsive";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

const tabButtonClass = (selected: boolean) =>
  `inline-flex items-center -mb-px border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${ADMIN_SUBNAV_TAB_CLASS} ${
    selected
      ? "border-brand-500 text-brand-600 dark:border-brand-400 dark:text-brand-400"
      : "border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700 dark:text-gray-400 dark:hover:border-gray-600 dark:hover:text-gray-200"
  }`;

export default function ConversionSubNav() {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // /conversion/add has no tab any more (#3114: orders come only from partner
  // records); an old link lands on an explanation, where no tab is current.
  const isAddPage = pathname === "/conversion/add";
  const isTransactionsPage = pathname === "/transactions";
  const isPayoutsPage = pathname === "/referral-payouts";
  const isHeldPage = pathname === "/conversion/held";
  const isUnclaimedPage = pathname === "/conversion/unclaimed";
  const isRefreshPage = pathname === "/conversion/refresh";
  const isUntaggedPage = pathname === "/conversion/untagged";
  const isRejectionNotesPage = pathname === "/conversion/rejection-notes";
  const isTestOrdersPage = pathname === "/conversion/test-orders";
  const isShopOrdersWatchPage = pathname === "/conversion/shop-orders-watch";
  const listTab = searchParams.get("tab") === "created" ? "created" : "lists";

  const onList =
    !isAddPage &&
    !isTransactionsPage &&
    !isPayoutsPage &&
    !isHeldPage &&
    !isUnclaimedPage &&
    !isRefreshPage &&
    !isUntaggedPage &&
    !isRejectionNotesPage &&
    !isTestOrdersPage &&
    !isShopOrdersWatchPage;
  const listsActive = onList && listTab === "lists";
  const createdActive = onList && listTab === "created";
  const transactionsActive = isTransactionsPage;
  const payoutsActive = isPayoutsPage;

  return (
    <div
      className={ADMIN_SUBNAV_SCROLL_CLASS}
      role="tablist"
      aria-label="Conversion management sections"
    >
      <Link
        href="/conversion"
        role="tab"
        aria-selected={listsActive}
        className={tabButtonClass(listsActive)}
        ref={(node) => {
          if (listsActive) scrollAdminSubnavTabIntoView(node);
        }}
      >
        Conversion Lists
      </Link>
      <Link
        href="/conversion?tab=created"
        role="tab"
        aria-selected={createdActive}
        className={tabButtonClass(createdActive)}
        ref={(node) => {
          if (createdActive) scrollAdminSubnavTabIntoView(node);
        }}
      >
        Created Conversion
      </Link>
      {/* #2889: money decisions that used to need a developer script. */}
      <Link
        href="/conversion/held"
        role="tab"
        aria-selected={isHeldPage}
        className={tabButtonClass(isHeldPage)}
        ref={(node) => {
          if (isHeldPage) scrollAdminSubnavTabIntoView(node);
        }}
      >
        Held
      </Link>
      {/* #3108 slice 3: held untagged orders no member can see, and Attach member. */}
      <Link
        href="/conversion/unclaimed"
        role="tab"
        aria-selected={isUnclaimedPage}
        className={tabButtonClass(isUnclaimedPage)}
        ref={(node) => {
          if (isUnclaimedPage) scrollAdminSubnavTabIntoView(node);
        }}
      >
        Unclaimed
      </Link>
      <Link
        href="/conversion/refresh"
        role="tab"
        aria-selected={isRefreshPage}
        className={tabButtonClass(isRefreshPage)}
        ref={(node) => {
          if (isRefreshPage) scrollAdminSubnavTabIntoView(node);
        }}
      >
        Refresh from partner
      </Link>
      {/* #3130: orders with no member tag, per shop per week. Read only. */}
      <Link
        href="/conversion/untagged"
        role="tab"
        aria-selected={isUntaggedPage}
        className={tabButtonClass(isUntaggedPage)}
        ref={(node) => {
          if (isUntaggedPage) scrollAdminSubnavTabIntoView(node);
        }}
      >
        Untagged orders
      </Link>
      {/* #3131: partner notes on rejected orders the rules could not sort. */}
      <Link
        href="/conversion/rejection-notes"
        role="tab"
        aria-selected={isRejectionNotesPage}
        className={tabButtonClass(isRejectionNotesPage)}
        ref={(node) => {
          if (isRejectionNotesPage) scrollAdminSubnavTabIntoView(node);
        }}
      >
        Rejection notes
      </Link>
      {/* #3133 B4: the test-order log (who, when, phone, app version, shop, result). */}
      <Link
        href="/conversion/test-orders"
        role="tab"
        aria-selected={isTestOrdersPage}
        className={tabButtonClass(isTestOrdersPage)}
        ref={(node) => {
          if (isTestOrdersPage) scrollAdminSubnavTabIntoView(node);
        }}
      >
        Test orders
      </Link>
      {/* #3133 F2: the daily shop orders watch, each saved run. HQ only. */}
      <Link
        href="/conversion/shop-orders-watch"
        role="tab"
        aria-selected={isShopOrdersWatchPage}
        className={tabButtonClass(isShopOrdersWatchPage)}
        ref={(node) => {
          if (isShopOrdersWatchPage) scrollAdminSubnavTabIntoView(node);
        }}
      >
        Shop orders watch
      </Link>
      <Link
        href="/transactions"
        role="tab"
        aria-selected={transactionsActive}
        className={tabButtonClass(transactionsActive)}
        ref={(node) => {
          if (transactionsActive) scrollAdminSubnavTabIntoView(node);
        }}
      >
        Transactions
      </Link>
      <Link
        href="/referral-payouts"
        role="tab"
        aria-selected={payoutsActive}
        className={tabButtonClass(payoutsActive)}
        ref={(node) => {
          if (payoutsActive) scrollAdminSubnavTabIntoView(node);
        }}
      >
        Referral payouts
      </Link>
    </div>
  );
}
