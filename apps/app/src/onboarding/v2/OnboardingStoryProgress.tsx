import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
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
 */
export function OnboardingStoryProgress({
  count,
  index,
  label,
  reducedMotion,
}: {
  count: number;
  index: number;
  /** The current slide's title, already translated. */
  label: string;
  reducedMotion: boolean;
}) {
  const tc = useCopy();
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
  index,
  reducedMotion,
  segment,
}: {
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
    <View style={styles.track}>
      <Animated.View
        style={[StyleSheet.absoluteFill, styles.fill, fillStyle]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {
    backgroundColor: SERVICE_ART_ACCENTS.shine,
    borderRadius: 999,
    transformOrigin: "left center",
  },
  row: { flexDirection: "row", gap: 4 },
  track: {
    backgroundColor: "rgba(255, 255, 255, 0.35)",
    borderRadius: 999,
    flex: 1,
    height: 3,
    overflow: "hidden",
  },
});
