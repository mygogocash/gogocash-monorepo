"use client";

/**
 * Page 4's frames (#4373): this Bangkok month and year and the type frames,
 * from `GET /admin/rewards/summary` (#4177). A type frame filters Given
 * rewards to that type; a second press shows every type again.
 */
import { useQuery } from "@tanstack/react-query";

import { getRewardsSummary } from "@/lib/api/adminV2SharedApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import SummaryFrames from "../ui/SummaryFrames";
import type { GivenRewardsKindFilter } from "./givenRewardsModel";
import { rewardFrames } from "./rewardsModel";

type Props = {
  kind: GivenRewardsKindFilter;
  onKindChange: (kind: GivenRewardsKindFilter) => void;
};

export default function RewardsFrames({ kind, onKindChange }: Props) {
  const summaryQ = useQuery({
    queryKey: ["admin", "rewards", "summary"],
    queryFn: getRewardsSummary,
    // Rewards given by other admins move these totals: read on every visit.
    refetchOnMount: "always",
  });

  if (summaryQ.isPending) {
    return (
      <StateBlock
        variant="loading"
        shape="frames"
        count={5}
        label="Loading the reward totals"
      />
    );
  }
  if (summaryQ.isError) {
    // A refusal shows the server's words; retrying cannot change it.
    if (isRefusal(summaryQ.error)) {
      return (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {getApiErrorMessage(summaryQ.error)}
        </p>
      );
    }
    return (
      <StateBlock
        variant="error"
        what="the reward totals"
        reason={getApiErrorMessage(summaryQ.error)}
        onRetry={() => {
          void summaryQ.refetch();
        }}
      />
    );
  }
  const frames = rewardFrames(summaryQ.data.summary);
  return (
    <div className="flex flex-col gap-2">
      <SummaryFrames
        totals={frames.totals}
        types={frames.types}
        pressedKey={kind === "" ? null : kind}
        onToggle={(key) =>
          onKindChange(key === kind ? "" : (key as GivenRewardsKindFilter))
        }
      />
      {frames.others.map((line) => (
        <p key={line} className="text-ggc-caption text-ggc-ink-muted m-0">
          {line}
        </p>
      ))}
    </div>
  );
}
