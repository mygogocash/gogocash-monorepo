import { useEffect, useMemo, useState } from "react";

import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { isDappStoreBuild } from "@mobile/config/dappStorePayouts";
import { useRegion } from "@mobile/i18n/LocaleProvider";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { useSessionAppChromeStatus } from "@mobile/navigation/appChrome";
import { resolveBottomNavMarket } from "@mobile/navigation/bottomNavMarketItems";
import {
  legacyOnboardingCards,
  welcomeCards,
  type OnboardingCard,
} from "@mobile/onboarding/onboardingCards";
import {
  resolveOnboardingExperience,
  type OnboardingExperience,
} from "@mobile/onboarding/onboardingSeen";
import { buildWelcomeModel } from "@mobile/onboarding/v2/welcomeModel";
import { useWelcomeBrandCount } from "@mobile/onboarding/v2/useWelcomeBrandCount";

export type OnboardingExperienceState = {
  readonly kind: OnboardingExperience;
  readonly cards: readonly OnboardingCard[];
};

/**
 * Longest the intro choice waits for a real app-chrome answer before it
 * settles on the compiled seed (today's intro). Same budget as the launch
 * shell hold (`CUSTOMER_SHELL_LAUNCH_HOLD_MS`); only launch 1 on a fresh
 * install ever waits, and the launch overlay covers it.
 */
export const ONBOARDING_EXPERIENCE_WAIT_MS = 1_500;

/**
 * Wiring for `/onboarding`: which intro to show and its slides for the
 * member's market. The decisions are pure (`resolveOnboardingExperience`,
 * `buildWelcomeModel`, `legacyOnboardingCards`); this only supplies inputs.
 *
 * `null` while the intro is not decided yet: the caller renders nothing
 * distinctive (no screen, no telemetry session) until it is.
 *
 * The experience is latched once, on the first answer that knows the
 * market's Welcome 2.0 toggle: a network or persisted app-chrome answer. The
 * gate may open this route on the compiled first-run seed (owner decision 7),
 * which only switches `feature.onboarding` on, so a fresh install waits for
 * the GET here — at most ONBOARDING_EXPERIENCE_WAIT_MS — and only then falls
 * back to the seed (today's intro). It stops waiting early when this session's
 * GET has already resolved without an answer (`fetched` on the seed: offline),
 * because nothing better is coming. A refetch that lands after the latch must
 * not swap the screen under the member. The slides are not latched: if the
 * member changes region from the language sheet, the partner logos, the brand
 * count and the quests mention follow the new market, so a slide never claims
 * another market's brands.
 *
 * Market: the same one app-chrome is keyed by (session market, else the
 * region), so the slides and the chrome answer agree.
 */
export function useOnboardingExperience(): OnboardingExperienceState | null {
  const shell = useCustomerShellVariant();
  const { chrome, source, fetched } = useSessionAppChromeStatus();
  const session = useMobileSessionSnapshot();
  const { region } = useRegion();
  const market = resolveBottomNavMarket(
    typeof session?.market === "string" ? session.market : undefined,
    region,
  );
  // A real answer, or none coming: this session's GET resolved on the seed.
  const answered = source !== "seed" || fetched === true;
  const decide = (): OnboardingExperience =>
    resolveOnboardingExperience({
      welcomeV2: chrome.features.welcome_v2,
      shell,
    });
  const [latched, setLatched] = useState<OnboardingExperience | null>(() =>
    answered ? decide() : null,
  );
  const [waitElapsed, setWaitElapsed] = useState(false);
  const kind = latched ?? (answered || waitElapsed ? decide() : null);
  // Latch during render (React re-renders before committing), so the first
  // committed frame already shows the decided screen.
  if (latched === null && kind !== null) setLatched(kind);
  const deciding = kind === null;
  useEffect(() => {
    if (!deciding) return;
    const timer = setTimeout(
      () => setWaitElapsed(true),
      ONBOARDING_EXPERIENCE_WAIT_MS,
    );
    return () => clearTimeout(timer);
  }, [deciding]);
  const questsLive = chrome.features.quest === "live";
  const brandCount = useWelcomeBrandCount(market);
  const cards = useMemo(
    () =>
      kind === null
        ? []
        : kind === "welcome_v2"
          ? welcomeCards(buildWelcomeModel({ market, questsLive, brandCount }))
          : legacyOnboardingCards(market, { dappStore: isDappStoreBuild() }),
    [brandCount, kind, market, questsLive],
  );
  return kind === null ? null : { kind, cards };
}
