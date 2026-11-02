import MembershipManagement from "@/components/membership/MembershipManagement";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import UsersManagementTabs from "@/components/user/UsersManagementTabs";
import { Metadata } from "next";
import { Suspense } from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import { notFound } from "next/navigation";
import { isGoGoPassEnabled } from "@/config/featureFlags";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import MembershipRedesignPage from "@/redesign/membership/MembershipPage";

export const metadata: Metadata = {
  title: "Membership | GoGoCash Admin",
};

export default async function MembershipPage(props: DefaultAppPageProps) {
  if (!isGoGoPassEnabled()) notFound();
  await awaitPageDynamicProps(props);
  // Redesign tab 26 (#4212), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=membership.
  if (isAdminDesignMixOn("membership")) return <MembershipRedesignPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Membership"
        items={[{ label: "Home", href: "/" }, { label: "Membership" }]}
      />
      <div className="mt-6 space-y-6">
        <UsersManagementTabs />
        <Suspense
          fallback={
            <div className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
              Loading…
            </div>
          }
        >
          <MembershipManagement />
        </Suspense>
      </div>
    </div>
  );
}
