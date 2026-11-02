import { Suspense } from "react";
import type { Metadata } from "next";
import ResetPasswordForm from "@/components/auth/ResetPasswordForm";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import ResetPasswordPage from "@/redesign/auth/ResetPasswordPage";

export const metadata: Metadata = {
  title: "Reset Password | GoGoCash Admin",
  description: "Set a new password for your GoGoCash admin account.",
};

function Fallback() {
  return (
    <div className="flex min-h-[40vh] w-full items-center justify-center">
      <p className="text-sm text-gray-500 dark:text-gray-400">Loading…</p>
    </div>
  );
}

export default async function ResetPasswordRoute(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 81 (#4333), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=auth.
  if (isAdminDesignMixOn("auth")) return <ResetPasswordPage />;
  return (
    <Suspense fallback={<Fallback />}>
      <ResetPasswordForm />
    </Suspense>
  );
}
