import type { StyleProp, ViewStyle } from "react-native";

export type GoGoPassBrandedCheckoutProps = {
  annualSelected: boolean;
  /** When set, the checkout shows a Close control that leaves without buying. */
  onDismiss?: () => void;
  onPurchase: () => void | Promise<void>;
  /** Apple-required restore, on the paywall itself (#1867). */
  onRestore?: () => void | Promise<void>;
  onSelectAnnual: () => void;
  onSelectMonthly: () => void;
  purchaseBusy?: boolean;
  restoreBusy?: boolean;
  /** Hide the priced CTA when checkout is not available. Plan cards stay. */
  showPurchaseAction?: boolean;
  style?: StyleProp<ViewStyle>;
};
