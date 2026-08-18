import { useState } from "react";

import { isGoGoPassEnabled } from "@mobile/config/featureFlags";
import { haptics } from "@mobile/lib/haptics";

import { GoGoPassBrandedCheckout } from "./GoGoPassBrandedCheckout";
import type { GoGoPassPaywallProps } from "./GoGoPassPaywall.types";

export const isGoGoPassPaywallSupported = true;

export function GoGoPassPaywall({
  onDismiss,
  performPurchase,
  performRestore,
  style,
}: GoGoPassPaywallProps) {
  const [annualSelected, setAnnualSelected] = useState(true);
  const [purchaseBusy, setPurchaseBusy] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);

  if (!isGoGoPassEnabled()) return null;

  return (
    <GoGoPassBrandedCheckout
      annualSelected={annualSelected}
      onDismiss={onDismiss}
      onPurchase={async () => {
        setPurchaseBusy(true);
        try {
          await performPurchase(annualSelected ? "annual" : "monthly");
        } finally {
          setPurchaseBusy(false);
        }
      }}
      onRestore={async () => {
        setRestoreBusy(true);
        try {
          await performRestore();
        } finally {
          setRestoreBusy(false);
        }
      }}
      onSelectAnnual={() => {
        void haptics.impact();
        setAnnualSelected(true);
      }}
      onSelectMonthly={() => {
        void haptics.impact();
        setAnnualSelected(false);
      }}
      purchaseBusy={purchaseBusy}
      restoreBusy={restoreBusy}
      style={style}
    />
  );
}
