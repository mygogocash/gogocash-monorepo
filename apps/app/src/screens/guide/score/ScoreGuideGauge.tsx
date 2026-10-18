import { StyleSheet, View } from "react-native";
import Svg, { Line, Path } from "react-native-svg";

import { GText } from "@mobile/design/guide/GuideText";

import type { UserRatingTier } from "@mobile/rating/types";
import { Star } from "@mobile/theme/icons";
import { useGuide } from "@mobile/design/guide/useGuide";

import { useTierPaint } from "./ScoreGuideMedal";
import { scoreArcPath } from "./scoreGuideModel";

const WIDTH = 280;
const HEIGHT = 144;
const TRACK = { cx: 140, cy: 125, r: 112 };
const RIM = { cx: 140, cy: 125, r: 128 };
/** A hair of space either side of each level's rim, so the levels read as separate pieces. */
const RIM_GAP = 0.004;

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
 * Look B's half-circle meter (drawn 2026-10-15/16): a Line track with the
 * score's share in Green, white marks where levels change, each level's piece
 * of the rim in its colour, and the score in the middle.
 */
export function ScoreGauge({ max, outOf, score, tiers }: { max: number; outOf: string; score: number; tiers: readonly UserRatingTier[] }) {
  const g = useGuide();
  const share = max > 0 ? Math.min(1, Math.max(0, score / max)) : 0;
  const bounds = tiers.slice(1).map((tier) => tier.min_score / max);
  return (
    <View style={styles.wrap}>
      <Svg height={HEIGHT} viewBox={`0 -8 ${WIDTH} ${HEIGHT}`} width={WIDTH}>
        <Path d={scoreArcPath(TRACK, 0, 1)} fill="none" stroke={g.line} strokeLinecap="round" strokeWidth={18} />
        {share > 0 ? <Path d={scoreArcPath(TRACK, 0, share)} fill="none" stroke={g.green} strokeLinecap="round" strokeWidth={18} /> : null}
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
      </Svg>
      <View style={styles.middle}>
        <Star color={g.ink} size={20} weight="fill" />
        <GText bold size={44}>
          {String(score)}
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
  wrap: { alignSelf: "center", height: HEIGHT, width: WIDTH },
});
