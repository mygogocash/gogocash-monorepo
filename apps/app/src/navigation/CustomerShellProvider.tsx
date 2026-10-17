import { createContext, useContext } from "react";
import { useWindowDimensions } from "react-native";

import { getResponsiveHomeLayoutMetrics } from "@mobile/design/webDesignParity";

/*
 * The smallest piece of gogocash-v2's CustomerShellProvider the design mix needs.
 *
 * In v2, the goLink piece puts the new GoLink sheet on the old base by wrapping
 * /golink in `CustomerShellContext` with "v2", and CustomerGoLinkScreen reads
 * `useCustomerShellVariant()`. Only that context and its hook come over: v2's
 * launch-time shell source (app-chrome `customer.shell`, the remembered answer,
 * the `customer-shell-v2` experiment, the launch hold) and the provider that
 * sets it are the GoGoCash 2.0 shell, which the design mix does not port. With
 * nothing setting the context, every screen reads "legacy", as today.
 */
export type CustomerShellVariant = "legacy" | "v2";

export const CustomerShellContext =
  createContext<CustomerShellVariant>("legacy");

export function useCustomerShellVariant(): CustomerShellVariant {
  const variant = useContext(CustomerShellContext);
  const { width } = useWindowDimensions();
  return getResponsiveHomeLayoutMetrics(width).isDesktop ? "legacy" : variant;
}
