import { ObserveInteractiveMarker } from "expo-observe";

import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { CustomerMenuScreen } from "@mobile/navigation/CustomerMenuScreen";

export default function LoginRoute() {
  const variant = useCustomerShellVariant();
  return (
    <CustomerMenuScreen title="Sign in">
      <CustomerAuthScreen mode="login" presentation={variant} />
      {/* EAS Observe TTI: `/login` is a real cold-start entry point — the fallback
          target for every denied protected route (see the declaration-order note in
          app/_layout.tsx) as well as a direct landing. The form has no data gate, and
          AppProviders finished fonts + session hydration before this mounts, so mount
          IS the interactive moment. Fire-once on mount. */}
      <ObserveInteractiveMarker />
    </CustomerMenuScreen>
  );
}
