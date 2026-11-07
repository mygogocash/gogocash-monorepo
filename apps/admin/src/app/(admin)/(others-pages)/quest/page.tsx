import { Metadata } from "next";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import QuestSubNav from "@/components/quest/QuestSubNav";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import QuestListPage from "@/redesign/quest-list/QuestListPage";
import QuestPageClient from "./QuestPageClient";

export const metadata: Metadata = {
  title: "Quest list | GoGoCash Admin",
};

/**
 * Quest › Quest list. Redesign tab 58 (#4248) behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=quest-list. Classic QuestTable list stays when
 * the piece is off.
 */
export default async function QuestPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  if (isAdminDesignMixOn("quest-list")) return <QuestListPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Quest"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Quest Home" },
          { label: "Quest Lists" },
        ]}
      />
      <div className="space-y-6">
        <QuestSubNav />
        <QuestPageClient />
      </div>
    </div>
  );
}
