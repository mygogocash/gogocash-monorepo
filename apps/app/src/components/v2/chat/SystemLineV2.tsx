import { StyleSheet, View } from "react-native";

import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

/*
 * A centred caption with no bubble (plan §10.4): "Conversation closed", the
 * empty-thread prompt, and — with `rule` — the LINE-style "Unread messages
 * below" bar with a hairline either side. Colour is never the only cue: it is
 * always words.
 */
export function SystemLineV2({
  rule = false,
  testID,
  text,
}: {
  readonly rule?: boolean;
  readonly testID?: string;
  readonly text: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const caption = v2StatusTone(colors, "neutral").fg;
  return (
    <View style={styles.row} testID={testID}>
      {rule ? <View style={[styles.rule, { backgroundColor: surfaces.borderSubtle }]} /> : null}
      <Text style={[styles.text, { color: caption }]}>{text}</Text>
      {rule ? <View style={[styles.rule, { backgroundColor: surfaces.borderSubtle }]} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.xs,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: v2Space.gutter,
    paddingTop: v2Space.xs,
  },
  rule: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
  },
  text: {
    flexShrink: 1,
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
  },
});
