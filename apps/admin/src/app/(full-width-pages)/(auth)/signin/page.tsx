import SignInForm from "@/components/auth/SignInForm";
import { Suspense } from "react";
import type { Metadata } from "next";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import AuthLoading from "@/redesign/auth/AuthLoading";
import SignInPage from "@/redesign/auth/SignInPage";

export const metadata: Metadata = {
  title: "Sign in | GoGoCash Admin",
  description: "Sign in to the GoGoCash admin dashboard.",
};

export default async function SignInRoute(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 81 (#4333), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=auth.
  if (isAdminDesignMixOn("auth")) return <SignInPage />;
  return (
    <Suspense fallback={<AuthLoading />}>
      <SignInForm />
    </Suspense>
  );
}
