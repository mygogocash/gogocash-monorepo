import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import CustomerInboxPanel from "@/components/customer-inbox/CustomerInboxPanel";
import { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import CustomerInboxRedesign from "@/redesign/customer-inbox/CustomerInboxPage";

export const metadata: Metadata = {
  title: "Customer inbox | GoGoCash Admin",
};

export default async function CustomerInboxPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign tab 12 (#4275), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=customer-inbox.
  if (isAdminDesignMixOn("customer-inbox")) return <CustomerInboxRedesign />;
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
        <CustomerInboxPanel />
      </div>
    </div>
  );
}
