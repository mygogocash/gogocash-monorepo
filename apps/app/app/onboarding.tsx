import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";
import type { OnboardingExitAction } from "@gogocash/analytics-schema";

import { CustomerLocaleRegionSheet } from "@mobile/components/CustomerLocaleRegionSheet";
import { useLaunchDestinationPainted } from "@mobile/launch/launchStore";
import { deferRootNavigation } from "@mobile/navigation/deferRootNavigation";
import { markOnboardingSeen } from "@mobile/onboarding/onboardingSeen";
import { useFocusedConsentPromptBlocker } from "@mobile/pdpa/useFocusedConsentPromptBlocker";
import { OnboardingScreen } from "@mobile/onboarding/OnboardingScreen";
import {
  useOnboardingExperience,
  type OnboardingExperienceState,
} from "@mobile/onboarding/useOnboardingExperience";
import { useOnboardingTelemetry } from "@mobile/onboarding/useOnboardingTelemetry";
import { OnboardingV2Screen } from "@mobile/onboarding/v2/OnboardingV2Screen";
import { WelcomeCarouselV2 } from "@mobile/onboarding/v2/WelcomeCarouselV2";
import { useThemeColors } from "@mobile/theme/ThemeProvider";

/**
 * Longest an exit waits for the seen flag to reach the device. The write
 * usually lands in milliseconds; past this the in-memory latch already
 * answers "seen" for the session, so the worst case of going ahead is the
 * intro once more on the next launch.
 */
const SEEN_WRITE_WAIT_MS = 300;

function markSeenWithin(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void markOnboardingSeen().then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * First-launch onboarding. Reached only when the market's `feature.onboarding`
 * chrome toggle is live, the `onboarding-v1` kill switch is on, and this device
 * has not seen it (see `useOnboardingGate`).
 *
 * Thin by design: the route owns navigation, the seen flag and the events;
 * the screens own the experience. Which experience:
 *
 * - Welcome 2.0 (`feature.welcome_v2` live): the Gojek welcome
 *   (WelcomeCarouselV2, owner call 2026-09-30). "Log in" and "I'm new, sign
 *   me up" both open sign-in over Home, so Back lands there (this replaces
 *   D1's guest Home). The language chip opens the language and region sheet,
 *   which works before sign-in.
 * - Otherwise today's intro: the v2 story in the v2 shell, the original in
 *   legacy and desktop. Skip and Start earning both land on Home.
 *
 * Every exit writes the seen flag first and records `onboarding_completed`.
 *
 * On a fresh install the choice of intro can wait briefly for app-chrome
 * (see `useOnboardingExperience`). Until it is decided the route paints only
 * the intro's brand ground — no screen, no telemetry — so the screen and its
 * telemetry session start once, on the right experience, and a launch without
 * the overlay never flashes an empty frame.
 *
 * Launch V2: the chosen screen reports the `welcome` destination once its
 * first frame is on screen, so the launch intro reveals it at once. The
 * deciding ground is not a destination.
 */
export default function OnboardingRoute() {
  const experience = useOnboardingExperience();
  // The first-run consent alert never lands on the Welcome screens (brief §5):
  // it waits for Home. Held while focused, including while the intro is
  // decided; a copy left under another screen does not hold it.
  useFocusedConsentPromptBlocker();
  return experience ? (
    <OnboardingExperienceRoute {...experience} />
  ) : (
    <OnboardingDecidingGround />
  );
}

/** The onboarding screens' brand ground, shown while the intro is decided. */
function OnboardingDecidingGround() {
  const colors = useThemeColors();
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      style={[styles.ground, { backgroundColor: colors.primary }]}
      testID="onboarding-deciding"
    />
  );
}

function OnboardingExperienceRoute({ kind, cards }: OnboardingExperienceState) {
  const router = useRouter();
  const telemetry = useOnboardingTelemetry(kind, cards);
  // Mounted only once the intro is decided: the effect runs after the chosen
  // screen's first commit, and one frame later it is on screen.
  useLaunchDestinationPainted("welcome");
  const [languageOpen, setLanguageOpen] = useState(false);
  const leaving = useRef(false);

  /*
   * `signIn`: where sign-in opens over Home, or null to stay on Home. Welcome
   * 2.0 follows Gojek (owner call 2026-09-30, option A2): both buttons lead to
   * sign-in, "I'm new" tagged so signup_started names it; there is no guest
   * path from the welcome any more. Today's intros still land on Home.
   */
  async function exit(
    action: OnboardingExitAction,
    signIn: "have_account" | "welcome_signup" | null = action === "have_account"
      ? "have_account"
      : null,
  ): Promise<void> {
    // One exit per visit: a double tap must not navigate twice.
    if (leaving.current) return;
    leaving.current = true;
    telemetry.complete(action);
    // Waited for (briefly) so the device flag is usually written before Home
    // remounts and re-reads it. markOnboardingSeen never rejects and latches
    // "seen" in memory first, so an unwritable store cannot bounce the member
    // back into the intro — and a store that is slow or never answers cannot
    // leave the button dead: the exit goes ahead after SEEN_WRITE_WAIT_MS.
    await markSeenWithin(SEEN_WRITE_WAIT_MS);
    router.replace("/" as never);
    if (signIn) {
      // Sign-in opens over Home once its tab scene has painted (the same
      // deferral Home uses to reach a root screen). `source` lets the auth
      // screen attribute `signup_started` to this button.
      deferRootNavigation(() =>
        router.push({
          pathname: "/login",
          params: { source: signIn },
        } as never),
      );
    }
  }

  return (
    <>
      {kind === "welcome_v2" ? (
        <WelcomeCarouselV2
          cards={cards}
          onLogIn={() => void exit("have_account")}
          onOpenLanguage={() => setLanguageOpen(true)}
          onSignUp={() => void exit("get_started", "welcome_signup")}
          onStepViewed={telemetry.stepViewed}
        />
      ) : kind === "story_v2" ? (
        <OnboardingV2Screen
          cards={cards}
          onFinish={() => void exit("get_started")}
          onStepViewed={telemetry.stepViewed}
        />
      ) : (
        <OnboardingScreen
          cards={cards}
          onFinish={() => void exit("get_started")}
          onStepViewed={telemetry.stepViewed}
        />
      )}
      {languageOpen ? (
        <CustomerLocaleRegionSheet onClose={() => setLanguageOpen(false)} />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  ground: { flex: 1 },
});
