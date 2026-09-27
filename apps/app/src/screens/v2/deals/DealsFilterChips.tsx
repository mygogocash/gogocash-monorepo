import { useEffect, useRef } from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";
import { v2Shape, v2Space } from "@mobile/theme/v2Tokens";

import {
  dealFilterLabel,
  type DealFilterId,
} from "@mobile/screens/v2/deals/couponPresentation";

const CHIP_HIT_SLOP = { top: 6, bottom: 6, left: 2, right: 2 } as const;

/*
 * Gojek "Promos you can't resist" chip rail: single-select, horizontally
 * scrolling, the selected chip in brand green (`primary` + `onPrimary`, the
 * selected-category-chip-contrast rule). Selecting commits the
 * `segmentChange` haptic, and the chip pops (dip, then settle on the snappy
 * spring — no overshoot; bouncy stays rationed to good news). The green fill
 * fades in as its own layer rather than animating backgroundColor.
 */
export function DealsFilterChips({
  options,
  value,
  onChange,
}: {
  readonly options: readonly { id: DealFilterId; count: number }[];
  readonly value: DealFilterId;
  readonly onChange: (id: DealFilterId) => void;
}) {
  const tc = useCopy();
  return (
    <ScrollView
      accessibilityLabel={tc("Filter coupons")}
      accessibilityRole="tablist"
      contentContainerStyle={styles.rail}
      horizontal
      showsHorizontalScrollIndicator={false}
      testID="deals-v2-filters"
    >
      {options.map((option) => (
        <DealsFilterChip
          key={option.id}
          label={dealFilterLabel(option.id, tc)}
          onPress={() => {
            if (option.id === value) return;
            playHaptic("segmentChange");
            onChange(option.id);
          }}
          selected={option.id === value}
        />
      ))}
    </ScrollView>
  );
}

function DealsFilterChip({
  label,
  onPress,
  selected,
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly selected: boolean;
}) {
  const { colors } = useTheme();
  const reducedMotion = useReducedMotion();
  const fill = useSharedValue(selected ? 1 : 0);
  const pop = useSharedValue(1);
  // Animate only a real change of selection — never on mount or remount.
  const previous = useRef(selected);

  useEffect(() => {
    const target = selected ? 1 : 0;
    const changed = previous.current !== selected;
    previous.current = selected;
    if (!changed || reducedMotion) {
      fill.value = target;
      return;
    }
    fill.value = withTiming(target, timingConfig(motion.duration.fast, "out"));
    if (selected) {
      pop.value = withSequence(
        withTiming(motion.scale.press, timingConfig(motion.duration.micro, "out")),
        withSpring(1, springConfig("snappy")),
      );
    }
  }, [fill, pop, reducedMotion, selected]);

  const fillStyle = useAnimatedStyle(
    () => ({ opacity: fill.value }),
    Platform.OS === "web" ? [] : undefined,
  );
  const popStyle = useAnimatedStyle(
    () => ({ transform: [{ scale: pop.value }] }),
    Platform.OS === "web" ? [] : undefined,
  );

  // react-native-web reads the selected tab from aria-selected, not accessibilityState.
  const webSelectedProps =
    Platform.OS === "web" ? ({ "aria-selected": selected } as const) : null;

  return (
    <SpringPressable
      accessibilityLabel={label}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      {...webSelectedProps}
      hitSlop={CHIP_HIT_SLOP}
      onPress={onPress}
      pressScale={motion.scale.press}
    >
      <Animated.View
        style={[
          styles.chip,
          { backgroundColor: colors.fieldMuted, borderColor: colors.border },
          popStyle,
        ]}
      >
        <Animated.View
          style={[
            styles.selectedFill,
            { backgroundColor: colors.primary },
            fillStyle,
          ]}
        />
        <View style={styles.labelBox}>
          <Text
            numberOfLines={1}
            style={[
              styles.label,
              { color: selected ? colors.onPrimary : colors.ink },
            ]}
          >
            {label}
          </Text>
        </View>
      </Animated.View>
    </SpringPressable>
  );
}

const styles = StyleSheet.create({
  rail: {
    flexDirection: "row",
    gap: v2Space.xs,
    paddingHorizontal: v2Space.gutter,
  },
  chip: {
    minHeight: 40,
    borderWidth: 1,
    borderRadius: v2Shape.chip,
    overflow: "hidden",
    justifyContent: "center",
  },
  selectedFill: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: v2Shape.chip,
  },
  labelBox: {
    paddingHorizontal: v2Space.md,
  },
  label: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
});
