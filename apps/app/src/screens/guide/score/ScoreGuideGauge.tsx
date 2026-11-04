import { useEffect, useState } from "react";
import { StyleSheet, View, type TextStyle } from "react-native";
import Animated, { useAnimatedProps, useSharedValue, withDelay, withRepeat, withTiming } from "react-native-reanimated";
import Svg, { Circle, Line, Path } from "react-native-svg";

import { GuideGainPop } from "@mobile/design/guide/GuideAnimatedNumber";
import { GText } from "@mobile/design/guide/GuideText";
import { useAnimatedFraction, useCountUp } from "@mobile/design/guide/useCountUp";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import type { UserRatingTier } from "@mobile/rating/types";
import { Star } from "@mobile/theme/icons";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { useGuide } from "@mobile/design/guide/useGuide";

import { useTierPaint } from "./ScoreGuideMedal";
import { scoreArcPath, scoreTierLook } from "./scoreGuideModel";

const WIDTH = 280;
const HEIGHT = 144;
const TRACK = { cx: 140, cy: 125, r: 112 };
const RIM = { cx: 140, cy: 125, r: 128 };
/** A hair of space either side of each level's rim, so the levels read as separate pieces. */
const RIM_GAP = 0.004;
/** The half circle's length: the green line is one dash of it, slid along as the score fills. */
const TRACK_LENGTH = Math.PI * TRACK.r;

/**
 * How long the meter takes to fill and the score to count up together (owner
 * ask, 2026-10-23: "movement … to drive dopamine"). Long enough to watch the
 * green travel toward the next level, short enough not to hold the page up.
 */
export const SCORE_SWEEP_MS = 1100;
/** The next level's start mark pings this many times once the meter lands, then rests. */
const NEXT_PING_COUNT = 3;
const NEXT_PING_MS = 1200;

/** Same-width digits, so the counting score does not shuffle on every step. */
const TABULAR: TextStyle = { fontVariant: ["tabular-nums"] };

const AnimatedPath = Animated.createAnimatedComponent(Path);
const AnimatedCircle = Animated.createAnimatedComponent(Circle);

/** The last score this page showed in this app session, so a rise since the last visit can say "+N". */
let lastScoreShown: number | null = null;

function point(share: number, r: number) {
  const angle = Math.PI * (1 - share);
  return { x: TRACK.cx + r * Math.cos(angle), y: TRACK.cy - r * Math.sin(angle) };
}

/** One level's piece of the outer rim, in its colour over a faint dark edge. */
function RimPiece({ from, name, to }: { from: number; name: string; to: number }) {
  const { defs, paint } = useTierPaint(name);
  const d = scoreArcPath(RIM, from, to);
  return (
    <>
      {defs}
      <Path d={d} fill="none" stroke="rgba(0, 0, 0, 0.16)" strokeWidth={7} />
      <Path d={d} fill="none" stroke={paint} strokeWidth={5} />
    </>
  );
}

/**
 * A ring that widens and fades at the start of the next level, a few times
 * after the meter lands: "this is where the next level begins". Decorative,
 * and absent under Reduce Motion.
 */
function NextLevelPing({ at, color }: { at: number; color: string }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withDelay(SCORE_SWEEP_MS, withRepeat(withTiming(1, timingConfig(NEXT_PING_MS)), NEXT_PING_COUNT, false));
  }, [t]);
  const centre = point(at, TRACK.r);
  const ring = useAnimatedProps(() => ({
    r: 9 + 12 * t.value,
    strokeOpacity: t.value === 0 ? 0 : 0.7 * (1 - t.value),
  }));
  return <AnimatedCircle animatedProps={ring} cx={centre.x} cy={centre.y} fill="none" stroke={color} strokeWidth={3} />;
}

/** The colour the next level is drawn in (Platinum's gradient starts light, so its first stop). */
function levelColor(name: string): string {
  const look = scoreTierLook(name);
  return look.kind === "solid" ? look.color : look.stops[0][1];
}

