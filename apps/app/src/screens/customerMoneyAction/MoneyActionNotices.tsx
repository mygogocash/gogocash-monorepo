import { View } from "react-native";

import { Text } from "@mobile/theme/AppText";
import {
  AlertCircle as AlertIcon,
  CheckCircle2 as SuccessIcon,
} from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { createMoneyActionScreenStyles } from "./moneyActionStyles";

/**
 * The error and success banners shared by the withdraw form and the payout
 * method add/edit form. Messages are owned by CustomerMoneyActionScreen.
 */
export function MoneyActionNotices({
  errors,
  successMsg,
}: {
  errors: string[];
  successMsg: string;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();

  return (
    <>
      {errors.length > 0 ? (
        <View style={styles.errorBanner}>
          <AlertIcon color={colors.danger} size={18} />
          <View style={styles.errorContent}>
            {errors.map((e, idx) => (
              <Text key={idx} style={styles.errorText}>
                • {e}
              </Text>
            ))}
          </View>
        </View>
      ) : null}

      {successMsg ? (
        <View style={styles.successBanner}>
          <SuccessIcon color={colors.primaryDark} size={18} />
          <Text style={styles.successText}>{successMsg}</Text>
        </View>
      ) : null}
    </>
  );
}
