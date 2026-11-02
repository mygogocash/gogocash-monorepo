import type { Metadata } from "next";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import QuestSubNav from "@/components/quest/QuestSubNav";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import CreateQuestPage from "@/redesign/create-quest/CreateQuestPage";
import QuestPageClient from "../QuestPageClient";

export const metadata: Metadata = {
  title: "Create quest | GoGoCash Admin",
};

export default async function CreateQuestRoute(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign tab 59 (#4249), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=create-quest.
  if (isAdminDesignMixOn("create-quest")) return <CreateQuestPage />;
  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Create quest"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Quest", href: "/quest" },
          { label: "Create quest" },
        ]}
      />
      <div className="space-y-6">
        <QuestSubNav />
        <QuestPageClient view="create" />
      </div>
    </div>
  );
}
