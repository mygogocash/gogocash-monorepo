import { Redirect, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";

import { resolveMobileSessionAccountScope } from "@mobile/auth/session";
import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { holdSupportContextForLogin } from "@mobile/chat/supportChatContextHandoff";
import { chatReturnPath, parseSupportContextParam } from "@mobile/chat/supportChatLinks";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { isSupportChatEnabled } from "@mobile/config/featureFlags";
import { useSessionAppChromeStatus } from "@mobile/navigation/appChrome";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { isDesignMixOn } from "@mobile/design/designMix";
import { resolveChatGate } from "@mobile/screens/v2/activity/messages/activityMessagesModel";
import { SupportThreadScreenV2 } from "@mobile/screens/v2/activity/support/SupportThreadScreenV2";

/**
 * The member's support thread (in-app support chat plan §10.4). Self-guards
 * like `/wallet` so a push tap or LINE link on a cold start lands on
 * `/login?callbackUrl=/wallet/support` instead of being dropped. The link's
 * mapped `?src=` rides along (allowlisted and re-validated), so a LINE
 * rich-menu member returns to the thread after login and is counted as
 * `entry_point: line_rich_menu` (S13). A `?context=` record id never goes into
 * the login URL: it is held for the round trip and the thread attaches it.
 *
 * The thread exists only in the v2 shell, behind `EXPO_PUBLIC_ENABLE_SUPPORT_CHAT`
 * and the market's `feature.support_chat` slot; anything else goes to `/wallet`
 * (the legacy wallet is untouched). While the market's chrome is still loading
 * the route waits, because the compiled default for support chat is Off.
 */
export default function WalletSupportRoute() {
  const { isAuthed, ready } = useAuthGuardSession();
  const variant = useCustomerShellVariant();
  const params = useLocalSearchParams<{ src?: string | string[]; context?: string | string[] }>();
  const contextParam = params.context;
  const signedOut = ready && !isAuthed;
  useEffect(() => {
    if (signedOut) holdSupportContextForLogin(parseSupportContextParam(contextParam));
  }, [contextParam, signedOut]);

  if (!ready) {
    return <CustomerRouteState testID="wallet-support-loading" variant="loading" />;
  }

  if (!isAuthed) {
    return (
      <Redirect
        href={
          (buildProtectedLoginRedirect(chatReturnPath("/wallet/support", params)) ?? "/login") as never
        }
      />
    );
  }

  if ((variant !== "v2" && !isDesignMixOn("supportChat")) || !isSupportChatEnabled()) {
    return <Redirect href={"/wallet" as never} />;
  }

  return <GatedSupportThread />;
}

function GatedSupportThread() {
  const { chrome, settled } = useSessionAppChromeStatus();
  const session = useMobileSessionSnapshot();
  const gate = resolveChatGate(true, chrome.features.support_chat, settled);
  if (gate === "pending") {
    return <CustomerRouteState testID="wallet-support-loading" variant="loading" />;
  }
  if (gate === "off") return <Redirect href={"/wallet" as never} />;
  // Keyed by account: another member signing in gets a fresh, empty thread
  // (no message, outbox entry or draft carries over; T13).
  return <SupportThreadScreenV2 key={resolveMobileSessionAccountScope(session) ?? "session-pending"} />;
}
