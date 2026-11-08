import { Suspense } from "react";
import type { Metadata } from "next";
import AcceptInviteForm from "@/components/auth/AcceptInviteForm";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import AuthLoading from "@/redesign/auth/AuthLoading";
import AcceptInvitePage from "@/redesign/auth/AcceptInvitePage";

export const metadata: Metadata = {
  title: "Accept Invitation | GoGoCash Admin",
  description: "Set up your GoGoCash admin account.",
};

export default async function AcceptInviteRoute(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 81 (#4333), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=auth.
  if (isAdminDesignMixOn("auth")) return <AcceptInvitePage />;
  return (
    <Suspense fallback={<AuthLoading />}>
      <AcceptInviteForm />
    </Suspense>
  );
}
