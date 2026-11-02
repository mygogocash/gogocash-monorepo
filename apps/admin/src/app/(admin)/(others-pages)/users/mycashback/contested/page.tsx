import { Metadata } from "next";
import { Suspense } from "react";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import UsersManagementTabs from "@/components/user/UsersManagementTabs";
import ContestedMyCashbackPanel from "@/components/money-operations/ContestedMyCashbackPanel";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import ContestedRedesignPage from "@/redesign/contested/ContestedPage";

export const metadata: Metadata = {
  title: "Contested MyCashBack accounts | GoGoCash Admin",
};

export default async function ContestedMyCashbackPage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  // Redesign page 14 (#4197), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=contested.
  if (isAdminDesignMixOn("contested")) return <ContestedRedesignPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Contested MyCashBack accounts"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "MyCashBack Users", href: "/users/mycashback" },
          { label: "Contested MyCashBack accounts" },
        ]}
      />
      <div className="mt-6 space-y-6">
        <Suspense
          fallback={
            <div
              className="h-12 animate-pulse rounded-lg bg-gray-100 dark:bg-white/[0.02]"
              aria-hidden
            />
          }
        >
          <UsersManagementTabs />
        </Suspense>
        <ContestedMyCashbackPanel />
      </div>
    </div>
  );
}
