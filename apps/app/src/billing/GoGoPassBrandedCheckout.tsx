import { useRef } from "react";
import { Check as CheckIcon, X as XIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import {
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";

import { GoGoPassMark } from "@mobile/components/GoGoPassMark";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";

import type { GoGoPassBrandedCheckoutProps } from "./GoGoPassBrandedCheckout.types";

// Same gold as GoGoPassBadge / GoGoPassMark — the premium identity, not a new palette.
const GOGOPASS_GOLD = "#D4AF37";
const GOGOPASS_GOLD_INK = "#1A1400";

export function GoGoPassBrandedCheckout({
  annualSelected,
  onDismiss,
  onPurchase,
  onRestore,
  onSelectAnnual,
  onSelectMonthly,
  purchaseBusy = false,
  restoreBusy = false,
  showPurchaseAction = true,
  style,
}: GoGoPassBrandedCheckoutProps) {
  const styles = useThemedStyles(createBrandedCheckoutStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const sideBySide = width >= mobileShellLayout.desktopBreakpoint;
  const actionLock = useRef(false);
  const controlsLocked = purchaseBusy || restoreBusy;

  const runLocked = (action?: () => void | Promise<void>) => {
    if (!action || controlsLocked || actionLock.current) return;
    actionLock.current = true;
    void Promise.resolve(action()).finally(() => {
      actionLock.current = false;
    });
  };

  return (
    <View style={[styles.root, style]}>
      <View style={styles.header}>
        <View style={styles.brandRow}>
          <GoGoPassMark marginLeft={0} size={22} tier="gogopass" />
          <Text numberOfLines={1} style={styles.brandTitle}>
            {tc("GoGoPass")}
          </Text>
        </View>
        {onDismiss ? (
          <Pressable
            accessibilityLabel={tc("Close")}
            accessibilityRole="button"
            accessibilityState={{ disabled: controlsLocked }}
            disabled={controlsLocked}
            hitSlop={8}
            onPress={onDismiss}
            style={styles.closeButton}
          >
            <XIcon
              color={colors.ink}
              size={18}
              strokeWidth={typography.iconStrokeWidth}
            />
          </Pressable>
        ) : null}
      </View>

      <View
        accessibilityLabel={tc("Billing period")}
        style={[styles.toggleRow, sideBySide ? styles.toggleRowDesktop : null]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityState={{
            disabled: controlsLocked,
            selected: !annualSelected,
          }}
          disabled={controlsLocked}
          onPress={onSelectMonthly}
          style={[
            styles.planCard,
            sideBySide ? styles.planCardDesktop : null,
            !annualSelected ? styles.planCardMonthlyActive : null,
          ]}
        >
          {!annualSelected ? (
            <View style={styles.selectedMark}>
              <CheckIcon
                color={colors.primaryDark}
                size={16}
                strokeWidth={2.4}
              />
            </View>
          ) : null}
          <Text numberOfLines={1} style={styles.planLabel}>
            {tc("Monthly")}
          </Text>
          <Text style={styles.planAmount}>{tc("฿49/mo")}</Text>
          <Text numberOfLines={3} style={styles.planHint}>
            {tc("3 months free, then ฿49/mo — cancel anytime")}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityState={{
            disabled: controlsLocked,
            selected: annualSelected,
          }}
          disabled={controlsLocked}
          onPress={onSelectAnnual}
          style={[
            styles.planCard,
            sideBySide ? styles.planCardDesktop : null,
            annualSelected ? styles.planCardAnnualActive : null,
          ]}
        >
          <Text style={styles.bestValue}>{tc("Best value")}</Text>
          {annualSelected ? (
            <View style={styles.selectedMark}>
              <CheckIcon
                color={pickThemed(colors, GOGOPASS_GOLD_INK, GOGOPASS_GOLD)}
                size={16}
                strokeWidth={2.4}
              />
            </View>
          ) : null}
          <Text numberOfLines={1} style={styles.planLabel}>
            {tc("Annual")}
          </Text>
          <Text
            style={[
              styles.planAmount,
              annualSelected ? styles.planAmountGold : null,
            ]}
          >
            {tc("฿490/yr")}
          </Text>
          <Text numberOfLines={3} style={styles.planHint}>
            {tc("3 months free, then ฿490/yr")}
          </Text>
        </Pressable>
      </View>

      <Text style={styles.annualNudge}>
        {tc(
          "New members get 3 months free. After the trial, you are billed at the selected plan price in THB.",
        )}
      </Text>

      {showPurchaseAction ? (
        <Pressable
          accessibilityLabel={tc(
            annualSelected
              ? "Start free for 3 months — then ฿490/year"
              : "Start free for 3 months — then ฿49/month",
          )}
          accessibilityRole="button"
          accessibilityState={{ busy: purchaseBusy, disabled: controlsLocked }}
          disabled={controlsLocked}
          onPress={() => runLocked(onPurchase)}
          style={styles.primaryAction}
        >
          <Text numberOfLines={1} style={styles.primaryActionText}>
            {tc(
              purchaseBusy
                ? "Starting secure checkout…"
                : annualSelected
                  ? "Start free for 3 months — then ฿490/year"
                  : "Start free for 3 months — then ฿49/month",
            )}
          </Text>
        </Pressable>
      ) : null}

      {onRestore ? (
        <Pressable
          accessibilityLabel={tc("Restore purchases")}
          accessibilityRole="button"
          accessibilityState={{ busy: restoreBusy, disabled: controlsLocked }}
          disabled={controlsLocked}
          onPress={() => runLocked(onRestore)}
          style={styles.restoreAction}
        >
          <Text style={styles.restoreActionText}>
            {tc(restoreBusy ? "Restoring…" : "Restore purchases")}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function createBrandedCheckoutStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: {
      gap: spacing.md,
    },
    header: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 44,
    },
    brandRow: {
      alignItems: "center",
      flexDirection: "row",
      flexShrink: 1,
      gap: spacing.sm,
    },
    brandTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.title,
      fontWeight: "800",
    },
    closeButton: {
      alignItems: "center",
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      height: 44,
      justifyContent: "center",
      width: 44,
    },
    toggleRow: {
      gap: spacing.md,
    },
    toggleRowDesktop: {
      alignItems: "stretch",
      flexDirection: "row",
    },
    planCard: {
      backgroundColor: pickThemed(colors, "#F7FAF8", colors.fieldMuted),
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.xs,
      padding: spacing.md,
    },
    planCardDesktop: {
      flexBasis: 0,
      flexGrow: 1,
      minWidth: 0,
    },
    planCardMonthlyActive: {
      backgroundColor: pickThemed(colors, "#EAFBF6", colors.primarySoft),
      borderColor: colors.primary,
    },
    planCardAnnualActive: {
      backgroundColor: pickThemed(colors, "#FFF8E8", "#2A2416"),
      borderColor: GOGOPASS_GOLD,
    },
    bestValue: {
      alignSelf: "flex-start",
      backgroundColor: GOGOPASS_GOLD,
      borderRadius: radii.chip,
      color: GOGOPASS_GOLD_INK,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "700",
      paddingHorizontal: spacing.sm,
      paddingVertical: 3,
    },
    selectedMark: {
      position: "absolute",
      right: spacing.md,
      top: spacing.md,
    },
    planLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "700",
    },
    planAmount: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 28,
      fontVariant: ["tabular-nums"],
      fontWeight: "700",
    },
    planAmountGold: {
      color: pickThemed(colors, "#8B6914", GOGOPASS_GOLD),
    },
    planHint: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
    },
    annualNudge: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: 18,
    },
    primaryAction: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 50,
    },
    primaryActionText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "700",
    },
    restoreAction: {
      alignItems: "center",
      justifyContent: "center",
      minHeight: 44,
    },
    restoreActionText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "600",
      textDecorationLine: "underline",
    },
  });
}
