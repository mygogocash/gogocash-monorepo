"use client";

import {
  ADMIN_SUBNAV_SCROLL_CLASS,
  ADMIN_SUBNAV_TAB_CLASS,
  scrollAdminSubnavTabIntoView,
} from "@/lib/adminResponsive";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { usePermissions } from "@/hooks/usePermissions";

const tabButtonClass = (selected: boolean) =>
  `inline-flex items-center -mb-px border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${ADMIN_SUBNAV_TAB_CLASS} ${
    selected
      ? "border-brand-500 text-brand-600 dark:border-brand-400 dark:text-brand-400"
      : "border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700 dark:text-gray-400 dark:hover:border-gray-600 dark:hover:text-gray-200"
  }`;

export default function ConversionSubNav() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { apiRole } = usePermissions();
  const canAddConversion = apiRole === "superadmin";

  const isAddPage = pathname === "/conversion/add";
  const isTransactionsPage = pathname === "/transactions";
  const isPayoutsPage = pathname === "/referral-payouts";
  const isHeldPage = pathname === "/conversion/held";
  const isRefreshPage = pathname === "/conversion/refresh";
  const listTab = searchParams.get("tab") === "created" ? "created" : "lists";

  const onList =
    !isAddPage &&
    !isTransactionsPage &&
    !isPayoutsPage &&
    !isHeldPage &&
    !isRefreshPage;
  const listsActive = onList && listTab === "lists";
  const createdActive = onList && listTab === "created";
  const addActive = isAddPage;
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
      {canAddConversion ? (
        <Link
          href="/conversion/add"
          role="tab"
          aria-selected={addActive}
          className={tabButtonClass(addActive)}
          ref={(node) => {
            if (addActive) scrollAdminSubnavTabIntoView(node);
          }}
        >
          Add conversion
        </Link>
      ) : null}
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
