import { StyleSheet, View } from "react-native";

import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2StatusTone, type StatusToneId } from "@mobile/theme/v2Tokens";

/*
 * Semantic status chip (Activity rows, detail headers). The label always
 * carries the meaning; the tone only reinforces it (WCAG 1.4.1). Callers map
 * a SOURCE state to a tone — never infer a later lifecycle step than the API
 * reported (e.g. affiliate "paid" is not "paid to you").
 */
export function StatusChip({
  label,
  tone,
  testID,
}: {
  readonly label: string;
  readonly tone: StatusToneId;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const { fg, tint } = v2StatusTone(colors, tone);
  return (
    <View style={[styles.chip, { backgroundColor: tint }]} testID={testID}>
      <View style={[styles.dot, { backgroundColor: fg }]} />
      <Text numberOfLines={1} style={[styles.label, { color: fg }]}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    minHeight: 24,
    paddingHorizontal: 10,
    borderRadius: v2Shape.chip,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  label: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
});
