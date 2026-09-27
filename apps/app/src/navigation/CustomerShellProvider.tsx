import {
  createContext,
  useContext,
  useState,
  type PropsWithChildren,
} from "react";
import { useWindowDimensions } from "react-native";
import { getUiFlag } from "@mobile/analytics/uiFlags";
import { getResponsiveHomeLayoutMetrics } from "@mobile/design/webDesignParity";
import {
  resolveCustomerShellVariant,
  type CustomerShellVariant,
} from "./customerShellVariant";

export const CustomerShellContext =
  createContext<CustomerShellVariant>("legacy");

/** Read once per app launch, outside the keyed account tree. Late flag loading,
 * login, and consent changes take effect on the next launch, never mid-journey.
 * Without an available consented SDK flag, retain the shipped legacy shell.
 */
function readLaunchVariant(): CustomerShellVariant {
  if (__DEV__ && process.env.EXPO_PUBLIC_CUSTOMER_SHELL_PREVIEW === "v2")
    return "v2";
  return resolveCustomerShellVariant(
    getUiFlag("customer-shell-v2", "legacy", ["legacy", "v2"]),
  );
}

export function CustomerShellProvider({
  children,
  ready = true,
}: PropsWithChildren<{ ready?: boolean }>) {
  const [variant, setVariant] = useState<CustomerShellVariant | null>(() =>
    ready ? readLaunchVariant() : null,
  );
  // Resolve at the first ready render, before routes paint. This provider sits
  // outside both the auth bootstrap and the native consent/vendor subtree.
  if (ready && variant === null) setVariant(readLaunchVariant());
  return (
    <CustomerShellContext.Provider value={variant ?? "legacy"}>
      {children}
    </CustomerShellContext.Provider>
  );
}

export function useCustomerShellVariant(): CustomerShellVariant {
  const variant = useContext(CustomerShellContext);
  const { width } = useWindowDimensions();
  return getResponsiveHomeLayoutMetrics(width).isDesktop ? "legacy" : variant;
}
