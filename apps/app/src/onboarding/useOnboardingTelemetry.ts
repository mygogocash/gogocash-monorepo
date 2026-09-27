import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import type { OnboardingExitAction } from "@gogocash/analytics-schema";

import { trackClientEvent } from "@mobile/analytics/bus";
import type { OnboardingCard } from "@mobile/onboarding/onboardingCards";
import type { OnboardingExperience } from "@mobile/onboarding/onboardingSeen";
import {
  createOnboardingSession,
  type OnboardingSession,
} from "@mobile/onboarding/onboardingTelemetry";

export type OnboardingTelemetry = {
  stepViewed(index: number): void;
  complete(exitAction: OnboardingExitAction): void;
};

/**
 * Wiring for the onboarding_* events: one session per `/onboarding` mount,
 * started on mount and abandoned if the screen goes away without an exit
 * (see `createOnboardingSession` for the rules and the consent reality).
 *
 * Step names are the slides the route opened with. A region change that adds
 * or drops a slide mid-Welcome is rare, and a view of a slide that did not
 * exist at the start is simply not counted.
 */
export function useOnboardingTelemetry(
  kind: OnboardingExperience,
  cards: readonly OnboardingCard[],
): OnboardingTelemetry {
  const session = useRef<OnboardingSession | null>(null);
  if (session.current === null) {
    session.current = createOnboardingSession({
      variant: kind,
      entryPoint: "first_launch",
      stepNames: cards.map((card) => card.id),
      emit: (event, payload) => trackClientEvent(event, payload),
    });
  }

  useEffect(() => {
    const current = session.current;
    current?.start();
    const subscription = AppState.addEventListener("change", (status) => {
      // "inactive" is Control Center or an incoming call, not leaving.
      if (status === "background") current?.backgrounded();
      if (status === "active") current?.foregrounded();
    });
    return () => {
      subscription.remove();
      current?.left();
    };
  }, []);

  return {
    stepViewed: (index) => {
      // The screen reports its first slide from its own mount effect, which
      // React runs before this hook's (children first). Starting here keeps
      // onboarding_started ahead of the first step; start() is idempotent.
      session.current?.start();
      session.current?.stepViewed(index);
    },
    complete: (exitAction) => session.current?.complete(exitAction),
  };
}
