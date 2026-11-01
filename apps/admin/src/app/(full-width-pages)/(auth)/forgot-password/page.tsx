import { Suspense } from "react";
import type { Metadata } from "next";
import ForgotPasswordForm from "@/components/auth/ForgotPasswordForm";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import ForgotPasswordPage from "@/redesign/auth/ForgotPasswordPage";

export const metadata: Metadata = {
  title: "Forgot Password | GoGoCash Admin",
  description:
    "Request a password reset link for the GoGoCash admin dashboard.",
};

function Fallback() {
  return (
    <div className="flex min-h-[40vh] w-full items-center justify-center">
      <p className="text-sm text-gray-500 dark:text-gray-400">Loading…</p>
    </div>
  );
}

export default async function ForgotPasswordRoute(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 81 (#4333), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=auth.
  if (isAdminDesignMixOn("auth")) return <ForgotPasswordPage />;
  return (
    <Suspense fallback={<Fallback />}>
      <ForgotPasswordForm />
    </Suspense>
  );
}
