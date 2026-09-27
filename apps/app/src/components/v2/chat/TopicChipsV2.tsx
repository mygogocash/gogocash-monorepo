import { StyleSheet } from "react-native";
import Animated from "react-native-reanimated";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { useChatAppear } from "@mobile/components/v2/chat/MessageBubbleV2";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

export type TopicChip = {
  readonly key: string;
  /** Already translated. */
  readonly label: string;
  readonly onPress: () => void;
};

/** 36dp chip, 4dp slop either side: a 44dp target. */
const CHIP_HIT_SLOP = 4;

/*
 * Quick replies (plan §10.4): right-aligned, stacked, 36dp, radius 999, the
 * brand tint with strong ink 15/600. Used for topics, the self-serve answers
 * ("That answers it" / "I still need help") and re-opening a picker. The tray
 * fades in when it appears, not at all under Reduce Motion.
 */
export function TopicChipsV2({
  chips,
  testID,
}: {
  readonly chips: readonly TopicChip[];
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const appear = useChatAppear(true, false);
  if (chips.length === 0) return null;
  return (
    <Animated.View style={[styles.tray, appear]} testID={testID}>
      {chips.map((chip) => (
        <SpringPressable
          accessibilityLabel={chip.label}
          accessibilityRole="button"
          contentStyle={[styles.chip, { backgroundColor: colors.primarySoft }]}
          hitSlop={CHIP_HIT_SLOP}
          key={chip.key}
          onPress={chip.onPress}
          pressScale={motion.scale.subtlePress}
          testID={testID ? `${testID}-${chip.key}` : undefined}
        >
          <Text numberOfLines={1} style={[styles.label, { color: surfaces.inkStrong }]}>
            {chip.label}
          </Text>
        </SpringPressable>
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  tray: {
    alignItems: "flex-end",
    gap: v2Space.xs,
    paddingHorizontal: v2Space.gutter,
    paddingTop: v2Space.sm,
  },
  chip: {
    alignItems: "center",
    borderRadius: v2Shape.chip,
    justifyContent: "center",
    minHeight: 36,
    paddingHorizontal: v2Space.md,
  },
  label: {
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 20,
  },
});
