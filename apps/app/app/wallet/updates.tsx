import { Redirect } from "expo-router";

import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { isChatHubEnabled } from "@mobile/config/featureFlags";
import { useSessionAppChromeStatus } from "@mobile/navigation/appChrome";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { isDesignMixOn } from "@mobile/design/designMix";
import { resolveChatGate } from "@mobile/screens/v2/activity/messages/activityMessagesModel";
import { UpdatesFeedScreenV2 } from "@mobile/screens/v2/activity/messages/UpdatesFeedScreenV2";

/**
 * "GoGoCash updates" (in-app support chat plan §10.3). Self-guards like
 * `/wallet` so a push tap or shared link on a cold start lands on
 * `/login?callbackUrl=/wallet/updates` instead of being dropped.
 *
 * The feed exists only in the v2 shell, behind `EXPO_PUBLIC_ENABLE_CHAT_HUB`
 * and the market's `feature.chat` slot. Anything else goes to `/wallet`
 * (the legacy wallet is untouched). While the market's chrome is still
 * loading the route waits, because the compiled default for chat is Off.
 */
export default function WalletUpdatesRoute() {
  const { isAuthed, ready } = useAuthGuardSession();
  const variant = useCustomerShellVariant();

  if (!ready) {
    return <CustomerRouteState testID="wallet-updates-loading" variant="loading" />;
  }

  if (!isAuthed) {
    return (
      <Redirect
        href={(buildProtectedLoginRedirect("/wallet/updates") ?? "/login") as never}
      />
    );
  }

  if ((variant !== "v2" && !isDesignMixOn("updatesHub")) || !isChatHubEnabled()) {
    return <Redirect href={"/wallet" as never} />;
  }

  return <GatedUpdatesFeed />;
}

function GatedUpdatesFeed() {
  const { chrome, settled } = useSessionAppChromeStatus();
  const gate = resolveChatGate(true, chrome.features.chat, settled);
  if (gate === "pending") {
    return <CustomerRouteState testID="wallet-updates-loading" variant="loading" />;
  }
  if (gate === "off") return <Redirect href={"/wallet" as never} />;
  return <UpdatesFeedScreenV2 />;
}
