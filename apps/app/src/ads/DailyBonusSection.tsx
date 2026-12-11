import { isRewardedAdsEnabled } from "@mobile/config/featureFlags";

import { DailyBonusCard } from "./DailyBonusCard";
import { RewardedAdsSurface } from "./RewardedAdsSurface";
import { rewardedAdPlatformClient } from "./rewardedAdClient";
import type { RewardedAdPlatformClient } from "./rewardedAdClient.types";
import { useRewardedAdPlay } from "./useRewardedAdPlay";

export type DailyBonusSectionProps = {
  client?: RewardedAdPlatformClient;
  enabled?: boolean;
};

export function DailyBonusSection({
  client = rewardedAdPlatformClient,
  enabled = isRewardedAdsEnabled(),
}: DailyBonusSectionProps) {
  return (
    <RewardedAdsSurface client={client} enabled={enabled}>
      <DailyBonusHost client={client} />
    </RewardedAdsSurface>
  );
}

function DailyBonusHost({ client }: { client: RewardedAdPlatformClient }) {
  const ad = useRewardedAdPlay(client, { sourceSection: "home" });
  return (
    <DailyBonusCard
      dailyCap={ad.dailyCap}
      onWatch={ad.watch}
      phase={ad.confirming ? "confirming" : ad.playing ? "playing" : "ready"}
      playable={ad.playable}
      remainingToday={ad.remainingToday}
      signedIn={ad.signedIn}
      unavailable={ad.unavailable}
    />
  );
}
