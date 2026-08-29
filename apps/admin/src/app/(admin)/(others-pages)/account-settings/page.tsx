import AdminAccountSettingsForm from "@/components/account/AdminAccountSettingsForm";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { Metadata } from "next";
import React from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Account settings | GoGoCash Admin",
  description:
    "Change your GoGoCash admin display name, password, and appearance.",
};

export default async function AccountSettingsPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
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
