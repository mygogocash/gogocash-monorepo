import type { StyleProp, ViewStyle } from "react-native";

import type { GoGoPassBillingPeriod } from "./revenuecatClient.types";
import type { GoGoPassPurchaseOutcome } from "./useGoGoPassPurchase";

export type GoGoPassPaywallProps = {
  /** Fired when the user dismisses the paywall. */
  onDismiss?: () => void;
  /**
   * Runs the app's own purchase flow (server permits, identity and price
   * assertions, reconciliation). The paywall never purchases on its own.
   */
  performPurchase: (
    period: GoGoPassBillingPeriod,
  ) => Promise<GoGoPassPurchaseOutcome>;
  /** Runs the app's own restore flow. Resolves true on success. */
  performRestore: () => Promise<boolean>;
  style?: StyleProp<ViewStyle>;
};
