import { StyleSheet, View } from "react-native";

import {
  AMOUNT_STILL_OWED_NOTICE,
  formatAmountStillOwed,
} from "@mobile/account/amountStillOwed";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { Text } from "@mobile/theme/AppText";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * #3107 D3-B: when a partner take-back is bigger than the balance, says how
 * much is still owed and that it comes off the next cashback; the member is
 * never asked to pay. `owedTHB` is `amountStillOwedFrom` of the
 * `POST /withdraw/check` answer; null renders nothing.
 */
export function AmountStillOwedNotice({
  owedTHB,
  testID,
}: {
  owedTHB: number | null | undefined;
  testID: string;
}) {
  const tc = useCopy();
  const styles = useThemedStyles(createStyles);
  if (owedTHB == null || !(owedTHB > 0)) return null;
  return (
    <View style={styles.panel} testID={testID}>
      <Text style={styles.line}>
        {tc(AMOUNT_STILL_OWED_NOTICE, {
          amount: formatAmountStillOwed(owedTHB),
        })}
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
