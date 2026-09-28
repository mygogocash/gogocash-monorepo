import { Redirect, useLocalSearchParams } from "expo-router";
import { ObserveInteractiveMarker } from "expo-observe";

import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { chatReturnPath } from "@mobile/chat/supportChatLinks";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { CustomerWalletScreen } from "@mobile/screens/CustomerWalletScreen";
import {
  CustomerActivityV2Screen,
  messageModuleRouteTitle,
} from "@mobile/screens/v2/activity/CustomerActivityV2Screen";
import { CustomerMenuScreen } from "@mobile/navigation/CustomerMenuScreen";
import { parseActivityHubTab } from "@mobile/screens/v2/activity/messages/activityMessagesModel";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";

export default function WalletRoute() {
  // The title is the v2 first-paint skeleton's (the Message module, or
  // Activity without Messages); legacy renders its content directly.
  return (
    <CustomerMenuScreen title={messageModuleRouteTitle()}>
      <WalletContent />
    </CustomerMenuScreen>
  );
}

function WalletContent() {
  // v2 (phone/tablet only; desktop always reads "legacy") swaps the screen and
  // nothing else: the auth guard, loading state and redirect below are shared.
  const variant = useCustomerShellVariant();
  const { isAuthed, ready } = useAuthGuardSession();
  // `?tab=messages` and a mapped `?src=` survive the login round trip (in-app
  // support chat plan §8.2); anything else in the link is dropped.
  const params = useLocalSearchParams<{ tab?: string | string[]; src?: string | string[] }>();

  // `/wallet` self-guards like the profile tab: keep the route in the root stack
  // for unauthenticated users so `<Redirect>` can land on `/login?callbackUrl=/wallet`
  // instead of expo-router falling back to home when the screen is Stack.Protected-only.
  // Show a neutral loading placeholder while the session hydrates instead of a blank
  // screen — mirrors the Profile tab and avoids a blank Wallet flash on cold start.
  if (!ready) {
    return <CustomerRouteState testID="wallet-loading" variant="loading" />;
  }

  if (!isAuthed) {
    // v2 Promos is public (it is `/coupons`): a guest asking for it gets it
    // there instead of a sign-in. The login allowlist is unchanged.
    if (variant === "v2" && parseActivityHubTab(params.tab) === "promos") {
      return <Redirect href="/coupons" />;
    }
    return (
      <Redirect
        href={(buildProtectedLoginRedirect(chatReturnPath("/wallet", params)) ?? "/login") as never}
      />
    );
  }

  return (
    <>
      {variant === "v2" ? <CustomerActivityV2Screen /> : <CustomerWalletScreen />}
      {/* EAS Observe TTI: `/wallet` is a cold-start landing in its own right — LINE and
          Telegram Mini App handoffs and shared deep links open it directly. Marked only
          on this branch: the `!ready` branch above is a loading placeholder (not
          interactive), and the unauthenticated branch redirects to `/login`, which marks
          its own TTI. Fire-once on mount. */}
      <ObserveInteractiveMarker />
    </>
  );
}
