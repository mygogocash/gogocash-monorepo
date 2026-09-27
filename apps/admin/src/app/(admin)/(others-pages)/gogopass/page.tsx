import GoGoPassConsole from "@/components/gogopass/GoGoPassConsole";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import UsersManagementTabs from "@/components/user/UsersManagementTabs";
import { Metadata } from "next";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import { notFound } from "next/navigation";
import { isGoGoPassEnabled } from "@/config/featureFlags";

export const metadata: Metadata = {
  title: "GoGoPass | GoGoCash Admin",
  description:
    "Read-only GoGoPass billing console: members, ledger, webhook failures, stale verification and waiver redemptions",
};

export default async function GoGoPassPage(props: DefaultAppPageProps) {
  if (!isGoGoPassEnabled()) notFound();
  await awaitPageDynamicProps(props);
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="GoGoPass"
        items={[{ label: "Home", href: "/" }, { label: "GoGoPass" }]}
      />
      <div className="mt-6 space-y-6">
        <UsersManagementTabs />
        <GoGoPassConsole />
      </div>
    </div>
  );
}
