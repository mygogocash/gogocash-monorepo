import { Suspense } from "react";
import type { Metadata } from "next";
import ResetPasswordForm from "@/components/auth/ResetPasswordForm";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import AuthLoading from "@/redesign/auth/AuthLoading";
import ResetPasswordPage from "@/redesign/auth/ResetPasswordPage";

export const metadata: Metadata = {
  title: "Reset password | GoGoCash Admin",
  description: "Set a new password for your GoGoCash admin account.",
};

export default async function ResetPasswordRoute(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 81 (#4333), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=auth.
  if (isAdminDesignMixOn("auth")) return <ResetPasswordPage />;
  return (
    <Suspense fallback={<AuthLoading />}>
      <ResetPasswordForm />
    </Suspense>
  );
}