/**
 * Look B's half-circle meter (drawn 2026-10-15/16): a Line track with the
 * score's share in Green, white marks where levels change, each level's piece
 * of the rim in its colour, and the score in the middle.
 *
 * In motion (2026-10-23): the green sweeps up to the score while the number
 * counts with it, a rise since the last visit floats "+N" once it lands, and
 * the next level's start mark pings. Reduce Motion shows the final meter at once.
 */
export function ScoreGauge({ max, outOf, score, tiers }: { max: number; outOf: string; score: number; tiers: readonly UserRatingTier[] }) {
  const g = useGuide();
  const reducedMotion = useReducedMotion();
  const share = max > 0 ? Math.min(1, Math.max(0, score / max)) : 0;
  const bounds = tiers.slice(1).map((tier) => tier.min_score / max);
  const next = tiers.find((tier) => tier.min_score > score) ?? null;
  const shown = useAnimatedFraction(share, { durationMs: SCORE_SWEEP_MS });
  const count = useCountUp(score, { durationMs: SCORE_SWEEP_MS });
  const [rise, setRise] = useState<{ amount: number; id: number } | null>(null);

  useEffect(() => {
    const before = lastScoreShown;
    lastScoreShown = score;
    if (before === null || score <= before || reducedMotion) return;
    // Float the rise once the count has landed on it, not while it is still moving.
    const timer = setTimeout(() => setRise((last) => ({ amount: score - before, id: (last?.id ?? 0) + 1 })), SCORE_SWEEP_MS);
    return () => clearTimeout(timer);
  }, [reducedMotion, score]);

  const fill = useAnimatedProps(() => ({
    strokeDashoffset: TRACK_LENGTH * (1 - shown.value),
    // A zero-length dash still draws its round cap as a dot.
    strokeOpacity: shown.value > 0.001 ? 1 : 0,
  }));

  return (
    <View style={styles.wrap}>
      <Svg height={HEIGHT} viewBox={`0 -8 ${WIDTH} ${HEIGHT}`} width={WIDTH}>
        <Path d={scoreArcPath(TRACK, 0, 1)} fill="none" stroke={g.line} strokeLinecap="round" strokeWidth={18} />
        {share > 0 ? (
          <AnimatedPath
            animatedProps={fill}
            d={scoreArcPath(TRACK, 0, 1)}
            fill="none"
            stroke={g.green}
            strokeDasharray={`${TRACK_LENGTH} ${TRACK_LENGTH}`}
            strokeLinecap="round"
            strokeWidth={18}
          />
        ) : null}
        {bounds.map((at) => {
          const inner = point(at, 102);
          const outer = point(at, 122);
          return <Line key={at} stroke={g.white} strokeWidth={3} x1={inner.x} x2={outer.x} y1={inner.y} y2={outer.y} />;
        })}
        {tiers.map((tier, index) => {
          const from = index === 0 ? 0 : tier.min_score / max + RIM_GAP;
          const to = index === tiers.length - 1 ? 1 : tiers[index + 1].min_score / max - RIM_GAP;
          return <RimPiece from={from} key={tier.name} name={tier.name} to={to} />;
        })}
        {next && !reducedMotion && max > 0 ? <NextLevelPing at={next.min_score / max} color={levelColor(next.name)} /> : null}
      </Svg>
      <View style={styles.middle}>
        {rise ? <GuideGainPop amount={rise.amount} color={g.greenText} key={rise.id} style={styles.rise} /> : null}
        <Star color={g.ink} size={20} weight="fill" />
        <GText accessibilityLabel={String(score)} bold size={44} style={TABULAR} testID="score-gauge-score">
          {String(count.value)}
        </GText>
        <GText color={g.ink2} size={12}>
          {outOf}
        </GText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  middle: { alignItems: "center", bottom: 0, left: 0, position: "absolute", right: 0 },
  rise: { position: "absolute", top: -22 },
  wrap: { alignSelf: "center", height: HEIGHT, width: WIDTH },
});
