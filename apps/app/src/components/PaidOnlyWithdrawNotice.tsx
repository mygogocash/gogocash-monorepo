import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import {
  formatPaidOnlyCutoverDate,
  PAID_ONLY_WITHDRAW_NOTICE,
} from "@mobile/account/paidOnlyWithdrawNotice";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { Text } from "@mobile/theme/AppText";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * #3107: tells the member, before and for a while after the paid-only
 * cut-over, from which day cashback becomes withdrawable only once the shop has
 * paid GoGoCash. `from` is the instant the server sends on `POST
 * /withdraw/check`; without a readable one nothing renders. Same plain panel as
 * the wallet's other notices.
 */
export function PaidOnlyWithdrawNotice({
  from,
  style,
  testID,
}: {
  from: string | null | undefined;
  style?: StyleProp<ViewStyle>;
  testID: string;
}) {
  const tc = useCopy();
  const locale = useActiveLocale();
  const styles = useThemedStyles(createStyles);
  const date = from ? formatPaidOnlyCutoverDate(from, locale) : null;
  if (!date) return null;
  return (
    <View style={[styles.panel, style]} testID={testID}>
      <Text style={styles.line}>{tc(PAID_ONLY_WITHDRAW_NOTICE, { date })}</Text>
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
