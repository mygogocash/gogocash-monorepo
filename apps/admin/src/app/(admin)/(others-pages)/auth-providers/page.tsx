import { Metadata } from "next";
import { Suspense } from "react";

import AuthProviderAvailabilityMatrix from "@/components/auth-provider-config/AuthProviderAvailabilityMatrix";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import SignInOptionsPage from "@/redesign/sign-in-options/SignInOptionsPage";

export const metadata: Metadata = {
  title: "Sign-in options | GoGoCash Admin",
};

export default async function AuthProvidersPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign tab 72 (#4264), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=sign-in-options.
  if (isAdminDesignMixOn("sign-in-options")) return <SignInOptionsPage />;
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
