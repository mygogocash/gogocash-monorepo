import type { Metadata } from "next";

import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import type { BreadcrumbItem } from "@/components/common/PageBreadCrumb";
import NotificationCampaignComposer from "@/components/notification/NotificationCampaignComposer";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Push campaigns | GoGoCash Admin",
  description:
    "Compose push notification campaigns and send them to a resolved audience.",
};

const items: BreadcrumbItem[] = [
  { label: "Home", href: "/" },
  { label: "Push campaigns" },
];

export default async function NotificationCampaignsPage(
  props: DefaultAppPageProps,
) {
  await awaitPageDynamicProps(props);
  return (
    <div>
      <PageBreadcrumb pageTitle="Push campaigns" items={items} />
      <NotificationCampaignComposer />
    </div>
  );
}
