import { Redirect } from "expo-router";
import { ObserveInteractiveMarker } from "expo-observe";

import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { CustomerWalletScreen } from "@mobile/screens/CustomerWalletScreen";

export default function WalletRoute() {
  const { isAuthed, ready } = useAuthGuardSession();

  // `/wallet` self-guards like the profile tab: keep the route in the root stack
  // for unauthenticated users so `<Redirect>` can land on `/login?callbackUrl=/wallet`
  // instead of expo-router falling back to home when the screen is Stack.Protected-only.
  // Show a neutral loading placeholder while the session hydrates instead of a blank
  // screen — mirrors the Profile tab and avoids a blank Wallet flash on cold start.
  if (!ready) {
    return <CustomerRouteState testID="wallet-loading" variant="loading" />;
  }

  if (!isAuthed) {
    return <Redirect href={(buildProtectedLoginRedirect("/wallet") ?? "/login") as never} />;
  }

  return (
    <>
      <CustomerWalletScreen />
      {/* EAS Observe TTI: `/wallet` is a cold-start landing in its own right — LINE and
          Telegram Mini App handoffs and shared deep links open it directly. Marked only
          on this branch: the `!ready` branch above is a loading placeholder (not
          interactive), and the unauthenticated branch redirects to `/login`, which marks
          its own TTI. Fire-once on mount. */}
      <ObserveInteractiveMarker />
    </>
  );
}
