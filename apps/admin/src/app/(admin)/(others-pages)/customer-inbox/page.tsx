import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ChannelUsageCard from "@/components/customer-inbox/ChannelUsageCard";
import CustomerInboxPanel from "@/components/customer-inbox/CustomerInboxPanel";
import { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Customer inbox | GoGoCash Admin",
};

export default async function CustomerInboxPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Customer inbox"
        items={[{ label: "Home", href: "/" }, { label: "Customer inbox" }]}
      />
      <p className="mt-2 text-sm text-gray-500">
        LINE OA, Facebook Messenger and in-app chat. Send from here — not from
        LINE OA Manager or Meta Inbox — so replies do not fork.
      </p>
      <div className="mt-6">
        <ChannelUsageCard />
      </div>
      <div className="mt-6">
        <CustomerInboxPanel />
      </div>
    </div>
  );
}
