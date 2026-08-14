import { Metadata } from "next";
import { Suspense } from "react";

import AuthProviderAvailabilityMatrix from "@/components/auth-provider-config/AuthProviderAvailabilityMatrix";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Social Login | GoGoCash Admin",
};

export default async function AuthProvidersPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Social Login"
        items={[{ label: "Home", href: "/" }, { label: "Social Login" }]}
      />
      <div className="mt-6 space-y-6">
        <Suspense
          fallback={
            <div className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
              Loading…
            </div>
          }
        >
          <AuthProviderAvailabilityMatrix />
        </Suspense>
      </div>
    </div>
  );
}
