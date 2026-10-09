import { useEffect, useState } from "react";
import { Redirect, useRouter } from "expo-router";

import { wasPendingReferralConsumed } from "@mobile/auth/pendingReferral";
import { isDesignMixOn } from "@mobile/design/designMix";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { useSessionAppChromeStatus } from "@mobile/navigation/appChrome";
import { useFocusedConsentPromptBlocker } from "@mobile/pdpa/useFocusedConsentPromptBlocker";
import { NameInviterCard } from "@mobile/referral/NameInviterCard";
import { resolveHomeGreetingName } from "@mobile/screens/home/homeGreeting";
import { useTapGuard } from "@mobile/screens/v2/auth/useTapGuard";
import { NewMemberRoute } from "@mobile/screens/guide/newMember/NewMemberRoute";
import { YoureInV2View } from "@mobile/screens/v2/auth/YoureInV2View";
import { peekYoureInDue, spendYoureInDue } from "@mobile/screens/v2/auth/youreInLatch";

/**
 * "You're in" (Welcome & Get started, D6). A newly created account lands here
 * after sign-up when it had no intent to resume and the market's
 * `feature.welcome_v2` is live (see `resolveDefaultPostLoginPath`).
 *
 * Thin by design: the route owns the session and flag checks and navigation,
 * the view owns the page. It self-guards rather than sitting in
 * Stack.Protected, and it is unguarded in the route catalog on purpose: a
 * signed-out visitor (or a market with the flag off) is sent to Home, never to
 * `/login?callbackUrl=/welcome`, which would greet a returning member as new
 * (routeGuard refuses `/welcome` as a callback for the same reason).
 *
 * Only the sign-in that created the account opens it: the sign-in screen sets
 * a one-shot latch (`youreInLatch.ts`) and this route spends it on mount. A
 * returning member arriving by link, deep link or reload has no latch and goes
 * to Home.
 */
export default function WelcomeRoute() {
  // Local design mix only (dev builds; owner picked design A 2026-10-09): the
  // new-member page in place of "You're in". The switch is fixed per build, so
  // the two routes never swap hooks under a mounted screen.
  return isDesignMixOn("guideNewMember") ? <NewMemberRoute /> : <YoureInRoute />;
}

function YoureInRoute() {
  const router = useRouter();
  const { isAuthed, ready } = useAuthGuardSession();
  const session = useMobileSessionSnapshot();
  const { chrome, settled, source, fetched } = useSessionAppChromeStatus();
  const welcomeLive = chrome.features.welcome_v2 === "live";
  // The latch below is spent on mount, so this route decides exactly once. The
  // compiled launch seed settles at once but says nothing about Welcome 2.0
  // (appChrome.ts: only `features.onboarding` is on), so it is not an answer
  // yet: wait for this launch's GET unless a real answer is already here.
  const chromeDecidable = settled && (source !== "seed" || fetched);
  // One navigation for the whole screen, whichever CTA is tapped first: a
  // double tap would push the payout screen twice (Expo Router pushes a new
  // screen on every push call), and Start shopping then Set up payout would
  // stack the payout screen over Home.
  const guardNavigation = useTapGuard();
  // Read once per mount, spent after the first commit, so a re-render keeps
  // the answer and a second visit does not.
  const [justRegistered] = useState(peekYoureInDue);
  // Did this signup spend an invite link's referral at /auth/register? Read
  // once with the latch. A friend who came by a link already named their
  // inviter; everyone else is asked "Did a friend invite you?" (owner
  // 2026-09-29), which replaced the typed code field on sign-in.
  const [arrivedByInviteLink] = useState(wasPendingReferralConsumed);
  useEffect(() => {
    if (justRegistered) spendYoureInDue();
  }, [justRegistered]);
  // The first-run consent alert never lands on top of this screen (brief §5),
  // while it is the focused screen (not while the payout screen covers it).
  useFocusedConsentPromptBlocker();

  if (!justRegistered) {
    return <Redirect href={"/" as never} />;
  }

  // Wait for both answers rather than flash Home or the greeting. A cached
  // chrome answer (the sign-in screen read it a moment ago) is immediate.
  if (!ready || (!welcomeLive && !chromeDecidable)) {
    return <CustomerRouteState testID="welcome-loading" variant="loading" />;
  }

  if (!isAuthed || !welcomeLive) {
    return <Redirect href={"/" as never} />;
  }

  return (
    <YoureInV2View
      firstName={resolveHomeGreetingName(
        typeof session?.username === "string" ? session.username : undefined,
      )}
      inviterSlot={arrivedByInviteLink ? null : <NameInviterCard source="post_signup" />}
      onSetUpPayout={() => guardNavigation(() => router.push("/method/create" as never))}
      onStartShopping={() => guardNavigation(() => router.replace("/" as never))}
    />
  );
}
