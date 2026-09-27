import { memo } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  type SharedValue,
} from "react-native-reanimated";
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from "react-native-svg";

import {
  SERVICE_ART_GRADIENT_LINE,
  sector,
} from "@mobile/components/v2/serviceArt/serviceArtShapes";
import { DECORATIVE } from "@mobile/launch/intro/decorative";
import {
  INTRO_COIN_SIZE_DP,
  flipScaleX,
  highlightSide,
} from "@mobile/launch/intro/introTimeline";
import { Text } from "@mobile/theme/AppText";
import { SERVICE_ART_ACCENTS } from "@mobile/theme/serviceColors";
import { LATIN_UI_FONT_FAMILY } from "@mobile/theme/uiFontFamily";

/*
 * The gold GO coin (brief §4.1): the product promise as an object. Drawn on a
 * 96 dp base box in the service-art language, every colour from
 * SERVICE_ART_ACCENTS (no hex here):
 * - a goldDeep rim, the face's own circle 4 dp lower, for flat-3D thickness;
 * - a goldLight → gold face on the service-art gradient line;
 * - a 2 dp goldLight inner ring at 80%;
 * - "GO" in DM Sans 800 (embedded natively) in goldDeep over a 1 dp goldLight
 *   highlight. The brief says 900; typography-parity bans 900 app-wide, and at
 *   the 13–22 dp the glyph is drawn at, 800 reads the same. Swap it for the
 *   go-mark path once that asset merges from main;
 * - a white specular arc at 70% that changes sides at the flip's midpoint.
 *
 * The body is static SVG; the wrapper animates (opacity, pop, flip, float) and
 * so does the specular layer (a mirror, once, while the coin is edge-on).
 */

type GoCoinProps = {
  opacity: SharedValue<number>;
  scale: SharedValue<number>;
  /** Flip progress 0 → 1. */
  flip: SharedValue<number>;
  /** Hold float, translateY in dp. */
  float: SharedValue<number>;
};

const SIZE = INTRO_COIN_SIZE_DP;
const RIM_DROP = 4;
const FACE_R = (SIZE - RIM_DROP) / 2;
const CX = SIZE / 2;
const FACE_CY = FACE_R;
const INNER_RING_R = FACE_R - 9;
const INNER_RING_WIDTH = 2;
/** Upper-left, between the inner ring and the edge. */
const SPECULAR = sector(CX, FACE_CY, FACE_R - 7, FACE_R - 3.5, 200, 250);
const FACE_GRADIENT_ID = "launchIntroCoinFace";

const CoinBody = memo(function CoinBody() {
  const line = SERVICE_ART_GRADIENT_LINE;
  return (
    <Svg height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} width={SIZE}>
      <Defs>
        <LinearGradient id={FACE_GRADIENT_ID} x1={line.x1} x2={line.x2} y1={line.y1} y2={line.y2}>
          <Stop offset="0" stopColor={SERVICE_ART_ACCENTS.goldLight} />
          <Stop offset="1" stopColor={SERVICE_ART_ACCENTS.gold} />
        </LinearGradient>
      </Defs>
      <Circle cx={CX} cy={FACE_CY + RIM_DROP} fill={SERVICE_ART_ACCENTS.goldDeep} r={FACE_R} />
      <Circle cx={CX} cy={FACE_CY} fill={`url(#${FACE_GRADIENT_ID})`} r={FACE_R} />
      <Circle
        cx={CX}
        cy={FACE_CY}
        fill="none"
        r={INNER_RING_R}
        stroke={SERVICE_ART_ACCENTS.goldLight}
        strokeOpacity={0.8}
        strokeWidth={INNER_RING_WIDTH}
      />
    </Svg>
  );
});

export function GoCoin({ opacity, scale, flip, float }: GoCoinProps) {
  const coin = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [
      { translateY: float.value },
      { scale: scale.value },
      { scaleX: flipScaleX(flip.value) },
    ],
  }));
  const specular = useAnimatedStyle(() => ({
    transform: [{ scaleX: highlightSide(flip.value) }],
  }));
  return (
    <Animated.View {...DECORATIVE} testID="launch-intro-coin" style={[styles.coin, coin]}>
      <CoinBody />
      <View style={styles.glyphBox}>
        <Text allowFontScaling={false} style={[styles.glyph, styles.glyphHighlight]}>
          GO
        </Text>
        <Text allowFontScaling={false} style={styles.glyph}>
          GO
        </Text>
      </View>
      <Animated.View style={[styles.specular, specular]}>
        <Svg height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} width={SIZE}>
          <Path d={SPECULAR} fill={SERVICE_ART_ACCENTS.shine} fillOpacity={0.7} />
        </Svg>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  coin: {
    position: "absolute",
    width: SIZE,
    height: SIZE,
    pointerEvents: "none",
  },
  /** Centres the glyph on the face, which sits RIM_DROP above the box centre. */
  glyphBox: {
    position: "absolute",
    top: 0,
    left: 0,
    width: SIZE,
    height: FACE_R * 2,
    alignItems: "center",
    justifyContent: "center",
  },
  glyph: {
    fontFamily: LATIN_UI_FONT_FAMILY,
    fontSize: 34,
    lineHeight: 41,
    fontWeight: "800",
    color: SERVICE_ART_ACCENTS.goldDeep,
  },
  glyphHighlight: {
    position: "absolute",
    color: SERVICE_ART_ACCENTS.goldLight,
    transform: [{ translateY: 1 }],
  },
  specular: {
    ...StyleSheet.absoluteFill,
  },
});
