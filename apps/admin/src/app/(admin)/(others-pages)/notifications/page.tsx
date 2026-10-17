import type { Metadata } from "next";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import type { BreadcrumbItem } from "@/components/common/PageBreadCrumb";
import NotificationsHub from "@/components/notification/NotificationsHub";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Notifications | GoGoCash Admin",
  description:
    "Compose push, email and in-app update campaigns, list deliverable member emails, and inspect email routing.",
};

const items: BreadcrumbItem[] = [
  { label: "Home", href: "/" },
  { label: "Notifications" },
];

export default async function NotificationCampaignsPage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  return (
    <div>
      <PageBreadcrumb pageTitle="Notifications" items={items} />
      <NotificationsHub />
    </div>
  );
}
