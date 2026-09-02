import type { ReactNode } from "react";

import { shouldMountRewardedAdsSurface } from "./rewardedAdClient.types";
import type { RewardedAdPlatformClient } from "./rewardedAdClient.types";

export function RewardedAdsSurface({
  children,
  client,
  enabled,
}: {
  children: ReactNode;
  client: RewardedAdPlatformClient;
  enabled: boolean;
}) {
  if (
    !shouldMountRewardedAdsSurface({
      enabled,
      supportsRewardedAd: client.supportsRewardedAd,
    })
  ) {
    return null;
  }
  return children;
}
