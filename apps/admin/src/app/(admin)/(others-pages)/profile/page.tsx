import AdminIdentityCard from "@/components/account/AdminIdentityCard";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { Metadata } from "next";
import React from "react";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Profile | GoGoCash Admin",
  description: "Your signed-in GoGoCash admin identity.",
};

export default async function Profile(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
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
