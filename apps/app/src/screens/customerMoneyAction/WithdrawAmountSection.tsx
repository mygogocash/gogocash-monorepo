import { Pressable, View } from "react-native";

import { useCopy } from "@mobile/i18n/useCopy";
import { Text, TextInput } from "@mobile/theme/AppText";
import { HelpCircle as HelpIcon } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import type { WithdrawAmountProblem } from "@mobile/withdraw/withdrawAmountProblem";

import { formatThb, withdrawCopy } from "./moneyActionCopy";
import { createMoneyActionScreenStyles } from "./moneyActionStyles";

/**
 * In-body "Withdraw" page title. Phone reads the page name from the frame's
 * back row, so the screen renders this on desktop only.
 */
export function WithdrawScreenTitle() {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const tc = useCopy();

  return (
    <Text style={styles.withdrawScreenTitle}>
      {tc(withdrawCopy.screenTitle)}
    </Text>
  );
}

/**
 * Withdraw card heading with the help toggle and its explainer panel. The open
 * state and its toggle belong to CustomerMoneyActionScreen.
 */
export function WithdrawCardHeader({
  helpOpen,
  onToggleHelp,
}: {
  helpOpen: boolean;
  onToggleHelp: () => void;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  return (
    <>
      <View style={styles.withdrawHeaderRow}>
        <Text style={styles.withdrawHeading}>
          {tc(withdrawCopy.cardHeading)}
        </Text>
        <Pressable
          accessibilityLabel={tc(withdrawCopy.helpAria)}
          accessibilityRole="button"
          hitSlop={8}
          onPress={onToggleHelp}
          style={styles.helpButton}
        >
          <HelpIcon color={colors.muted} size={22} />
        </Pressable>
      </View>

      {helpOpen ? (
        <View style={styles.helpPanel}>
          {withdrawCopy.helpLines.map((line) => (
            <Text key={line} style={styles.helpLine}>
              • {tc(line)}
            </Text>
          ))}
        </View>
      ) : null}
    </>
  );
}

/**
 * Amount block — big centered input with the brand-green underline, the
 * available-balance caption and the inline amount problem. Parsing and the
 * problem verdict are computed by the screen; this only displays them.
 */
export function WithdrawAmountField({
  displayBalance,
  onChangeAmount,
  withdrawAmount,
  withdrawAmountProblem,
}: {
  displayBalance: number | null;
  onChangeAmount: (value: string) => void;
  withdrawAmount: string;
  withdrawAmountProblem: WithdrawAmountProblem;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  return (
    <View style={styles.amountBlock}>
      <Text style={styles.amountLabel}>{tc(withdrawCopy.amountLabel)}</Text>
      <View style={styles.amountInputWrap}>
        <TextInput
          accessibilityLabel={tc(withdrawCopy.amountLabel)}
          // @ts-expect-error RN Web dataSet → data-ph-block (D8 DOM backstop)
          dataSet={{ phBlock: "true" }}
          inputMode="decimal"
          keyboardType="decimal-pad"
          onChangeText={onChangeAmount}
          placeholder="0.00"
          placeholderTextColor={colors.placeholder}
          style={styles.amountInput}
          value={withdrawAmount}
        />
      </View>
      <Text style={styles.availableCaption}>
        {tc(withdrawCopy.availableLabel)} :{" "}
        {displayBalance === null ? "—" : `${formatThb(displayBalance)} THB`}
      </Text>
      {withdrawAmountProblem ? (
        <Text style={styles.amountProblem} testID="withdraw-amount-problem">
          {withdrawAmountProblem.kind === "above_balance"
            ? tc(withdrawCopy.amountAboveBalanceLabel).replace(
                "{amount}",
                formatThb(withdrawAmountProblem.available),
              )
            : tc(withdrawCopy.amountBelowMinimumLabel).replace(
                "{amount}",
                formatThb(withdrawAmountProblem.minimum),
              )}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * "Withdraw from MyCashback" switch row. Whether it shows, its value, the
 * gate blocker and the toggle itself are all owned by the screen.
 */
export function WithdrawMyCashbackToggle({
  includeMyCashback,
  linkedMyCashbackTHB,
  myCashbackInclusionBlocker,
  onToggle,
  stackMyCashbackToggle,
}: {
  includeMyCashback: boolean;
  linkedMyCashbackTHB: number | null;
  myCashbackInclusionBlocker: string | null;
  onToggle: () => void;
  stackMyCashbackToggle: boolean;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  return (
    <View style={styles.fieldBlock}>
      <Pressable
        accessibilityRole="switch"
        accessibilityState={{ checked: includeMyCashback }}
        accessibilityLabel={tc(withdrawCopy.myCashbackToggleLabel)}
        onPress={onToggle}
        style={[
          styles.myCashbackToggleRow,
          stackMyCashbackToggle ? styles.myCashbackToggleRowStacked : null,
        ]}
        testID="withdraw-mycashback-toggle"
      >
        <View style={styles.myCashbackToggleCopy}>
          <Text style={styles.fieldLabel}>
            {tc(withdrawCopy.myCashbackToggleLabel)}
          </Text>
          <Text style={styles.availableCaption}>
            {formatThb(linkedMyCashbackTHB ?? 0)} THB {tc("available")}
          </Text>
          {includeMyCashback && myCashbackInclusionBlocker ? (
            <Text
              style={[styles.availableCaption, { color: colors.danger }]}
              testID="withdraw-mycashback-gate-blocker"
            >
              {myCashbackInclusionBlocker}
            </Text>
          ) : includeMyCashback ? null : (
            <Text style={styles.availableCaption}>
              {tc(withdrawCopy.myCashbackEarnHint)}
            </Text>
          )}
        </View>
        <View
          style={[
            styles.switchOuter,
            stackMyCashbackToggle ? styles.myCashbackToggleSwitchStacked : null,
            includeMyCashback && styles.switchOuterOn,
          ]}
        >
          <View
            style={[
              styles.switchInner,
              includeMyCashback && styles.switchInnerOn,
            ]}
          />
        </View>
      </Pressable>
    </View>
  );
}
