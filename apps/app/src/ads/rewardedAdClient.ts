// Metro selects rewardedAdClient.android.ts / .ios.ts. TypeScript and the
// web bundle resolve this fallback, whose public contract is identical.
export {
  createRewardedAdPlatformClient,
  rewardedAdPlatformClient,
} from "./rewardedAdClient.web";
