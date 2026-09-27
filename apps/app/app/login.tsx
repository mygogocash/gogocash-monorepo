import { useState } from "react";
import { ObserveInteractiveMarker } from "expo-observe";

import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { useSessionAppChrome } from "@mobile/navigation/appChrome";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { CustomerMenuScreen } from "@mobile/navigation/CustomerMenuScreen";
import { useFocusedConsentPromptBlocker } from "@mobile/pdpa/useFocusedConsentPromptBlocker";

export default function LoginRoute() {
  const variant = useCustomerShellVariant();
  const chrome = useSessionAppChrome();
  /*
   * Welcome & Get started: the merged "Log in or sign up" screen, "You're in"
   * after sign-up and the returning-member greeting, only on the v2 shell in a
   * market whose `feature.welcome_v2` is live. Decided once per visit: a late
   * chrome answer must not rebuild the form under a member who is typing, so a
   * cold start that has not heard from the API yet gets today's screen (the
   * flag fails closed). The cached answer from Home is there on first render.
   */
  const [welcomeV2] = useState(
    () => variant === "v2" && chrome.features.welcome_v2 === "live",
  );
  // The first-run consent alert never lands on sign-in (brief §5): it waits
  // for Home, whichever shell or form this is. Only while focused: a /login
  // left in the stack by a double push must not hold it all session.
  useFocusedConsentPromptBlocker();
  const screen = (
    <>
      <CustomerAuthScreen mode="login" presentation={variant} welcomeV2={welcomeV2 && variant === "v2"} />
      {/* EAS Observe TTI: `/login` is a real cold-start entry point — the fallback
          target for every denied protected route (see the declaration-order note in
          app/_layout.tsx) as well as a direct landing. The form has no data gate, and
          AppProviders finished fonts + session hydration before this mounts, so mount
          IS the interactive moment. Fire-once on mount. */}
      <ObserveInteractiveMarker />
    </>
  );
  // Welcome v2 sign-in is a full-screen step with its own Close, so it skips
  // the menu wrapper that hosts the tab bar. Keyed on the latched value only,
  // so the tree (and anything typed) never remounts mid-visit.
  return welcomeV2 ? screen : <CustomerMenuScreen title="Sign in">{screen}</CustomerMenuScreen>;
}
