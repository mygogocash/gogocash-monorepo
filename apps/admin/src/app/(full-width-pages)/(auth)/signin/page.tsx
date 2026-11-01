import SignInForm from "@/components/auth/SignInForm";
import { Suspense } from "react";
import type { Metadata } from "next";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import SignInPage from "@/redesign/auth/SignInPage";

export const metadata: Metadata = {
  title: "Sign In | GoGoCash Admin",
  description: "Sign in to the GoGoCash admin dashboard.",
};

function SignInFallback() {
  return (
    <div className="flex min-h-[40vh] w-full items-center justify-center">
      <p className="text-sm text-gray-500 dark:text-gray-400">Loading…</p>
    </div>
  );
}

export default async function SignInRoute(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 81 (#4333), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=auth.
  if (isAdminDesignMixOn("auth")) return <SignInPage />;
  return (
    <Suspense fallback={<SignInFallback />}>
      <SignInForm />
    </Suspense>
  );
}
