import { useRouter } from "expo-router";
import { ObserveInteractiveMarker } from "expo-observe";
import { useEffect } from "react";

import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { deferRootNavigation } from "@mobile/navigation/deferRootNavigation";
import { profileTabSignsInInPlace } from "@mobile/navigation/profileTabSignIn";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { CustomerProfileScreen } from "@mobile/screens/CustomerProfileScreen";

export default function ProfileRoute() {
  const router = useRouter();
  const { isAuthed, ready } = useAuthGuardSession();
  const loginHref = buildProtectedLoginRedirect("/profile") ?? "/login";
  // New sign-in design: sign in right here, inside (tabs), so the dock stays.
  const signInInTab = profileTabSignsInInPlace();

  // `/profile` lives inside `(tabs)`. `<Redirect>` cannot push the root-stack
  // `/login` screen from a tab scene on native (blank tab). `router.replace`
  // targets the root navigator, same pattern as logout in `useMobileLogout`.
  useEffect(() => {
    if (!ready || isAuthed || signInInTab) {
      return;
    }

    return deferRootNavigation(() => router.replace(loginHref as never));
  }, [ready, isAuthed, loginHref, router, signInInTab]);

  // While the native session is still hydrating, show a neutral loading state — never the
  // "Sign in required" card (a logged-in user would see a false auth-failure flash on cold
  // start) and never a blank tab (the original Android logged-out bottom-nav dead end).
  if (!ready) {
    return <CustomerRouteState testID="profile-loading" variant="loading" />;
  }

  if (!isAuthed && signInInTab) {
    return <CustomerAuthScreen callbackUrl="/profile" inTabs mode="login" />;
  }

  if (!isAuthed) {
    return (
      <CustomerRouteState
        action={{
          href: loginHref,
          label: "Sign in",
        }}
        testID="profile-auth-guard"
        title="Sign in required"
        variant="unauthenticated"
      />
    );
  }

  return (
    <>
      <CustomerProfileScreen />
      {/* EAS Observe TTI: marked only on the authenticated branch. The `!ready` branch is
          a loading placeholder, and the `!isAuthed` branch is a transient card that
          router.replace()s to /login — which marks its own TTI. Marking either would
          record a screen the customer never actually got to use. Fire-once on mount. */}
      <ObserveInteractiveMarker />
    </>
  );
}
