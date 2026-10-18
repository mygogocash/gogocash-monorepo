import { StyleSheet, View } from "react-native";

import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2StatusTone } from "@mobile/theme/v2Tokens";

/*
 * Day separator in the support thread (plan §10.4): a 22dp pill, centred,
 * reading "Today" / "Yesterday" / "3 Jul" (Bangkok days). The label is the
 * caller's, already translated.
 */
export function DateChipV2({ label, testID }: { readonly label: string; readonly testID?: string }) {
  const { colors } = useTheme();
  const tone = v2StatusTone(colors, "neutral");
  return (
    <View style={styles.row} testID={testID}>
      <View style={[styles.chip, { backgroundColor: tone.tint }]}>
        <Text accessibilityRole="header" style={[styles.label, { color: tone.fg }]}>
          {label}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    alignItems: "center",
    paddingTop: v2Space.md,
    paddingBottom: v2Space.xxs,
  },
  chip: {
    borderRadius: v2Shape.pill,
    justifyContent: "center",
    minHeight: 22,
    paddingHorizontal: v2Space.sm,
  },
  label: {
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 18,
  },
});
