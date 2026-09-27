import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";

import { serviceIcon } from "@mobile/components/v2/serviceIcons";
import { useCopy } from "@mobile/i18n/useCopy";
import { HOW_IT_WORKS_STEPS } from "@mobile/onboarding/onboardingCopy";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { getServiceTone, type ServiceToneId } from "@mobile/theme/serviceColors";

/** Each step's service: browse (Shop), track (GoGoTrack), withdraw (Spend). */
export const HOW_IT_WORKS_STEP_TONES: readonly ServiceToneId[] = [
  "shop",
  "gototrack",
  "spend",
];

/** The steps draw in this far apart, once (brief §4.1 Motion). */
export const HOW_IT_WORKS_STAGGER_MS = 150;

const DOT = 32;
const GLYPH = 16;
const RING = 2;
/** Service hues are theme-invariant (`solid`), so the dots read in both themes. */
const LIGHT_TONE_SOURCE = { isDark: false } as const;

export type HowItWorksColors = {
  /** Step text and the withdraw line. */
  readonly text: string;
  /** Ring around each dot, so a dot reads on any ground (including its own hue). */
  readonly ring: string;
  /** The line joining the dots. */
  readonly rule: string;
};

/**
 * "How you earn": three steps on a vertical timeline, each with a dot in its
 * service's hue (Shop, GoGoTrack, Spend) and a generic glyph. Welcome 2.0's
 * W2 draws it under the slide title; Home's "How cashback works" sheet
 * reuses it on a card, so colours come in as props.
 *
 * The text carries the meaning, so the dots are decorative. Step 3 says
 * "confirm" and never a time, and the withdraw line is the market's rails
 * from the registry, or nothing (brief §6).
 *
 * Motion: the steps rise in 150 ms apart the first time `active` is true,
 * then never again in this mount. Reduce Motion draws them in place.
 */
export function OnboardingHowItWorksArt({
  active,
  colors,
  railsLine,
  reducedMotion,
  testID = "onboarding-how-it-works",
}: {
  active: boolean;
  colors: HowItWorksColors;
  /** English catalogue key for the withdraw line, or null to leave it out. */
  railsLine: string | null;
  reducedMotion: boolean;
  testID?: string;
}) {
  const tc = useCopy();
  // Latches on the first activation; the draw-in plays once.
  const [played, setPlayed] = useState(active);
  useEffect(() => {
    if (active) setPlayed(true);
  }, [active]);
  const last = HOW_IT_WORKS_STEPS.length - 1;

  return (
    <View style={styles.list} testID={testID}>
      {HOW_IT_WORKS_STEPS.map((step, index) => (
        <HowItWorksStep
          colors={colors}
          index={index}
          isLast={index === last}
          key={step}
          note={index === last && railsLine ? tc(railsLine) : null}
          played={played}
          reducedMotion={reducedMotion}
          text={tc(step)}
          tone={HOW_IT_WORKS_STEP_TONES[index] ?? "shop"}
        />
      ))}
    </View>
  );
}

function HowItWorksStep({
  colors,
  index,
  isLast,
  note,
  played,
  reducedMotion,
  text,
  tone,
}: {
  colors: HowItWorksColors;
  index: number;
  isLast: boolean;
  note: string | null;
  played: boolean;
  reducedMotion: boolean;
  text: string;
  tone: ServiceToneId;
}) {
  const progress = useSharedValue(reducedMotion ? 1 : 0);
  // Kicked from an effect, never during render (see onboarding-seen.test.ts).
  useEffect(() => {
    if (reducedMotion) {
      progress.value = 1;
      return;
    }
    if (!played) return;
    progress.value = withDelay(
      index * HOW_IT_WORKS_STAGGER_MS,
      withTiming(1, timingConfig(motion.duration.emphasis, "out")),
    );
  }, [index, played, progress, reducedMotion]);
  const style = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * 8 }],
  }));
  const { solid, onSolid } = getServiceTone(LIGHT_TONE_SOURCE, tone);
  const Glyph = serviceIcon(tone);

  return (
    <Animated.View style={[styles.row, style]} testID={`onboarding-step-${index}`}>
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={styles.rail}
      >
        <View
          style={[styles.dot, { backgroundColor: solid, borderColor: colors.ring }]}
          testID={`onboarding-step-dot-${tone}`}
        >
          <Glyph color={onSolid} size={GLYPH} strokeWidth={2.4} />
        </View>
        {isLast ? null : (
          <View style={[styles.rule, { backgroundColor: colors.rule }]} />
        )}
      </View>
      <View style={styles.copy}>
        <Text style={[styles.text, { color: colors.text }]}>{text}</Text>
        {note ? (
          <Text
            style={[styles.note, { color: colors.text }]}
            testID="onboarding-rails-line"
          >
            {note}
          </Text>
        ) : null}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  copy: { flex: 1, paddingBottom: 14, paddingTop: 5 },
  dot: {
    alignItems: "center",
    borderRadius: DOT / 2,
    borderWidth: RING,
    height: DOT,
    justifyContent: "center",
    width: DOT,
  },
  list: { alignSelf: "stretch" },
  // Thai body copy needs at least 1.5x line height (brief §7).
  note: { fontSize: 14, fontWeight: "600", lineHeight: 21, marginTop: 2 },
  rail: { alignItems: "center", width: DOT },
  row: { flexDirection: "row", gap: 12 },
  rule: { borderRadius: 1, flex: 1, marginVertical: 2, width: 2 },
  text: { fontSize: 16, fontWeight: "600", lineHeight: 24 },
});
