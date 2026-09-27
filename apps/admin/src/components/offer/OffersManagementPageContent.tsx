"use client";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { useRouter, useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { Offer } from "@/types/api";
import OffersManagementTabs, {
  offersManagementTabFromSearch,
  type OffersManagementTabId,
} from "./OffersManagementTabs";
import { brandsTabView } from "./brandsTabView";

const OffersTable = dynamic(
  () => import("./OffersTable").then((m) => m.default),
  {
    loading: () => <TabPanelSkeleton />,
  },
);

const BrandsByCountry = dynamic(
  () => import("@/components/brand/BrandsByCountry").then((m) => m.default),
  { loading: () => <TabPanelSkeleton /> },
);

const CommissionManagementClient = dynamic(
  () =>
    import("@/components/commission/CommissionManagementClient").then(
      (m) => m.default,
    ),
  { loading: () => <TabPanelSkeleton /> },
);

const PolicyTable = dynamic(
  () => import("@/components/policy/PolicyTable").then((m) => m.default),
  {
    loading: () => <TabPanelSkeleton />,
  },
);

const DeeplinkTable = dynamic(
  () => import("@/components/deeplink/DeeplinkTable").then((m) => m.default),
  { loading: () => <TabPanelSkeleton /> },
);

const TopBrandManagementPanel = dynamic(
  () => import("./TopBrandManagementPanel").then((m) => m.default),
  { loading: () => <TabPanelSkeleton /> },
);

const LandingRailsManagementPanel = dynamic(
  () => import("./LandingRailsManagementPanel").then((m) => m.default),
  { loading: () => <TabPanelSkeleton /> },
);

function TabPanelSkeleton() {
  return (
    <div className="animate-pulse rounded-2xl border border-gray-200 bg-white p-5 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="h-7 w-56 rounded-lg bg-gray-200 dark:bg-white/[0.03]" />
      <div className="mt-6 space-y-3">
        <div className="h-10 w-full rounded-lg bg-gray-100 dark:bg-white/[0.02]" />
        <div className="h-32 w-full rounded-xl bg-gray-100 dark:bg-white/[0.02]" />
        <div className="h-32 w-full rounded-xl bg-gray-100 dark:bg-white/[0.02]" />
      </div>
    </div>
  );
}

const BREADCRUMB_LABEL: Record<OffersManagementTabId, string> = {
  brands: "Brands",
  commission: "Commission Management",
  policy: "Policy Management",
  deeplink: "User tracking link",
  "top-brands": "Top brands",
  "landing-rails": "Landing rails",
};

export default function OffersManagementPageContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const activeTab = offersManagementTabFromSearch(searchParams.get("tab"));
  const brandsView = brandsTabView(searchParams);
  // Inline offer editor (Brands tab). Lifted here so the breadcrumb can close it:
  // the editor keeps the URL at /brands, so the "Brands Management" link alone is a
  // same-URL no-op — its onClick closes the editor.
  const [openModal, setOpenModal] = useState<Offer | boolean>(false);
  // The editor belongs to the list of links: leaving that list closes it, so
  // coming back never shows an editor whose form was thrown away.
  const showsLinks = activeTab === "brands" && brandsView === "links";
  if (!showsLinks && openModal) {
    setOpenModal(false);
  }

  useEffect(() => {
    // #724 pt3: GoGoCash brand category IS the policy category, so category
    // management lives in Policy Management (PolicyTable creates/renames the
    // categories that policies attach to). Route the legacy `tab=category`
    // deep-link there instead of the orphan `/category` page.
    if (searchParams.get("tab") === "category") {
      router.replace("/brands?tab=policy");
    }
  }, [router, searchParams]);

  useEffect(() => {
    if (searchParams.get("tab") === "new-offer") {
      router.replace("/brands", { scroll: false });
    }
  }, [router, searchParams]);

  const breadcrumbMeta = useMemo(() => {
    const pageTitle = BREADCRUMB_LABEL[activeTab];
    const closeEditor = openModal ? () => setOpenModal(false) : undefined;
    return {
      pageTitle,
      items: [
        { label: "Home", href: "/" },
        { label: "Brands Management", href: "/brands", onClick: closeEditor },
        { label: pageTitle },
      ],
    };
  }, [activeTab, openModal]);

  return (
    <div>
      <PageBreadcrumb
        pageTitle={breadcrumbMeta.pageTitle}
        items={breadcrumbMeta.items}
      />
      <div className="space-y-6">
        <OffersManagementTabs />

        {activeTab === "brands" && brandsView === "brands" && (
          <BrandsByCountry />
        )}
        {activeTab === "brands" && brandsView === "links" && (
          <>
            <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
              Every tracking link on its own row.{" "}
              <Link
                href="/brands"
                className="text-brand-500 dark:text-brand-400 underline underline-offset-2"
              >
                Back to brands by country
              </Link>
            </p>
            <OffersTable openModal={openModal} setOpenModal={setOpenModal} />
          </>
        )}
        {activeTab === "commission" && <CommissionManagementClient embedded />}
        {activeTab === "policy" && <PolicyTable />}
        {activeTab === "deeplink" && <DeeplinkTable />}
        {activeTab === "top-brands" && <TopBrandManagementPanel />}
        {activeTab === "landing-rails" && <LandingRailsManagementPanel />}
      </div>
    </div>
  );
}
