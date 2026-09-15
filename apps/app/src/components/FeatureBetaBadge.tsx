import { StyleSheet, View } from "react-native";

import { useCopy } from "@mobile/i18n/useCopy";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Text } from "@mobile/theme/AppText";
import { radii, typography } from "@mobile/theme/tokens";

/** Inline Profile-row Beta pill (admin-togglable via app-chrome). */
export function FeatureBetaBadge() {
  const tc = useCopy();
  const { colors } = useTheme();
  return (
    <View
      accessibilityLabel={tc("Beta")}
      style={[styles.badge, { backgroundColor: colors.primary }]}
    >
      <Text style={styles.badgeText}>{tc("Beta")}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignItems: "center",
    borderRadius: radii.chip,
    justifyContent: "center",
    marginLeft: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  badgeText: {
    color: "#FFFFFF",
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 18,
    textAlign: "center",
  },
});
