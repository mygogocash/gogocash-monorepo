import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withSpring, withTiming } from "react-native-reanimated";

import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE, GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useGuide } from "@mobile/design/guide/useGuide";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";

import { TierMedal } from "./ScoreGuideMedal";

/** How many pieces fall. Enough to read as a burst on a phone, few enough to stay smooth. */
const PIECES = 24;
/** Fall distance in dp: from the top of the score frame to below the level line. */
const FALL = 300;

/**
 * Every piece's place is derived from its index, not Math.random: the burst
 * looks scattered but renders the same each time, so a test (or a review on a
 * second phone) sees what the member saw.
 */
function pieceLayout(index: number) {
  return {
    delay: (index % 8) * 45,
    drift: ((index * 53) % 61) - 30,
    duration: 1300 + (index % 5) * 140,
    left: `${(index * 37 + 7) % 100}%` as const,
    spin: (index % 2 === 0 ? 1 : -1) * (180 + ((index * 29) % 180)),
    tall: index % 3 === 0,
  };
}

function ConfettiPiece({ color, index }: { color: string; index: number }) {
  const layout = pieceLayout(index);
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withDelay(layout.delay, withTiming(1, timingConfig(layout.duration, "standard")));
  }, [layout.delay, layout.duration, t]);
  const fall = useAnimatedStyle(() => ({
    // Visible for the fall, gone in its last fifth.
    opacity: t.value === 0 ? 0 : t.value < 0.8 ? 1 : (1 - t.value) * 5,
    transform: [{ translateY: -12 + FALL * t.value }, { translateX: layout.drift * t.value }, { rotate: `${layout.spin * t.value}deg` }],
  }));
  return (
    <Animated.View
      style={[styles.piece, { backgroundColor: color, height: layout.tall ? 10 : 6, left: layout.left }, fall]}
    />
  );
}

/**
 * The burst when a member reaches a new level. Decorative and silent to
 * assistive tech (the banner carries the words), never on money (Robinhood
 * dropped confetti on trades for good reason; a level is status, not a payout),
 * and absent under Reduce Motion.
 */
export function ScoreConfetti() {
  const g = useGuide();
  const reducedMotion = useReducedMotion();
  if (reducedMotion) return null;
  const colors = [g.green, GUIDE.gold, GUIDE.silver, GUIDE.bronze, g.greenText];
  return (
    <View aria-hidden importantForAccessibility="no-hide-descendants" style={[StyleSheet.absoluteFill, styles.burst]} testID="score-guide-confetti">
      {Array.from({ length: PIECES }, (_, index) => (
        <ConfettiPiece color={colors[index % colors.length]} index={index} key={index} />
      ))}
    </View>
  );
}

/**
 * "You reached Silver!" with the level's medal, springing in once. The one
 * place this page uses the bouncy spring: the motion tokens ration it to
 * genuinely good news, and a new level is that.
 */
export function ScoreLevelUpBanner({ tier, words }: { tier: string; words: string }) {
  const g = useGuide();
  const reducedMotion = useReducedMotion();
  const scale = useSharedValue(reducedMotion ? 1 : 0.6);
  const opacity = useSharedValue(reducedMotion ? 1 : 0);
  useEffect(() => {
    if (reducedMotion) return;
    scale.value = withSpring(1, springConfig("bouncy"));
    opacity.value = withTiming(1, timingConfig(220));
  }, [opacity, reducedMotion, scale]);
  const pop = useAnimatedStyle(() => ({ opacity: opacity.value, transform: [{ scale: scale.value }] }));
  return (
    <Animated.View
      accessibilityLiveRegion="polite"
      role="status"
      style={[styles.banner, { backgroundColor: g.tint }, pop]}
      testID="score-guide-level-up"
    >
      <TierMedal name={tier} size={22} />
      <GText bold color={g.greenText} size={14}>
        {words}
      </GText>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  banner: { alignItems: "center", alignSelf: "center", borderRadius: GUIDE_ROUND, flexDirection: "row", gap: 8, marginBottom: 12, paddingHorizontal: 14, paddingVertical: 8 },
  burst: { overflow: "hidden", pointerEvents: "none" },
  piece: { borderRadius: 1, position: "absolute", top: 0, width: 6 },
});
