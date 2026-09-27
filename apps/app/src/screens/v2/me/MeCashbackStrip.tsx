import { StyleSheet, View } from "react-native";

import type { CustomerAccountResourceResult } from "@mobile/account/customerAccountResource";
import { mapCheckWithdrawToWalletMetrics, resolveWalletListCheckMetricExtras } from "@mobile/api/walletMapper";
import { resolveBackendListCheck } from "@mobile/screens/v2/activity/activityModel";
import { isCheckWithdrawResponse } from "@mobile/api/walletTypes";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { webWalletCashbackSummary } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { ChevronRight, Wallet } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

type Resource = CustomerAccountResourceResult<unknown>;

/*
 * Available cashback + Withdraw, joined under the identity card (ShopBack
 * account-tab pattern). Money comes ONLY from a backend-sourced
 * /withdraw/check response: while it loads the figure is a shape-matched
 * skeleton, on failure (or in fixtures/disabled mode) an honest "couldn't
 * load" with a retry — never a demo balance or a fake zero.
 *
 * The currency is the wallet metric's own, not a literal. Pending renders only
 * when list-check is backend-sourced and the pending total is above zero.
 * Amounts stay monochrome (money-action-figures-stay-monochrome).
 */
export function MeCashbackStrip({
  onOpenWallet,
  onWithdraw,
  transactions,
  wallet,
}: {
  readonly onOpenWallet: () => void;
  readonly onWithdraw: () => void;
  readonly transactions: Resource;
  readonly wallet: Resource;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tone = getServiceTone(colors, "shop");
  const tc = useCopy();

  const walletData = wallet.data;
  const walletReady = wallet.source === "backend" && isCheckWithdrawResponse(walletData);
  const listCheck = resolveBackendListCheck(transactions);
  const loading = !walletReady && wallet.status === "loading";

  const metrics = walletReady
    ? mapCheckWithdrawToWalletMetrics(
        walletData,
        webWalletCashbackSummary.metrics,
        listCheck ? resolveWalletListCheckMetricExtras(listCheck) : {},
      )
    : [];
  const available = metrics.find((metric) => metric.metricId === "gogocashWithdrawable");
  const pending = metrics.find((metric) => metric.metricId === "pending");
  const showPending = listCheck !== null && (pending?.amountTHB ?? 0) > 0;

  const plate = (
    <View style={[styles.plate, { backgroundColor: tone.tint }]}>
      <Wallet color={tone.fg} size={22} weight="duotone" />
    </View>
  );

  let summary;
  if (available) {
    const label = `${tc("Available cashback")} ${available.amount} ${available.currency}`;
    summary = (
      <SpringPressable
        accessibilityLabel={label}
        accessibilityRole="button"
        contentStyle={styles.summaryContent}
        onPress={onOpenWallet}
        pressScale={motion.scale.subtlePress}
        style={styles.summary}
        testID="me-v2-cashback-summary"
      >
        {plate}
        <View style={styles.copy}>
          <Text numberOfLines={1} style={[styles.caption, { color: colors.muted }]}>
            {tc("Available cashback")}
          </Text>
          <View style={styles.amountRow}>
            <Text numberOfLines={1} style={[styles.amount, { color: surfaces.inkStrong }]}>
              {available.amount}
            </Text>
            <Text style={[styles.currency, { color: surfaces.inkStrong }]}>
              {available.currency}
            </Text>
          </View>
          {showPending && pending ? (
            <Text numberOfLines={1} style={[styles.caption, { color: colors.muted }]}>
              {tc("Pending {amount}", { amount: `${pending.amount} ${pending.currency}` })}
            </Text>
          ) : null}
        </View>
        <ChevronRight color={colors.muted} size={16} />
      </SpringPressable>
    );
  } else if (loading) {
    summary = (
      <View
        accessibilityLabel={tc("Loading cashback…")}
        accessibilityRole="progressbar"
        style={[styles.summary, styles.summaryContent]}
        testID="me-v2-cashback-loading"
      >
        {plate}
        <View style={styles.copy}>
          <ShimmerBlock height={13} radius={6} width={112} />
          <ShimmerBlock height={22} radius={8} width={132} />
        </View>
      </View>
    );
  } else {
    summary = (
      <View style={[styles.summary, styles.summaryContent]} testID="me-v2-cashback-unavailable">
        {plate}
        <View style={styles.copy}>
          <Text numberOfLines={1} style={[styles.caption, { color: colors.muted }]}>
            {tc("Available cashback")}
          </Text>
          <Text numberOfLines={2} style={[styles.errorText, { color: colors.ink }]}>
            {tc("Couldn't load your balance")}
          </Text>
          <SpringPressable
            accessibilityLabel={tc("Try again")}
            accessibilityRole="button"
            contentStyle={styles.retryContent}
            onPress={() => {
              void Promise.all([wallet.retry(), transactions.retry()]);
            }}
            pressScale={motion.scale.press}
            style={styles.retry}
          >
            <Text style={[styles.retryText, { color: colors.accentSoft }]}>
              {tc("Try again")}
            </Text>
          </SpringPressable>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.strip}>
      {summary}
      <SpringPressable
        accessibilityLabel={tc("Withdraw")}
        accessibilityRole="button"
        contentStyle={[styles.withdraw, { borderColor: surfaces.inkStrong }]}
        onPress={onWithdraw}
        pressScale={motion.scale.press}
        style={styles.withdrawBox}
        testID="me-v2-withdraw"
      >
        <Text style={[styles.withdrawText, { color: surfaces.inkStrong }]}>{tc("Withdraw")}</Text>
      </SpringPressable>
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  summary: {
    flex: 1,
    minWidth: 0,
  },
  summaryContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 56,
  },
  plate: {
    width: 40,
    height: 40,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  copy: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  caption: {
    fontSize: 13,
    lineHeight: 18,
  },
  amountRow: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 4,
  },
  amount: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
    flexShrink: 1,
  },
  currency: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  errorText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  retry: {
    alignSelf: "flex-start",
    minHeight: 44,
    justifyContent: "center",
  },
  retryContent: {
    minHeight: 44,
    justifyContent: "center",
  },
  retryText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  withdrawBox: {
    flexShrink: 0,
  },
  withdraw: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: v2Shape.pill,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  withdrawText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
});
