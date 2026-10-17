import { StyleSheet, View } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { Text } from "@mobile/theme/AppText";
import { ChevronDown } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape } from "@mobile/theme/v2Tokens";

const SIZE = 36;
/** 36 + 4 either side = a 44dp target. */
const HIT_SLOP = 4;

/*
 * Scroll-to-latest (plan §10.4): a 36dp primary circle with a down arrow and
 * the count of replies that arrived while the member was scrolled up. Only
 * rendered while the view is away from the newest message.
 */
export function ScrollToLatestV2({
  accessibilityLabel,
  count,
  onPress,
  testID = "chat-scroll-latest",
}: {
  /** Already translated, including the count when there is one. */
  readonly accessibilityLabel: string;
  readonly count: number;
  readonly onPress: () => void;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  return (
    <SpringPressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      contentStyle={[styles.circle, { backgroundColor: colors.primary }]}
      hitSlop={HIT_SLOP}
      onPress={onPress}
      pressScale={motion.scale.press}
      testID={testID}
    >
      <ChevronDown color={colors.onPrimaryDark} size={20} weight="bold" />
      {count > 0 ? (
        <View style={[styles.badge, { backgroundColor: colors.card, borderColor: colors.primary }]}>
          <Text style={[styles.badgeText, { color: colors.ink }]}>{count > 99 ? "99+" : String(count)}</Text>
        </View>
      ) : null}
    </SpringPressable>
  );
}

const styles = StyleSheet.create({
  circle: {
    alignItems: "center",
    borderRadius: SIZE / 2,
    height: SIZE,
    justifyContent: "center",
    width: SIZE,
  },
  badge: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    borderWidth: 1,
    justifyContent: "center",
    minWidth: 20,
    paddingHorizontal: 4,
    position: "absolute",
    right: -8,
    top: -8,
  },
  badgeText: {
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 18,
  },
});
