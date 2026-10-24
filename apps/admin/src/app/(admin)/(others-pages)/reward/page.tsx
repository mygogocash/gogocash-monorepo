import { Metadata } from "next";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import QuestSubNav from "@/components/quest/QuestSubNav";
import CreateRewardForm from "@/components/reward/CreateRewardForm";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import RedesignedRewardsPage from "@/redesign/rewards/RewardsPage";
import {
  awaitPageDynamicProps,
  type DefaultAppPageProps,
} from "@/lib/nextAppPageProps";

export const metadata: Metadata = {
  title: "Rewards and compensation | GoGoCash Admin",
};

export default async function RewardPage(props: DefaultAppPageProps) {
  await awaitPageDynamicProps(props);
  // Redesign Page 4 (#3511), behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=rewards.
  if (isAdminDesignMixOn("rewards")) return <RedesignedRewardsPage />;
  return (
    <div>
      <PageBreadcrumb
        pageTitle="Rewards and compensation"
        items={[
          { label: "Home", href: "/dashboard" },
          { label: "Rewards and compensation" },
        ]}
      />
      <div className="space-y-6">
        <QuestSubNav />
        <CreateRewardForm />
      </div>
    </div>
  );
}
