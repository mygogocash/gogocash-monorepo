import RevenueCatUI, {
  PURCHASE_LOGIC_RESULT,
  type PurchaseLogicResult,
} from "react-native-purchases-ui";

import { isGoGoPassEnabled } from "@mobile/config/featureFlags";
import type { GoGoPassPaywallProps } from "./GoGoPassPaywall.types";
import type { GoGoPassBillingPeriod } from "./revenuecatClient.types";

export const isGoGoPassPaywallSupported = true;

// The paywall may only sell the two GoGoPass periods. Anything else in the
// offering fails closed instead of purchasing outside the server contract.
const PAYWALL_PACKAGE_PERIODS: Readonly<
  Partial<Record<string, GoGoPassBillingPeriod>>
> = {
  ANNUAL: "annual",
  MONTHLY: "monthly",
};

export function GoGoPassPaywall({
  onDismiss,
  performPurchase,
  performRestore,
  style,
}: GoGoPassPaywallProps) {
  if (!isGoGoPassEnabled()) return null;
  return (
    <RevenueCatUI.Paywall
      onDismiss={onDismiss}
      purchaseLogic={{
        performPurchase: async ({
          packageToPurchase,
        }): Promise<PurchaseLogicResult> => {
          const period =
            PAYWALL_PACKAGE_PERIODS[packageToPurchase.packageType];
          if (!period) return { result: PURCHASE_LOGIC_RESULT.ERROR };
          const outcome = await performPurchase(period);
          if (outcome === "active" || outcome === "already_active") {
            return { result: PURCHASE_LOGIC_RESULT.SUCCESS };
          }
          if (outcome === "cancelled") {
            return { result: PURCHASE_LOGIC_RESULT.CANCELLATION };
          }
          return { result: PURCHASE_LOGIC_RESULT.ERROR };
        },
        performRestore: async (): Promise<PurchaseLogicResult> =>
          (await performRestore())
            ? { result: PURCHASE_LOGIC_RESULT.SUCCESS }
            : { result: PURCHASE_LOGIC_RESULT.ERROR },
      }}
      style={style}
    />
  );
}
