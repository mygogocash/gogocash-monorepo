import { useEffect, useState } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  View,
  type LayoutChangeEvent,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { springConfig } from "@mobile/theme/reanimatedMotion";
import { TAP_TARGET_HIT_SLOP } from "@mobile/theme/tapTarget";
import {
  v2ChromeLabelLines,
  v2ChromeLabelMaxFontScale,
  v2Shape,
} from "@mobile/theme/v2Tokens";

/** The smallest a `fitLabels` label shrinks to before it truncates (native). */
export const PILL_TAB_FIT_MIN_FONT_SCALE = 0.75;

/**
 * Lines a `fitLabels` label may take. Native keeps one line and shrinks it to
 * fit. react-native-web ignores `adjustsFontSizeToFit`, so on web a phrase
 * ("Messages 99+", "Tin nhắn 99+") or a Thai label wraps between its words
 * instead of ending in an ellipsis, following the chrome convention in
 * `v2ChromeLabelLines`. A single Latin word stays on one line either way.
 */
export function pillTabFitLabelLines(label: string, os: string = Platform.OS): 1 | 2 {
  return os === "web" ? v2ChromeLabelLines(label) : 1;
}

export type PillTabOption<T extends string> = {
  readonly id: T;
  readonly label: string;
  /** Spoken name when the visible label alone is ambiguous (e.g. a bare count). Defaults to `label`. */
  readonly accessibilityLabel?: string;
};

/*
 * Segmented pill (Gojek / Revolut): one brand-green pill slides between equal
 * segments on `motion.spring.indicator`. Selected label uses `onPrimary` on
 * `primary` (selected-category-chip-contrast rule). Commit fires the
 * `segmentChange` haptic. Reduce Motion: the pill jumps.
 */
export function PillTabs<T extends string>({
  options,
  value,
  onChange,
  accessibilityLabel,
  fitLabels = false,
  testID,
}: {
  readonly options: readonly PillTabOption<T>[];
  readonly value: T;
  readonly onChange: (id: T) => void;
  readonly accessibilityLabel: string;
  /**
   * Chrome-style labels for a crowded control (three tabs with a count at
   * 320dp): capped like the bottom bar's labels at large text, shrunk to fit
   * on native before they truncate, and wrapped between words on web (see
   * `pillTabFitLabelLines`). Off by default, so other callers keep today's
   * text.
   */
  readonly fitLabels?: boolean;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const reducedMotion = useReducedMotion();
  const [trackWidth, setTrackWidth] = useState(0);
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.id === value),
  );
  const segment = options.length > 0 ? trackWidth / options.length : 0;
  const offset = useSharedValue(0);

  useEffect(() => {
    const target = selectedIndex * segment;
    offset.value = reducedMotion ? target : withSpring(target, springConfig("indicator"));
  }, [offset, reducedMotion, segment, selectedIndex]);

  const pillStyle = useAnimatedStyle(
    () => ({ transform: [{ translateX: offset.value }] }),
    Platform.OS === "web" ? [] : undefined,
  );

  return (
    <View
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="tablist"
      onLayout={(event: LayoutChangeEvent) =>
        setTrackWidth(event.nativeEvent.layout.width - 8)
      }
      style={[styles.track, { backgroundColor: colors.fieldMuted, borderColor: colors.border }]}
      testID={testID}
    >
      {segment > 0 ? (
        <Animated.View
          style={[
            styles.pill,
            { width: segment, backgroundColor: colors.primary },
            pillStyle,
          ]}
        />
      ) : null}
      {options.map((option) => {
        const selected = option.id === value;
        const lines = fitLabels ? pillTabFitLabelLines(option.label) : 1;
        return (
          <Pressable
            key={option.id}
            accessibilityLabel={option.accessibilityLabel}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            // react-native-web ignores accessibilityState.selected.
            aria-selected={selected}
            // 40dp segment + slop clears the 44pt floor without a taller track.
            hitSlop={{ top: TAP_TARGET_HIT_SLOP / 2, bottom: TAP_TARGET_HIT_SLOP / 2 }}
            onPress={() => {
              if (selected) return;
              playHaptic("segmentChange");
              onChange(option.id);
            }}
            style={styles.segment}
          >
            <Text
              adjustsFontSizeToFit={fitLabels || undefined}
              maxFontSizeMultiplier={fitLabels ? v2ChromeLabelMaxFontScale : undefined}
              minimumFontScale={fitLabels ? PILL_TAB_FIT_MIN_FONT_SCALE : undefined}
              numberOfLines={lines}
              style={[
                styles.label,
                lines > 1 ? styles.wrappedLabel : null,
                { color: selected ? colors.onPrimary : colors.ink },
              ]}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: "row",
    padding: 4,
    borderWidth: 1,
    borderRadius: v2Shape.pill,
  },
  pill: {
    position: "absolute",
    top: 4,
    bottom: 4,
    left: 4,
    borderRadius: v2Shape.pill,
  },
  segment: {
    flex: 1,
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  label: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  // A label that wraps on web stays centred under the sliding pill.
  wrappedLabel: {
    textAlign: "center",
  },
});
