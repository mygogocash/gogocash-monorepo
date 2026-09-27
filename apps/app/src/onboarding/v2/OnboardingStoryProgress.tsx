import { useEffect } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming,
} from "react-native-reanimated";

import { useCopy } from "@mobile/i18n/useCopy";
import {
  ONBOARDING_V2_SLIDE_STATUS,
  progressSegmentFill,
} from "@mobile/onboarding/v2/onboardingV2Model";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { SERVICE_ART_ACCENTS } from "@mobile/theme/serviceColors";

/*
 * Gojek's story-intro progress: thin segmented bars across the top, one per
 * slide. Finished slides are full, later ones are empty, and the slide on
 * screen fills from empty when it arrives. There is no timer (the member
 * swipes), so the fill marks the arrival rather than counting down.
 *
 * The container is the one accessible element (`accessible`, or iOS
 * VoiceOver skips a plain View): a progressbar announcing the current slide's
 * title, then "Slide n of count". It keeps the legacy `onboarding-dots`
 * testID and exactly one direct child per slide, which the render suites
 * count. RN's cross-platform aria-value* props carry the value:
 * react-native-web writes them to the DOM and native maps them to
 * accessibilityValue, so one spelling serves both. aria-valuetext is what is
 * spoken; without it iOS reads a bare percentage.
 *
 * Welcome 2.0 passes `onSelect`: each segment becomes a button that jumps to
 * its slide ("tap a story segment to jump", brief §4.1), with a 44dp target
 * around a 3dp bar. The row is then not one accessible element (that would
 * swallow the buttons); the Welcome's pager is the adjustable element that
 * announces the slide instead.
 *
 * The 44dp is the button's own box, with the bar centred in it. hitSlop would
 * not do: on iOS (Fabric) a touch outside a parent's bounds never reaches its
 * children, and the row was only as tall as the bar. The row hands the extra
 * height back with negative margins, so the bar and everything below it sit
 * exactly where a 3dp row put them.
 */
export function OnboardingStoryProgress({
  count,
  index,
  label,
  onSelect,
  reducedMotion,
}: {
  count: number;
  index: number;
  /** The current slide's title, already translated. */
  label: string;
  /** Welcome 2.0: jump to a tapped segment's slide. */
  onSelect?: (segment: number) => void;
  reducedMotion: boolean;
}) {
  const tc = useCopy();
  if (onSelect) {
    return (
      <View style={[styles.row, styles.targetRow]} testID="onboarding-dots">
        {Array.from({ length: count }, (_, segment) => (
          <Pressable
            accessibilityLabel={tc(ONBOARDING_V2_SLIDE_STATUS, {
              current: segment + 1,
              total: count,
            })}
            accessibilityRole="button"
            accessibilityState={{ selected: segment === index }}
            hitSlop={SEGMENT_HIT_SLOP}
            // Index keys are stable: one segment per slide, never reordered.
            key={segment}
            onPress={() => onSelect(segment)}
            style={styles.segmentButton}
            testID={`onboarding-segment-${segment}`}
          >
            <ProgressSegment
              index={index}
              reducedMotion={reducedMotion}
              segment={segment}
            />
          </Pressable>
        ))}
      </View>
    );
  }
  return (
    <View
      accessibilityLabel={label}
      accessibilityRole="progressbar"
      accessible
      aria-valuemax={count}
      aria-valuemin={1}
      aria-valuenow={index + 1}
      aria-valuetext={tc(ONBOARDING_V2_SLIDE_STATUS, {
        current: index + 1,
        total: count,
      })}
      style={styles.row}
      testID="onboarding-dots"
    >
      {Array.from({ length: count }, (_, segment) => (
        <ProgressSegment
          fillsRow
          index={index}
          // Index keys are stable: one segment per slide, never reordered.
          key={segment}
          reducedMotion={reducedMotion}
          segment={segment}
        />
      ))}
    </View>
  );
}

function ProgressSegment({
  fillsRow = false,
  index,
  reducedMotion,
  segment,
}: {
  /** A direct child of the row takes its share of the width (flex: 1). */
  fillsRow?: boolean;
  index: number;
  reducedMotion: boolean;
  segment: number;
}) {
  const { fill, current } = progressSegmentFill(segment, index);
  // Starts where the effect's animation starts: the current segment mounts
  // empty (it fills from 0), so it never paints full for a frame first.
  const progress = useSharedValue<number>(current && !reducedMotion ? 0 : fill);

  // Kicked from an effect, never during render: a render-phase write to a
  // shared value is a side effect React may run twice or discard.
  useEffect(() => {
    if (!current || reducedMotion) {
      progress.value = fill;
      return;
    }
    progress.value = withSequence(
      withTiming(0, timingConfig(0)),
      withTiming(1, timingConfig(motion.duration.emphasis, "out")),
    );
  }, [current, fill, progress, reducedMotion]);

  // Transform only (no width tween): the fill scales from its left edge.
  const fillStyle = useAnimatedStyle(() => ({
    transform: [{ scaleX: progress.value }],
  }));

  return (
    <View style={[styles.track, fillsRow ? styles.trackInRow : null]}>
      <Animated.View
        style={[StyleSheet.absoluteFill, styles.fill, fillStyle]}
      />
    </View>
  );
}

/** A segment button's height: the 44dp minimum target. */
const SEGMENT_TARGET = 44;
/** The bar's own thickness. */
const BAR_HEIGHT = 3;
/** Covers half the 4dp gap on each side, inside the row's own bounds. */
const SEGMENT_HIT_SLOP = { left: 2, right: 2 } as const;

const styles = StyleSheet.create({
  fill: {
    backgroundColor: SERVICE_ART_ACCENTS.shine,
    borderRadius: 999,
    transformOrigin: "left center",
  },
  row: { flexDirection: "row", gap: 4 },
  // A real 44dp box; the bar is centred in it and keeps its 3dp.
  segmentButton: {
    flex: 1,
    height: SEGMENT_TARGET,
    justifyContent: "center",
  },
  // Gives back what the 44dp buttons add, so the row lays out as 3dp tall.
  targetRow: { marginVertical: -(SEGMENT_TARGET - BAR_HEIGHT) / 2 },
  track: {
    backgroundColor: "rgba(255, 255, 255, 0.35)",
    borderRadius: 999,
    height: BAR_HEIGHT,
    overflow: "hidden",
  },
  trackInRow: { flex: 1 },
});
