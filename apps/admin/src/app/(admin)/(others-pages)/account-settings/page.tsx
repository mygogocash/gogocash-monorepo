import AdminAccountSettingsForm from "@/components/account/AdminAccountSettingsForm";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import AccountSettingsPage from "@/redesign/account/AccountSettingsPage";
import { Metadata } from "next";
import React from "react";

export const metadata: Metadata = {
  title: "Account settings | GoGoCash Admin",
  description:
    "Change your GoGoCash admin display name, password, and appearance.",
};

export default async function AccountSettingsRoute(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 83 (#4335), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=account.
  if (isAdminDesignMixOn("account")) return <AccountSettingsPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Account settings"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Profile", href: "/profile" },
          { label: "Account settings" },
        ]}
      />
      <div className="mt-6">
        <AdminAccountSettingsForm />
      </div>
    </div>
  );
}
