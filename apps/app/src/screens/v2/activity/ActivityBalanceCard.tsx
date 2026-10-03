import { useState } from "react";
import { StyleSheet, View, type LayoutChangeEvent } from "react-native";
import Animated from "react-native-reanimated";

import { resolveWalletMetricTestID } from "@mobile/account/walletMetricIdentity";
import type { WalletMetricView } from "@mobile/api/walletMapper";
import { LinearGradientFill } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { isDappStoreBuild, payoutCopyForBuild } from "@mobile/config/dappStorePayouts";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { ChevronRight, HelpCircle, Tag } from "@mobile/theme/icons";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { v2Shape, v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";
import type { ActivityBalance } from "@mobile/screens/v2/activity/activityModel";

/*
 * Activity balance card (GoPay card / ShopBack "My Cashback" analog).
 *
 * The hero is the withdrawable GoGoCash balance ALONE. Pending, withdrawn and
 * total earned sit below as labelled secondaries and are never added to it or
 * to each other. Every figure is the mapper's own formatted string plus the
 * metric's own currency; colour stays on the surface, never on a figure.
 */
export function ActivityBalanceCard({
  balance,
  onRedeemCoupon,
  onWithdraw,
}: {
  readonly balance: ActivityBalance;
  readonly onRedeemCoupon: () => void;
  /** Present only when the legacy wallet's Withdraw gate passes. */
  readonly onWithdraw?: () => void;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const shop = getServiceTone(colors, "shop");
  const [helpOpen, setHelpOpen] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const entrance = useSessionEntrance("activity-balance-card", 0, "rise");
  const available = balance.available;
  const explained = [available, ...balance.secondaries, balance.myCashback].filter(
    (metric): metric is WalletMetricView => metric !== undefined && Boolean(metric.hint),
  );

  return (
    <Animated.View style={entrance.style}>
      <SurfaceCard style={styles.card} testID="wallet-dashboard">
        <View
          onLayout={(event: LayoutChangeEvent) => {
            const { width, height } = event.nativeEvent.layout;
            setSize((prev) =>
              prev && prev.width === width && prev.height === height
                ? prev
                : { width, height },
            );
          }}
          style={styles.fill}
        >
          {size ? (
            <LinearGradientFill
              direction="toBottom"
              size={size}
              stops={[
                ["0", shop.tint],
                ["0.75", colors.card],
              ]}
            />
          ) : null}
        </View>
        <View style={styles.heroRow} testID={resolveWalletMetricTestID("gogocashWithdrawable")}>
          <View style={styles.heroCopy}>
            <View style={styles.heroLabelRow}>
              <Text style={[styles.heroLabel, { color: colors.muted }]}>
                {tc("Available to withdraw")}
              </Text>
              <SpringPressable
                accessibilityLabel={tc("Explain total, withdrawable, and withdrawn cashback")}
                accessibilityRole="button"
                accessibilityState={{ expanded: helpOpen }}
                contentStyle={styles.helpButton}
                onPress={() => setHelpOpen((open) => !open)}
                style={styles.helpButtonBox}
              >
                <HelpCircle color={colors.muted} size={18} weight="duotone" />
              </SpringPressable>
            </View>
            <Text
              accessibilityLabel={
                available ? `${available.amount} ${available.currency}` : undefined
              }
              style={styles.heroAmountLine}
              testID="activity-balance-available"
            >
              <Text style={[styles.heroAmount, { color: surfaces.inkStrong }]}>
                {available?.amount ?? "—"}
              </Text>
              {available ? (
                <Text style={[styles.heroCurrency, { color: colors.muted }]}>
                  {` ${available.currency}`}
                </Text>
              ) : null}
            </Text>
          </View>
          {onWithdraw ? (
            <SpringPressable
              accessibilityLabel={tc("Withdraw")}
              accessibilityRole="button"
              contentStyle={[styles.withdrawPill, { backgroundColor: colors.primary }]}
              onPress={onWithdraw}
              testID="activity-withdraw"
            >
              <Text style={[styles.withdrawText, { color: colors.onPrimary }]}>
                {tc("Withdraw")}
              </Text>
            </SpringPressable>
          ) : null}
        </View>
        {helpOpen ? (
          <View
            style={[styles.helpPanel, { backgroundColor: colors.fieldMuted }]}
            testID="activity-balance-help"
          >
            {explained.map((metric) => (
              <Text key={metric.label} style={[styles.helpLine, { color: colors.ink }]}>
                <Text style={styles.helpLineLabel}>{`${tc(metric.label)}: `}</Text>
                {/* #2998: no "crypto wallet" in the withdrawn hint on a dApp Store build. */}
                {tc(payoutCopyForBuild(metric.hint, { dappStore: isDappStoreBuild() }))}
              </Text>
            ))}
          </View>
        ) : null}
        <View style={[styles.hairline, { backgroundColor: surfaces.borderSubtle }]} />
        <View style={styles.secondaryRow}>
          {balance.secondaries.map((metric) => (
            <BalanceSecondary key={metric.label} metric={metric} />
          ))}
        </View>
        {balance.myCashback ? (
          <View
            style={[styles.subRow, { borderColor: surfaces.borderSubtle }]}
            testID={resolveWalletMetricTestID("myCashback")}
          >
            <Text style={[styles.secondaryLabel, { color: colors.muted }]}>
              {tc(balance.myCashback.label)}
            </Text>
            <Text style={[styles.secondaryValue, { color: surfaces.inkStrong }]}>
              {balance.myCashback.amount}
              <Text style={[styles.secondaryCurrency, { color: colors.muted }]}>
                {` ${balance.myCashback.currency}`}
              </Text>
            </Text>
          </View>
        ) : null}
        <SpringPressable
          accessibilityLabel={tc("Redeem coupon")}
          accessibilityRole="button"
          contentStyle={[styles.couponRow, { borderColor: surfaces.borderSubtle }]}
          onPress={onRedeemCoupon}
          testID="wallet-redeem-coupon"
        >
          <Tag color={colors.primaryDark} size={18} weight="duotone" />
          <Text style={[styles.couponText, { color: colors.ink }]}>{tc("Redeem coupon")}</Text>
          <ChevronRight color={colors.muted} size={16} />
        </SpringPressable>
      </SurfaceCard>
    </Animated.View>
  );
}

function BalanceSecondary({ metric }: { readonly metric: WalletMetricView }) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const pendingDot = v2StatusTone(colors, "pending").fg;
  return (
    <View style={styles.secondary}>
      <View style={styles.secondaryLabelRow}>
        {metric.metricId === "pending" ? (
          <View style={[styles.dot, { backgroundColor: pendingDot }]} />
        ) : null}
        <Text numberOfLines={2} style={[styles.secondaryLabel, { color: colors.muted }]}>
          {tc(metric.label)}
        </Text>
      </View>
      <Text numberOfLines={1} style={[styles.secondaryValue, { color: surfaces.inkStrong }]}>
        {metric.amount}
      </Text>
      <Text style={[styles.secondaryCurrency, { color: colors.muted }]}>{metric.currency}</Text>
    </View>
  );
}

/** Shape-matched placeholder; the screen's container owns the progressbar role. */
export function ActivityBalanceSkeleton() {
  return (
    <SurfaceCard style={styles.card} testID="activity-balance-skeleton">
      <ShimmerBlock height={18} radius={6} width="40%" />
      <ShimmerBlock height={34} radius={8} width="60%" />
      <View style={styles.secondaryRow}>
        <ShimmerBlock height={40} radius={8} style={styles.secondary} />
        <ShimmerBlock height={40} radius={8} style={styles.secondary} />
        <ShimmerBlock height={40} radius={8} style={styles.secondary} />
      </View>
    </SurfaceCard>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: v2Space.sm,
    overflow: "hidden",
    padding: v2Space.md,
  },
  fill: {
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  heroRow: {
    alignItems: "flex-end",
    flexDirection: "row",
    gap: v2Space.sm,
  },
  heroCopy: {
    flex: 1,
    gap: v2Space.xxs,
  },
  heroLabelRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.xxs,
  },
  heroLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  helpButtonBox: {
    marginVertical: -13,
  },
  helpButton: {
    alignItems: "center",
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  heroAmountLine: {
    fontVariant: ["tabular-nums"],
  },
  heroAmount: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  heroCurrency: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  withdrawPill: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: v2Space.lg,
  },
  withdrawText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
  },
  helpPanel: {
    borderRadius: v2Shape.strip,
    gap: v2Space.xs,
    padding: v2Space.sm,
  },
  helpLine: {
    fontSize: 13,
    lineHeight: 18,
  },
  helpLineLabel: {
    fontWeight: "700",
  },
  hairline: {
    height: StyleSheet.hairlineWidth,
  },
  secondaryRow: {
    flexDirection: "row",
    gap: v2Space.sm,
  },
  secondary: {
    flex: 1,
    gap: 2,
  },
  secondaryLabelRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
  },
  dot: {
    borderRadius: 4,
    height: 7,
    width: 7,
  },
  secondaryLabel: {
    flexShrink: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  secondaryValue: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  secondaryCurrency: {
    fontSize: 13,
    lineHeight: 18,
  },
  subRow: {
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 44,
    paddingTop: v2Space.xs,
  },
  couponRow: {
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: v2Space.xs,
    minHeight: 44,
    paddingTop: v2Space.xs,
  },
  couponText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
});
