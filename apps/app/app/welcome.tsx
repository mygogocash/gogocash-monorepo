import { Redirect } from "expo-router";

import { isDesignMixOn } from "@mobile/design/designMix";
import { NewMemberRoute } from "@mobile/screens/guide/newMember/NewMemberRoute";

/**
 * The page a newly created account lands on after sign-up, when the design
 * mix's new-member page (design A, owner picked 2026-10-09) is on: the sign-in
 * screen sends a new account here (see `resolveDefaultPostLoginPath`) and sets
 * the one-shot latch (`youreInLatch.ts`) the page spends on mount.
 *
 * It self-guards rather than sitting in Stack.Protected, and it is unguarded in
 * the route catalog on purpose: a signed-out visitor is sent to Home, never to
 * `/login?callbackUrl=/welcome`, which would greet a returning member as new
 * (routeGuard refuses `/welcome` as a callback for the same reason).
 *
 * With the piece off nothing links here, and a visit goes Home. The switch is
 * fixed per build, so the two branches never swap hooks under a mounted screen.
 */
export default function WelcomeRoute() {
  return isDesignMixOn("guideNewMember") ? (
    <NewMemberRoute />
  ) : (
    <Redirect href="/" />
  );
}
