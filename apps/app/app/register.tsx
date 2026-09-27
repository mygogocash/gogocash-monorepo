import { ObserveInteractiveMarker } from "expo-observe";

import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";

export default function RegisterRoute() {
  const variant = useCustomerShellVariant();
  return (
    <>
      <CustomerAuthScreen mode="register" presentation={variant} />
      {/* EAS Observe TTI: `/register` is reachable as a cold-start landing — invite and
          campaign links open it directly. Same reasoning as `/login`: no data gate, so
          mount is the interactive moment. Fire-once on mount. */}
      <ObserveInteractiveMarker />
    </>
  );
}
