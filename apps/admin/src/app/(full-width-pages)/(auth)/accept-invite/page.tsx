import { Suspense } from "react";
import type { Metadata } from "next";
import AcceptInviteForm from "@/components/auth/AcceptInviteForm";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import AcceptInvitePage from "@/redesign/auth/AcceptInvitePage";

export const metadata: Metadata = {
  title: "Accept invitation | GoGoCash Admin",
  description: "Set up your GoGoCash admin account.",
};

function Fallback() {
  return (
    <div className="flex min-h-[40vh] w-full items-center justify-center">
      <p className="text-sm text-gray-500 dark:text-gray-400">Loading…</p>
    </div>
  );
}

export default async function AcceptInviteRoute(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign page 81 (#4333), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=auth.
  if (isAdminDesignMixOn("auth")) return <AcceptInvitePage />;
  return (
    <Suspense fallback={<Fallback />}>
      <AcceptInviteForm />
    </Suspense>
  );
}
