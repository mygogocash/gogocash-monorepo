import UsersTable from "@/components/user/UsersTable";
import UsersManagementTabs from "@/components/user/UsersManagementTabs";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { Metadata } from "next";
import { Suspense } from "react";
import PageHeader from "@/redesign/PageHeader";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "GoGoCash Users | GoGoCash Admin",
};

export default async function UsersPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Frame on (#5707 stopgap): the frame already draws the crumbs and the
  // section menu, so the classic page drops its own breadcrumb and tab row
  // and takes the one H1. The full redesigned list is a later slice.
  const framed = isAdminDesignMixOn("frame");
  return (
    <div className="min-w-0">
      {framed ? (
        <PageHeader title="GoGoCash Users" icon="user" />
      ) : (
        <PageBreadcrumb pageTitle="GoGoCash Users" />
      )}
      <div className="mt-6 space-y-6">
        {framed ? null : <UsersManagementTabs />}
        <Suspense
          fallback={
            <div className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
              Loading…
            </div>
          }
        >
          <UsersTable />
        </Suspense>
      </div>
    </div>
  );
}
