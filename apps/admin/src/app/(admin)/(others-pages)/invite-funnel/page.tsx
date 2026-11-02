import { Metadata } from "next";
import { Suspense } from "react";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import InviteFunnelPanel from "@/components/referral/InviteFunnelPanel";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import RedesignedInviteFunnelPage from "@/redesign/invite-funnel/InviteFunnelPage";

export const metadata: Metadata = {
  title: "Invite funnel | GoGoCash Admin",
};

/**
 * Its own page rather than another panel on Referral (owner's call, A1).
 *
 * That page already carries five tiles, the reward settings and the referrals
 * table; a funnel underneath would make a long page longer, and this asks a
 * different question. Referral is about members who joined. This is about
 * everyone who did not.
 */
export default async function InviteFunnelPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Admin redesign v2 page 46 (#4235), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=invite-funnel.
  if (isAdminDesignMixOn("invite-funnel"))
    return <RedesignedInviteFunnelPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Invite funnel"
        items={[{ label: "Home", href: "/" }, { label: "Invite funnel" }]}
      />
      <div className="mt-6">
        <Suspense fallback={null}>
          <InviteFunnelPanel />
        </Suspense>
      </div>
    </div>
  );
}
