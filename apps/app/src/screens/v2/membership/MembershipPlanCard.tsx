import { Pressable, StyleSheet, View } from "react-native";

import type { GoGoPassBillingPeriod } from "@mobile/billing/revenuecatClient.types";
import { PillTabs } from "@mobile/components/v2/PillTabs";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { v2Shape, v2Space, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

import type {
  MembershipErrorNotice,
  MembershipPlanPresentation,
} from "./membershipPaywallModel";
import { MembershipInlineNotice } from "./MembershipStateCard";
import { MembershipTrialTimeline } from "./MembershipTrialTimeline";

/*
 * Period toggle, plan card, trial timeline, disclosure and CTA (brief section 3).
 *
 * Accessibility contract (200% text, screen readers):
 *  - No line clamp and no font-scale cap on the price, disclosure or CTA:
 *    they wrap instead. The billed amount is the largest text on the card.
 *  - The price row reads as one phrase ("{store price} per month").
 *  - The disclosure sits directly before the CTA, so focus order is
 *    disclosure -> CTA and nobody reaches the button before the terms.
 */
export function MembershipPlanCard({
  busy,
  disabled,
  notice,
  onCheckStatus,
  onPurchase,
  onSelectPeriod,
  presentation,
}: {
  /** Checkout itself is starting: the CTA says so. */
  readonly busy: boolean;
  /**
   * Another membership action runs (a restore, a status check): the CTA is
   * disabled but keeps its label, never claiming a checkout nobody started.
   */
  readonly disabled: boolean;
  readonly notice: MembershipErrorNotice | null;
  readonly onCheckStatus: () => void;
  readonly onPurchase: () => void;
  readonly onSelectPeriod: (period: GoGoPassBillingPeriod) => void;
  readonly presentation: MembershipPlanPresentation;
}) {
  const tc = useCopy();
  const styles = useThemedStyles(createMembershipPlanCardStyles);
  const inactive = busy || disabled;
  const periodOptions = presentation.periods.map((period) => ({
    id: period,
    label: period === "monthly" ? tc("Monthly") : tc("Yearly"),
  }));

  return (
    <SurfaceCard style={styles.card} testID="membership-v2-plan">
      {periodOptions.length > 1 ? (
        <PillTabs
          accessibilityLabel={tc("Billing period")}
          onChange={onSelectPeriod}
          options={periodOptions}
          testID="membership-v2-period"
          value={presentation.selected}
        />
      ) : null}

      <View
        accessibilityLabel={presentation.priceAccessibilityLabel}
        accessible
        style={styles.priceRow}
        testID="membership-v2-price"
      >
        <Text style={styles.price}>{presentation.priceLabel}</Text>
        <Text style={styles.period}>{presentation.periodLabel}</Text>
      </View>
      {presentation.savingsLabel ? (
        <Text style={styles.savings} testID="membership-v2-savings">
          {presentation.savingsLabel}
        </Text>
      ) : null}

      {presentation.timeline ? (
        <MembershipTrialTimeline
          note={presentation.trialBenefitNote}
          rows={presentation.timeline}
        />
      ) : null}

      <Text style={styles.disclosure} testID="membership-v2-disclosure">
        {presentation.disclosure}
      </Text>
      <Pressable
        accessibilityLabel={presentation.ctaLabel}
        accessibilityRole="button"
        accessibilityState={{ busy, disabled: inactive }}
        disabled={inactive}
        onPress={onPurchase}
        style={[styles.cta, inactive ? styles.ctaBusy : null]}
        testID="membership-v2-cta"
      >
        <Text style={styles.ctaLabel}>
          {busy ? tc("Starting secure checkout…") : presentation.ctaLabel}
        </Text>
      </Pressable>

      {notice ? (
        <MembershipInlineNotice notice={notice} onCheckStatus={onCheckStatus} />
      ) : null}
    </SurfaceCard>
  );
}

function createMembershipPlanCardStyles(colors: ThemeColors) {
  const surfaces = v2Surfaces(colors);
  return StyleSheet.create({
    card: {
      gap: v2Space.md,
      padding: v2Space.md,
    },
    priceRow: {
      alignItems: "baseline",
      columnGap: v2Space.xs,
      flexDirection: "row",
      flexWrap: "wrap",
    },
    price: {
      ...v2Type.display,
      color: surfaces.inkStrong,
    },
    period: {
      ...v2Type.body,
      color: colors.muted,
    },
    savings: {
      ...v2Type.label,
      color: colors.accentSoft,
    },
    disclosure: {
      ...v2Type.caption,
      color: colors.muted,
    },
    cta: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: v2Shape.pill,
      justifyContent: "center",
      minHeight: 52,
      paddingHorizontal: v2Space.md,
      paddingVertical: v2Space.sm,
    },
    ctaBusy: {
      opacity: 0.7,
    },
    ctaLabel: {
      ...v2Type.title,
      color: colors.onPrimary,
      textAlign: "center",
    },
  });
}
