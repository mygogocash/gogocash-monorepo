import { Metadata } from "next";
import { Suspense } from "react";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ClaimQueueScreen from "@/components/referral/ClaimQueueScreen";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Invite claims | GoGoCash Admin",
};

/**
 * Its own page beside Invite funnel (A3).
 *
 * The funnel is a report nobody has to act on. This is a work queue: every row
 * is a member waiting on a person, and burying it inside a report is how a
 * queue stops being worked.
 */
export default async function InviteClaimsPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Invite claims"
        items={[{ label: "Home", href: "/" }, { label: "Invite claims" }]}
      />
      <div className="mt-6">
        <Suspense fallback={null}>
          <ClaimQueueScreen />
        </Suspense>
      </div>
    </div>
  );
}
