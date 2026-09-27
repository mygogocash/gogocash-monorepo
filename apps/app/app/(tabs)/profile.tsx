import { useRouter } from "expo-router";
import { ObserveInteractiveMarker } from "expo-observe";
import { useEffect } from "react";

import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { deferRootNavigation } from "@mobile/navigation/deferRootNavigation";
import { CustomerProfileScreen } from "@mobile/screens/CustomerProfileScreen";
import { CustomerMenuScreen } from "@mobile/navigation/CustomerMenuScreen";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { CustomerMeV2Screen } from "@mobile/screens/v2/me/CustomerMeV2Screen";

export default function ProfileRoute() {
  const router = useRouter();
  const { isAuthed, ready } = useAuthGuardSession();
  // v2 (phone/tablet shell) swaps only the authenticated content; desktop and
  // legacy keep CustomerProfileScreen and every guard below is shared.
  const shellVariant = useCustomerShellVariant();
  const loginHref = buildProtectedLoginRedirect("/profile") ?? "/login";

  // `/profile` lives inside `(tabs)`. `<Redirect>` cannot push the root-stack
  // `/login` screen from a tab scene on native (blank tab). `router.replace`
  // targets the root navigator, same pattern as logout in `useMobileLogout`.
  useEffect(() => {
    if (!ready || isAuthed) {
      return;
    }

    return deferRootNavigation(() => router.replace(loginHref as never));
  }, [ready, isAuthed, loginHref, router]);

  // While the native session is still hydrating, show a neutral loading state — never the
  // "Sign in required" card (a logged-in user would see a false auth-failure flash on cold
  // start) and never a blank tab (the original Android logged-out bottom-nav dead end).
  if (!ready) {
    return <CustomerRouteState testID="profile-loading" variant="loading" />;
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
    <CustomerMenuScreen title="Me">
      {shellVariant === "v2" ? <CustomerMeV2Screen /> : <CustomerProfileScreen />}
      {/* EAS Observe TTI: marked only on the authenticated branch. The `!ready` branch is
          a loading placeholder, and the `!isAuthed` branch is a transient card that
          router.replace()s to /login — which marks its own TTI. Marking either would
          record a screen the customer never actually got to use. Fire-once on mount. */}
      <ObserveInteractiveMarker />
    </CustomerMenuScreen>
  );
}
