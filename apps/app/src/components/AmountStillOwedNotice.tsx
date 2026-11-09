import { StyleSheet, View } from "react-native";

import {
  AMOUNT_STILL_OWED_NOTICE,
  formatAmountStillOwed,
} from "@mobile/account/amountStillOwed";
import { formatCopyValues } from "@mobile/i18n/messages";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { Text } from "@mobile/theme/AppText";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { AMOUNT_HIDDEN_COPY, hiddenAmountA11y, maskAmountText } from "@mobile/wallet/hideAmounts";

/**
 * #3107 D3-B: when a partner take-back is bigger than the balance, says how
 * much is still owed and that it comes off the next cashback; the member is
 * never asked to pay. `owedTHB` is `amountStillOwedFrom` of the
 * `POST /withdraw/check` answer; null renders nothing.
 *
 * `amountHidden` (the guide Wallet's money-card eye) shows the figure as
 * "฿*****" and has screen readers say "Amount hidden" in its place.
 */
export function AmountStillOwedNotice({
  amountHidden = false,
  owedTHB,
  testID,
}: {
  amountHidden?: boolean;
  owedTHB: number | null | undefined;
  testID: string;
}) {
  const tc = useCopy();
  const styles = useThemedStyles(createStyles);
  if (owedTHB == null || !(owedTHB > 0)) return null;
  const amount = formatAmountStillOwed(owedTHB);
  if (!amountHidden) {
    return (
      <View style={styles.panel} testID={testID}>
        <Text style={styles.line}>{tc(AMOUNT_STILL_OWED_NOTICE, { amount })}</Text>
      </View>
    );
  }
  // The translated line keeps {amount} where its language puts it; the hidden figure goes there.
  const line = tc(AMOUNT_STILL_OWED_NOTICE);
  const [before, after = ""] = line.split("{amount}");
  const hiddenWords = tc(AMOUNT_HIDDEN_COPY);
  return (
    <View style={styles.panel} testID={testID}>
      <Text accessibilityLabel={formatCopyValues(line, { amount: hiddenWords })} style={styles.line}>
        {before}
        <Text {...hiddenAmountA11y(hiddenWords)}>{maskAmountText(amount)}</Text>
        {after}
      </Text>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    line: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 19,
    },
    panel: {
      backgroundColor: colors.background,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      padding: spacing.md,
    },
  });
}
