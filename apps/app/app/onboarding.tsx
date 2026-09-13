import { useRouter } from "expo-router";

import { markOnboardingSeen } from "@mobile/onboarding/onboardingSeen";
import { OnboardingScreen } from "@mobile/onboarding/OnboardingScreen";

/**
 * First-launch onboarding. Reached only when the market's `feature.onboarding`
 * chrome toggle is live, the `onboarding-v1` kill switch is on, and this device
 * has not seen it — see `useOnboardingGate`.
 *
 * Thin by design: the route owns navigation and the seen flag, the screen owns
 * the experience.
 */
export default function OnboardingRoute() {
  const router = useRouter();

  async function finish(): Promise<void> {
    // Awaited so the device flag is written before Home remounts and re-reads
    // it. markOnboardingSeen never rejects and latches "seen" in memory first,
    // so an unwritable store cannot bounce the member back into the intro.
    await markOnboardingSeen();
    router.replace("/" as never);
  }

  return <OnboardingScreen onFinish={() => void finish()} />;
}
