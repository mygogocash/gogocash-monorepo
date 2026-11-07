import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import type { BreadcrumbItem } from "@/components/common/PageBreadCrumb";
import NotificationsHub from "@/components/notification/NotificationsHub";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import AlertRoutingRoute from "@/redesign/alert-routing/route";
import CampaignsRoute from "@/redesign/campaigns/route";
import TransactionalEmailsRoute from "@/redesign/transactional-emails/route";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Campaigns and email | GoGoCash Admin",
  description:
    "Compose push, email and in-app update campaigns, list deliverable member emails, and inspect email routing.",
};

const items: BreadcrumbItem[] = [
  { label: "Home", href: "/" },
  { label: "Notifications" },
];

function ClassicNotificationsPage() {
  return (
    <div>
      <PageBreadcrumb pageTitle="Notifications" items={items} />
      <NotificationsHub />
    </div>
  );
}

export default async function NotificationCampaignsPage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  // Admin redesign v2 (#4357): pages 50, 78 and 79 are tabs of this route.
  // Each tab route wraps the page below as `legacy` and claims only its own
  // tab; its page ticket replaces apps/admin/src/redesign/<piece>/route.tsx.
  const campaigns = isAdminDesignMixOn("campaigns");
  const alertRouting = isAdminDesignMixOn("alert-routing");
  const transactionalEmails = isAdminDesignMixOn("transactional-emails");
  if (!campaigns && !alertRouting && !transactionalEmails) {
    return <ClassicNotificationsPage />;
  }
  let page: ReactNode = <ClassicNotificationsPage />;
  if (campaigns) page = <CampaignsRoute legacy={page} />;
  if (alertRouting) page = <AlertRoutingRoute legacy={page} />;
  if (transactionalEmails) {
    page = <TransactionalEmailsRoute legacy={page} />;
  }
  return <Suspense fallback={null}>{page}</Suspense>;
}
