import { useEffect, useRef, type ReactNode } from "react";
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
import { ChevronDown, SlidersHorizontal, X } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

/*
 * Shop-list filter chips, promoted from the DealsFilterChips look (Gojek
 * "Promos you can't resist" rail; SEEN 63e2fecb): 40dp pill on fieldMuted with
 * a 1dp border; selected = brand green (`primary` + `onPrimary`, the
 * selected-category-chip-contrast rule). The green fades in as its own layer
 * over duration.fast and the chip pops (dip, then settle on spring.snappy — no
 * overshoot). DealsFilterChips itself is untouched.
 */

/*
 * The 40dp pill sits in a 44dp press box (2dp above and below), so the target
 * meets the floor on web too, where hitSlop does nothing. The rail's scroll
 * content carries the vertical padding: a horizontal ScrollView clips touches
 * at its own bounds, so slop outside them would never land.
 */
const CHIP_PILL = 40;
const CHIP_TARGET = 44;
const CHIP_HIT_SLOP = { top: 4, bottom: 4, left: 2, right: 2 } as const;

export type FilterChipProps = {
  /** Visible label, already translated. */
  readonly label: string;
  readonly selected?: boolean;
  readonly onPress: () => void;
  /** Screen-reader name; the visible label by default. */
  readonly accessibilityLabel?: string;
  /**
   * "button" (default): an independent toggle (multi-select filters).
   * "tab": one of a single-select tablist, like DealsFilterChips.
   */
  readonly role?: "button" | "tab";
  /** Glyph before the label (decorative). */
  readonly leading?: ReactNode;
  /** Glyph after the label (decorative), e.g. a CaretDown or ✕. */
  readonly trailing?: ReactNode;
  /** Commit the segmentChange haptic when the selection changes (default true). */
  readonly haptic?: boolean;
  readonly testID?: string;
};

export function FilterChip({
  label,
  selected = false,
  onPress,
  accessibilityLabel,
  role = "button",
  leading,
  trailing,
  haptic = true,
  testID,
}: FilterChipProps) {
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

  // react-native-web reads selection from aria-*, not accessibilityState.
  const webStateProps =
    Platform.OS === "web"
      ? role === "tab"
        ? ({ "aria-selected": selected } as const)
        : ({ "aria-pressed": selected } as const)
      : null;
  const labelColor = selected ? colors.onPrimary : colors.ink;

  return (
    <SpringPressable
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole={role}
      accessibilityState={{ selected }}
      {...webStateProps}
      hitSlop={CHIP_HIT_SLOP}
      onPress={() => {
        if (haptic) playHaptic("segmentChange");
        onPress();
      }}
      pressScale={motion.scale.press}
      style={styles.target}
      testID={testID}
    >
      <Animated.View
        style={[
          styles.chip,
          { backgroundColor: colors.fieldMuted, borderColor: colors.border },
          popStyle,
        ]}
      >
        <Animated.View
          style={[styles.selectedFill, { backgroundColor: colors.primary }, fillStyle]}
        />
        <View style={styles.labelBox}>
          {leading ? (
            <View
              accessibilityElementsHidden
              aria-hidden
              importantForAccessibility="no-hide-descendants"
            >
              {leading}
            </View>
          ) : null}
          <Text numberOfLines={1} style={[styles.label, { color: labelColor }]}>
            {label}
          </Text>
          {trailing ? (
            <View
              accessibilityElementsHidden
              aria-hidden
              importantForAccessibility="no-hide-descendants"
            >
              {trailing}
            </View>
          ) : null}
        </View>
      </Animated.View>
    </SpringPressable>
  );
}

/*
 * Leading Sort chip: SlidersHorizontal 18, the current sort label, CaretDown
 * 14. It never takes the selected fill — it opens SortSheet.
 */
export function SortChip({
  label,
  onPress,
  accessibilityLabel,
  testID = "shops-v2-sort-chip",
}: {
  /** Current sort label, already translated (shopSortLabel). */
  readonly label: string;
  readonly onPress: () => void;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <FilterChip
      accessibilityLabel={accessibilityLabel ?? `${tc("Sort by")}: ${label}`}
      haptic={false}
      label={label}
      leading={<SlidersHorizontal color={colors.ink} size={18} weight="bold" />}
      onPress={onPress}
      testID={testID}
      trailing={<ChevronDown color={colors.ink} size={14} weight="bold" />}
    />
  );
}

/*
 * Removable chip for a filter set from outside the rail (WebMCP
 * filter.category → "Category: X ✕"). Always selected; pressing removes it.
 */
export function RemovableFilterChip({
  label,
  onRemove,
  testID,
}: {
  /** Visible label, already translated, e.g. tc("Category: {name}", { name }). */
  readonly label: string;
  readonly onRemove: () => void;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <FilterChip
      accessibilityLabel={`${label}, ${tc("Remove filter")}`}
      label={label}
      onPress={onRemove}
      selected
      testID={testID}
      trailing={<X color={colors.onPrimary} size={14} weight="bold" />}
    />
  );
}

/*
 * The chip rail: horizontal, gap 8, inset 16, on the page colour, so it can pin
 * under the header (the screen passes it through stickyHeaderIndices). Its
 * scroll content is 10 + a 44dp chip target + 10 = 64dp tall, so every chip's
 * touch area (and slop) sits inside the ScrollView. A borderSubtle hairline
 * fades in while `stuck`.
 */
export function FilterChipRail({
  children,
  accessibilityLabel,
  stuck = false,
  testID = "shops-v2-filter-rail",
}: {
  readonly children: ReactNode;
  /** Defaults to tc("Filter shops"). */
  readonly accessibilityLabel?: string;
  readonly stuck?: boolean;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const reducedMotion = useReducedMotion();
  const hairline = useSharedValue(stuck ? 1 : 0);

  useEffect(() => {
    const target = stuck ? 1 : 0;
    hairline.value = reducedMotion
      ? target
      : withTiming(target, timingConfig(motion.duration.fast, "out"));
  }, [hairline, reducedMotion, stuck]);

  const hairlineStyle = useAnimatedStyle(
    () => ({ opacity: hairline.value }),
    Platform.OS === "web" ? [] : undefined,
  );

  return (
    <View style={[styles.railBox, { backgroundColor: surfaces.page }]} testID={testID}>
      <ScrollView
        accessibilityLabel={accessibilityLabel ?? tc("Filter shops")}
        contentContainerStyle={styles.rail}
        horizontal
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator={false}
      >
        {children}
      </ScrollView>
      <Animated.View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.hairline, { backgroundColor: surfaces.borderSubtle }, hairlineStyle]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  target: {
    paddingVertical: (CHIP_TARGET - CHIP_PILL) / 2,
  },
  chip: {
    minHeight: CHIP_PILL,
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
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: v2Space.md,
  },
  label: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
  railBox: {
    position: "relative",
  },
  rail: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.xs,
    paddingHorizontal: v2Space.gutter,
    paddingVertical: v2Space.sm - (CHIP_TARGET - CHIP_PILL) / 2,
  },
  hairline: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 1,
    pointerEvents: "none",
  },
});
