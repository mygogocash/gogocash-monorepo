import { StyleSheet, View } from "react-native";

import { ArrowRight, WalletCards } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import {
  v2Layout,
  v2Radius,
  v2Spacing,
  v2Typography,
} from "@mobile/v2/foundation/tokens";

export type GoGoV2CashbackHeroProps = {
  readonly availableLabel: string;
  readonly pendingLabel: string;
  readonly onPressWallet?: () => void;
  readonly onPressWithdraw?: () => void;
};

export function GoGoV2CashbackHero({
  availableLabel,
  pendingLabel,
  onPressWallet,
  onPressWithdraw,
}: GoGoV2CashbackHeroProps) {
  const styles = useThemedStyles(createStyles);

  return (
    <View style={styles.root} accessibilityRole="summary">
      <View style={styles.headingRow}>
        <View style={styles.iconWrap}>
          <WalletCards color={styles.icon.color} size={22} strokeWidth={2} />
        </View>
        <Text style={styles.eyebrow}>Available cashback</Text>
      </View>

      <Text
        accessibilityLabel={`Available cashback ${availableLabel}`}
        style={styles.amount}
      >
        {availableLabel}
      </Text>

      <View style={styles.footer}>
        <View style={styles.pendingWrap}>
          <Text style={styles.pendingCaption}>Pending</Text>
          <Text style={styles.pendingValue}>{pendingLabel}</Text>
        </View>

        <View style={styles.actions}>
          {onPressWallet ? (
            <MotionPressable
              accessibilityLabel="Open wallet"
              accessibilityRole="button"
              onPress={onPressWallet}
              style={styles.secondaryButton}
            >
              <Text style={styles.secondaryButtonText}>Wallet</Text>
            </MotionPressable>
          ) : null}
          {onPressWithdraw ? (
            <MotionPressable
              accessibilityLabel="Withdraw cashback"
              accessibilityRole="button"
              onPress={onPressWithdraw}
              style={styles.primaryButton}
            >
              <Text style={styles.primaryButtonText}>Withdraw</Text>
              <ArrowRight
                color={styles.primaryButtonText.color}
                size={16}
                strokeWidth={2}
              />
            </MotionPressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.border,
      borderRadius: v2Radius.hero,
      borderWidth: StyleSheet.hairlineWidth,
      gap: v2Spacing.sm,
      padding: v2Spacing.lg,
    },
    headingRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: v2Spacing.sm,
    },
    iconWrap: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderRadius: v2Radius.pill,
      height: 36,
      justifyContent: "center",
      width: 36,
    },
    icon: {
      color: colors.primaryDark,
    },
    eyebrow: {
      color: colors.muted,
      fontSize: v2Typography.eyebrow,
      fontWeight: "600",
      lineHeight: 18,
    },
    amount: {
      color: colors.ink,
      fontSize: v2Typography.money,
      fontWeight: "700",
      lineHeight: 39,
    },
    footer: {
      alignItems: "flex-end",
      flexDirection: "row",
      gap: v2Spacing.md,
      justifyContent: "space-between",
    },
    pendingWrap: {
      flex: 1,
      gap: 2,
      minWidth: 0,
    },
    pendingCaption: {
      color: colors.muted,
      fontSize: v2Typography.eyebrow,
      lineHeight: 18,
    },
    pendingValue: {
      color: colors.ink,
      fontSize: v2Typography.bodyEmphasis,
      fontWeight: "600",
      lineHeight: 22,
    },
    actions: {
      alignItems: "center",
      flexDirection: "row",
      gap: v2Spacing.xs,
    },
    secondaryButton: {
      alignItems: "center",
      borderColor: colors.borderStrong,
      borderRadius: v2Radius.pill,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: v2Layout.touchTarget,
      paddingHorizontal: v2Spacing.md,
    },
    secondaryButtonText: {
      color: colors.ink,
      fontSize: 14,
      fontWeight: "600",
    },
    primaryButton: {
      alignItems: "center",
      backgroundColor: colors.primaryDark,
      borderRadius: v2Radius.pill,
      flexDirection: "row",
      gap: v2Spacing.xs,
      justifyContent: "center",
      minHeight: v2Layout.touchTarget,
      paddingHorizontal: v2Spacing.md,
    },
    primaryButtonText: {
      color: colors.onPrimaryDark,
      fontSize: 14,
      fontWeight: "700",
    },
  });
}
