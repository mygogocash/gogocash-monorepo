import ReferralManagement from "@/components/referral/ReferralManagement";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import UsersManagementTabs from "@/components/user/UsersManagementTabs";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import ReferralProgramRoute from "@/redesign/referral-program/ReferralProgramPage";
import { Metadata } from "next";
import { Suspense } from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Referral program | GoGoCash Admin",
};

export default async function ReferralPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 44 (#4233), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=referral-program.
  if (isAdminDesignMixOn("referral-program")) return <ReferralProgramRoute />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Referral"
        items={[{ label: "Home", href: "/" }, { label: "Referral" }]}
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
          <ReferralManagement />
        </Suspense>
      </div>
    </div>
  );
}
