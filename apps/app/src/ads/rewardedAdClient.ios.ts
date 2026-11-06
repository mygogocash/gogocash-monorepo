import { createGoogleMobileAdsAdapter } from "./rewardedAdGoogleAdapter";
import {
  createNativeRewardedAdPlatformClient,
  type LoadRewardedAdSdk,
  type RewardedAdSdkAdapter,
} from "./rewardedAdClient.nativeFactory";
import { trackRewardedAdTrackingAnswer } from "./rewardedAdTelemetry";
import {
  readTrackingStatus,
  requestTrackingPrompt,
  type TrackingPromptStatus,
} from "./trackingPromptOnLaunch";

async function defaultLoadRewardedAdSdk(): Promise<RewardedAdSdkAdapter> {
  const module = await import("react-native-google-mobile-ads");
  return createGoogleMobileAdsAdapter(module);
}

type TrackingAnswer = {
  before: TrackingPromptStatus;
  after: TrackingPromptStatus;
};

export type WatchTrackingDeps = {
  getStatus: () => Promise<TrackingPromptStatus>;
  requestPrompt: () => Promise<TrackingPromptStatus>;
  recordAnswer: (answer: TrackingAnswer) => void;
};

const defaultWatchTrackingDeps: WatchTrackingDeps = {
  getStatus: readTrackingStatus,
  requestPrompt: requestTrackingPrompt,
  recordAnswer: trackRewardedAdTrackingAnswer,
};

/**
 * Runs on the Watch tap that starts the ads SDK. Asks for App Tracking
 * Transparency only if the member has not answered yet (the launch ask usually
 * has, #5116), then records the status before and after the ask (#4009). Every
 * ad request stays non-personalised whatever the answer, so the record only
 * measures the opt-in rate. `createRewardedAdPlatformClient` runs it at most
 * once per client, which is once per app session.
 *
 * Never throws: nothing here may stop the ads SDK from starting.
 */
export async function askTrackingAtWatch(
  deps: WatchTrackingDeps = defaultWatchTrackingDeps,
): Promise<void> {
  let answer: TrackingAnswer;
  try {
    const before = await deps.getStatus();
    const after =
      before === "undetermined" ? await deps.requestPrompt() : before;
    answer = { before, after };
  } catch {
    // Old binaries and Expo Go have no ATT module, and a failed prompt leaves
    // the status after it unknown, so there is no answer to record.
    // Non-personalised ads still load.
    return;
  }
  try {
    deps.recordAnswer(answer);
  } catch {
    // Telemetry must not stop the ads SDK from starting.
  }
}

export function createRewardedAdPlatformClient(
  loadSdk: LoadRewardedAdSdk = defaultLoadRewardedAdSdk,
  requestTracking: () => Promise<void> = () => askTrackingAtWatch(),
) {
  // The factory runs beforeInitialize on every configure until the ads SDK
  // has started, so a failed start retried on the next Watch tap would ask
  // and record again. Run the tracking step once it has finished, so the
  // answer is sent at most once per app session (#4009). A step that rejects
  // is not remembered, so a later tap can still run it. Configures are
  // serialised by the factory, so two taps cannot run it at the same time.
  let trackingStepDone = false;
  return createNativeRewardedAdPlatformClient({
    beforeInitialize: async () => {
      if (trackingStepDone) return;
      await requestTracking();
      trackingStepDone = true;
    },
    loadSdk,
  });
}

export const rewardedAdPlatformClient = createRewardedAdPlatformClient();
