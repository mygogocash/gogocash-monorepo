import { useRouter } from "expo-router";

import { HOW_IT_WORKS_ROUTE } from "@mobile/howItWorks/howItWorksModel";
import { useHowItWorksEnabled } from "@mobile/howItWorks/useHowItWorksEntry";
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
  // The last card's "How it works" link (design C1), behind `how-it-works-v1`.
  const howItWorks = useHowItWorksEnabled();

  async function finish(destination: string): Promise<void> {
    // Awaited so the device flag is written before Home remounts and re-reads
    // it. markOnboardingSeen never rejects and latches "seen" in memory first,
    // so an unwritable store cannot bounce the member back into the intro.
    await markOnboardingSeen();
    // The intro takes no place in history either way: How GoGoCash works goes
    // back to Home when nothing is behind it (goBackOr).
    router.replace(destination as never);
  }

  return (
    <OnboardingScreen
      onFinish={() => void finish("/")}
      onHowItWorks={howItWorks ? () => void finish(HOW_IT_WORKS_ROUTE) : undefined}
    />
  );
}
