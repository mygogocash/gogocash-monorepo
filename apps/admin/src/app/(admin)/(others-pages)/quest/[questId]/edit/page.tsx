import type { Metadata } from "next";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import QuestSubNav from "@/components/quest/QuestSubNav";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";
import EditQuestPage from "@/redesign/edit-quest/EditQuestPage";
import QuestPageClient from "../../QuestPageClient";

export const metadata: Metadata = {
  title: "Edit quest | GoGoCash Admin",
};

export function generateStaticParams() {
  return process.env.BUILD_FOR_FIREBASE === "1"
    ? [{ questId: "q_open_2026_06" }]
    : [];
}

export default async function EditQuestRoute(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  const params = await props.params;
  const rawQuestId = params.questId;
  const questId = Array.isArray(rawQuestId)
    ? (rawQuestId[0] ?? "")
    : (rawQuestId ?? "");
  // Leftover-pages canvas board 4, behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=edit-quest:
  // General, Tasks and Rewards.
  if (isAdminDesignMixOn("edit-quest")) {
    return <EditQuestPage questId={questId} />;
  }

  return (
    <div className="min-w-0">
      <PageBreadcrumb
        pageTitle="Edit quest"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Quest", href: "/quest" },
          { label: "Edit quest" },
        ]}
      />
      <div className="space-y-6">
        <QuestSubNav />
        <QuestPageClient view="edit" questId={questId} />
      </div>
    </div>
  );
}
