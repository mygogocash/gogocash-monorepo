import AdminIdentityCard from "@/components/account/AdminIdentityCard";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import ProfilePage from "@/redesign/account/ProfilePage";
import { Metadata } from "next";
import React from "react";

export const metadata: Metadata = {
  title: "Profile | GoGoCash Admin",
  description: "Your signed-in GoGoCash admin identity.",
};

export default async function Profile(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 83 (#4335), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=account.
  if (isAdminDesignMixOn("account")) return <ProfilePage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Profile"
        items={[{ label: "Home", href: "/dashboard" }, { label: "Profile" }]}
      />
      <div className="mt-6">
        <AdminIdentityCard />
      </div>
    </div>
  );
}
