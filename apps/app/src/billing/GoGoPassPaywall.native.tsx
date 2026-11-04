import { useState } from "react";

import { isGoGoPassEnabled } from "@mobile/config/featureFlags";
import { playHaptic } from "@mobile/lib/hapticMoment";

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
        // The tap that spends real money gets the harder knock (haptic language, 2026-10-24).
        playHaptic("commit");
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
        // Picking the other plan is a selection change, not a press; the picked one is silent.
        if (!annualSelected) playHaptic("segmentChange");
        setAnnualSelected(true);
      }}
      onSelectMonthly={() => {
        if (annualSelected) playHaptic("segmentChange");
        setAnnualSelected(false);
      }}
      purchaseBusy={purchaseBusy}
      restoreBusy={restoreBusy}
      style={style}
    />
  );
}
