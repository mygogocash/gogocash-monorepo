import { useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import { useLocalSearchParams, usePathname } from "expo-router";

import { getUiFlag } from "@mobile/analytics/uiFlags";
import { useSessionAppChromeStatus } from "@mobile/navigation/appChrome";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import {
  ONBOARDING_FLAG_DEFAULT,
  ONBOARDING_FLAG_KEY,
  ONBOARDING_FLAG_VARIANTS,
  readOnboardingSeen,
  shouldShowOnboarding,
  type OnboardingFlag,
} from "@mobile/onboarding/onboardingSeen";

export type OnboardingGateState = "loading" | "show" | "pass";

type ReferralParams = {
  /** `buildReferralInviteUrl` — `/?referral_id=<userId>`. */
  referral_id?: string | string[];
  /** `buildReferralCodeInviteUrl` — the short link members actually share, `/?ref=<code>`. */
  ref?: string | string[];
};

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Wiring only — the decision itself is `shouldShowOnboarding`, which is pure
 * and tested as a table. This hook supplies its inputs: platform, the device
 * seen-flag (async, so `null` until read), the PostHog UI flag, the current
 * pathname, the launch URL's referral (either shape) and whether a session
 * exists (`useAuthGuardSession`, the same source the Profile tab trusts).
 *
 * Two deliberate one-shots, proven by `onboarding-gate.render.test.tsx`:
 *
 * - The flag is read ONCE, synchronously, when Home mounts — `getUiFlag`, not
 *   the `useUiFlag` subscription. `useUiFlag` starts at its safe default and
 *   re-reads after PostHog reports; subscribed here, that meant Home mounting
 *   on "off", being torn down for the loading state when the flag flipped to
 *   "on", and mounting again once the device flag resolved — on every launch,
 *   for every returning member — and a first install whose flags loaded after
 *   the consent banner being pulled off Home into the intro mid-session. A
 *   snapshot can do neither: flags cached from an earlier launch are read
 *   immediately; flags that are not there yet read as "off" for this launch,
 *   and the intro waits for the next one.
 * - The verdict is latched the first time it is decidable, so nothing that
 *   changes afterwards (the pathname as the redirect lands, a param, the
 *   session or the market's chrome resolving) can flip a mounted Home back to
 *   "loading" or re-fire the redirect.
 *
 * Mounted by the Home tab only. Deep links to any other route never call it,
 * which is what keeps an affiliate or GoGoTrack launch from landing on a tour.
 */
export function useOnboardingGate(): OnboardingGateState {
  const [seen, setSeen] = useState<boolean | null>(null);
  const [flag] = useState<OnboardingFlag>(() =>
    getUiFlag(
      ONBOARDING_FLAG_KEY,
      ONBOARDING_FLAG_DEFAULT,
      ONBOARDING_FLAG_VARIANTS,
    ),
  );
  const pathname = usePathname();
  const params = useLocalSearchParams<ReferralParams>();
  const referralId = firstParam(params.referral_id) ?? firstParam(params.ref);
  const { isAuthed, ready } = useAuthGuardSession();
  // Per-market admin toggle. `settled` is what keeps a cold launch from
  // reading the compiled default ("hidden") as a real "no" — see
  // useAppChromeStatus. A fetch that fails still settles, on that default.
  const { chrome, settled: chromeSettled } = useSessionAppChromeStatus();
  const verdict = useRef<OnboardingGateState | null>(null);

  useEffect(() => {
    // Already decided on the first render (flag off, referral, other route,
    // signed in): the device flag is not needed, so skip the store round-trip.
    if (verdict.current !== null) return;
    let active = true;
    void readOnboardingSeen().then((value) => {
      if (active) setSeen(value);
    });
    return () => {
      active = false;
    };
  }, []);

  if (verdict.current === null) {
    const decision = shouldShowOnboarding({
      platform: Platform.OS,
      seen,
      flag,
      pathname,
      referralId,
      signedIn: ready ? isAuthed : null,
      marketEnabled: chromeSettled
        ? chrome.features.onboarding === "live"
        : null,
    });
    if (decision !== null) verdict.current = decision ? "show" : "pass";
  }
  return verdict.current ?? "loading";
}
