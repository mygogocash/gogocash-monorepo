"use client";

import {
  ADMIN_SUBNAV_SCROLL_CLASS,
  ADMIN_SUBNAV_TAB_CLASS,
  scrollAdminSubnavTabIntoView,
} from "@/lib/adminResponsive";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

export const OFFERS_MANAGEMENT_TABS = [
  { id: "brands" as const, label: "Brands" },
  {
    id: "commission" as const,
    label: "Commission Management",
  },
  {
    id: "policy" as const,
    label: "Policy Management",
  },
  {
    id: "deeplink" as const,
    label: "User tracking link",
  },
  {
    id: "top-brands" as const,
    label: "Top brands",
  },
  {
    id: "landing-rails" as const,
    label: "Landing rails",
  },
] as const;

export type OffersManagementTabId =
  (typeof OFFERS_MANAGEMENT_TABS)[number]["id"];

export function offersManagementTabFromSearch(
  tabParam: string | null,
): OffersManagementTabId {
  if (tabParam === "policy") return "policy";
  if (tabParam === "deeplink") return "deeplink";
  if (tabParam === "commission") return "commission";
  if (tabParam === "top-brands") return "top-brands";
  if (tabParam === "landing-rails") return "landing-rails";
  if (tabParam === "offers") return "brands";
  return "brands";
}

export function offersManagementTabHref(id: OffersManagementTabId): string {
  return id === "brands" ? "/brands" : `/brands?tab=${id}`;
}

const tabButtonClass = (selected: boolean) =>
  `inline-flex items-center -mb-px border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${ADMIN_SUBNAV_TAB_CLASS} ${
    selected
      ? "border-brand-500 text-brand-600 dark:border-brand-400 dark:text-brand-400"
      : "border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700 dark:text-gray-400 dark:hover:border-gray-600 dark:hover:text-gray-200"
  }`;

/** Pages under /brands/ that are not a brand's own page. */
const BRANDS_SIBLING_PAGES = [
  "/brands/create-brand",
  "/brands/pending",
  "/brands/tracking-liveness",
  "/brands/programme-rules",
  "/brands/parents",
  "/brands/parent/",
  "/brands/bulk-attach-tracking",
];

export default function OffersManagementTabs() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const createBrandActive = pathname === "/brands/create-brand";
  const brandParentsActive =
    pathname === "/brands/parents" ||
    pathname.startsWith("/brands/parent/") ||
    pathname === "/brands/bulk-attach-tracking";
  const queryActiveTab = offersManagementTabFromSearch(searchParams.get("tab"));

  // A brand's pages (/brands/brand/:id/:country and /brands/:id) are part of
  // the Brands list, so the Brands tab stays selected there.
  const onBrandsListWithTabs =
    pathname === "/brands" ||
    (pathname.startsWith("/brands/") &&
      !BRANDS_SIBLING_PAGES.some((page) => pathname.startsWith(page)));
  const missingOrdersActive = pathname === "/missing-orders";
  const searchConfigActive = pathname === "/search-config";
  const categoryActive = pathname === "/category";
  const discoverActive = pathname === "/discover";
  const createShopActive = pathname === "/catalog/shops";
  const createProductActive = pathname === "/catalog/products";

  const tabRef = (selected: boolean) => (node: HTMLAnchorElement | null) => {
    if (selected) scrollAdminSubnavTabIntoView(node);
  };

  const renderQueryTab = (t: (typeof OFFERS_MANAGEMENT_TABS)[number]) => {
    const selected =
      onBrandsListWithTabs && !createBrandActive && queryActiveTab === t.id;
    return (
      <Link
        key={t.id}
        href={offersManagementTabHref(t.id)}
        role="tab"
        aria-selected={selected}
        className={tabButtonClass(selected)}
        ref={tabRef(selected)}
      >
        {t.label}
      </Link>
    );
  };

  return (
    <div
      className={ADMIN_SUBNAV_SCROLL_CLASS}
      role="tablist"
      aria-label="Brands management sections"
    >
      <Link
        href="/brands/create-brand"
        role="tab"
        aria-selected={createBrandActive}
        className={tabButtonClass(createBrandActive)}
        ref={tabRef(createBrandActive)}
      >
        Create brand
      </Link>
      <Link
        href="/brands/parents"
        role="tab"
        aria-selected={brandParentsActive}
        className={tabButtonClass(brandParentsActive)}
        ref={tabRef(brandParentsActive)}
      >
        No-offer brands
      </Link>
      <Link
        href="/catalog/shops"
        role="tab"
        aria-selected={createShopActive}
        className={tabButtonClass(createShopActive)}
        ref={tabRef(createShopActive)}
      >
        Create shop
      </Link>
      <Link
        href="/catalog/products"
        role="tab"
        aria-selected={createProductActive}
        className={tabButtonClass(createProductActive)}
        ref={tabRef(createProductActive)}
      >
        Create Product
      </Link>
      {OFFERS_MANAGEMENT_TABS.map((t) => renderQueryTab(t))}
      <Link
        href="/missing-orders"
        role="tab"
        aria-selected={missingOrdersActive}
        className={tabButtonClass(missingOrdersActive)}
        ref={tabRef(missingOrdersActive)}
      >
        Missing conversions
      </Link>
      <Link
        href="/search-config"
        role="tab"
        aria-selected={searchConfigActive}
        className={tabButtonClass(searchConfigActive)}
        ref={tabRef(searchConfigActive)}
      >
        Search Management
      </Link>
      <Link
        href="/category"
        role="tab"
        aria-selected={categoryActive}
        className={tabButtonClass(categoryActive)}
        ref={tabRef(categoryActive)}
      >
        Category
      </Link>
      <Link
        href="/discover"
        role="tab"
        aria-selected={discoverActive}
        className={tabButtonClass(discoverActive)}
        ref={tabRef(discoverActive)}
      >
        Discover
      </Link>
    </div>
  );
}
