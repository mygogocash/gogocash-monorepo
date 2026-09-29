import { View } from "react-native";

import type { GoGoPassWithdrawWaiver } from "@mobile/billing/upsell/GoGoPassMoments";
import type { goGoPassWaiverLabel } from "@mobile/billing/upsell/gogoPassUpsellModel";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { formatThb, withdrawCopy } from "./moneyActionCopy";
import { createMoneyActionScreenStyles } from "./moneyActionStyles";

/**
 * "Total Withdrawal Amount" breakdown. Every figure (amount, MyCashback line,
 * fee, discount, payout) is computed by CustomerMoneyActionScreen; this only
 * formats and lays them out.
 */
export function WithdrawTotals({
  activeGoGoPassWaiver,
  displayBaseFee,
  displayDiscount,
  displayFee,
  gogoPassWaiverLabel,
  myCashbackIncludedTHB,
  parsedWithdrawAmount,
  youWillReceive,
}: {
  activeGoGoPassWaiver: GoGoPassWithdrawWaiver | null;
  displayBaseFee: number;
  displayDiscount: number;
  displayFee: number;
  gogoPassWaiverLabel: ReturnType<typeof goGoPassWaiverLabel> | null;
  myCashbackIncludedTHB: number;
  parsedWithdrawAmount: number;
  youWillReceive: number | null;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const tc = useCopy();

  return (
    <View style={styles.totalsBlock}>
      <Text style={styles.fieldLabel}>{tc(withdrawCopy.totalLabel)}</Text>
      {/* Founder call 2026-08-13: always listed, opening at 0.00 THB and tracking
          the field above. It used to appear only once a valid amount existed, so
          the summary grew a row mid-flow and pushed the total down as you typed.
          The fallback also absorbs a half-typed "1.2." — parseWithdrawAmount
          returns NaN there, which would otherwise format straight into the row. */}
      <View style={styles.totalRow}>
        <Text style={styles.totalRowLabel}>
          {tc(withdrawCopy.gogocashAmountLabel)}
        </Text>
        <Text style={styles.totalRowValue}>
          {formatThb(
            Number.isFinite(parsedWithdrawAmount) && parsedWithdrawAmount > 0
              ? parsedWithdrawAmount
              : 0,
          )}{" "}
          THB
        </Text>
      </View>
      {myCashbackIncludedTHB > 0 ? (
        <View style={styles.totalRow} testID="withdraw-mycashback-line">
          <Text style={styles.totalRowLabel}>
            {tc(withdrawCopy.myCashbackSummaryLabel)}
          </Text>
          <Text style={styles.totalRowValue}>
            {formatThb(myCashbackIncludedTHB)} THB
          </Text>
        </View>
      ) : null}
      <View style={styles.totalRow}>
        <Text style={styles.totalRowLabel}>{tc(withdrawCopy.feeLabel)}</Text>
        {displayDiscount > 0 ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
            }}
          >
            <Text
              style={[
                styles.totalRowValue,
                { textDecorationLine: "line-through", opacity: 0.55 },
              ]}
            >
              {formatThb(displayBaseFee)}
            </Text>
            <Text style={styles.totalRowValue}>
              {formatThb(displayFee)} THB
            </Text>
          </View>
        ) : (
          <Text style={styles.totalRowValue}>{formatThb(displayFee)} THB</Text>
        )}
      </View>
      {displayDiscount > 0 ? (
        <View
          style={styles.totalRow}
          testID={
            activeGoGoPassWaiver ? "withdraw-gogopass-waiver-line" : undefined
          }
        >
          <Text style={styles.totalRowLabel}>
            {gogoPassWaiverLabel
              ? tc(gogoPassWaiverLabel.template, gogoPassWaiverLabel.values)
              : tc(withdrawCopy.couponDiscountLabel)}
          </Text>
          <Text style={styles.totalRowValue}>
            −{formatThb(displayDiscount)} THB
          </Text>
        </View>
      ) : null}
      <View style={styles.totalDivider} />
      <View style={styles.totalRow}>
        <Text style={styles.receiveLabel}>{tc(withdrawCopy.receiveLabel)}</Text>
        <Text style={styles.receiveValue}>
          {/* Founder call 2026-08-13: 0.00 THB, not an em dash. `localFeePreview`
              is computed on the device from the entered amount — there is no
              pending server quote this could be standing in for — so with no
              usable amount, zero is the true answer rather than a placeholder.
              An unusable amount is reported by `withdrawAmountProblem` separately,
              so this row only has to say how much. */}
          {`${formatThb(youWillReceive ?? 0)} THB`}
        </Text>
      </View>
    </View>
  );
}
