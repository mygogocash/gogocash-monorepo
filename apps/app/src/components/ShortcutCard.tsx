import { useId, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Svg, {
  Defs,
  FeDropShadow,
  Filter,
  G,
  LinearGradient,
  Path,
  Rect,
  Stop,
  Text as SvgText,
} from "react-native-svg";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { ExternalLink as ExternalLinkIcon } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { typography } from "@mobile/theme/tokens";

/**
 * The owner's shortcut card, reproduced one-to-one from
 * `gogocash_shortcut_card_option1.svg` (supplied 2026-08-14).
 *
 * The whole card is ONE svg on the reference's own 1600×420 canvas, so every number in it —
 * the 42 corner, the 2px edge, where the copy sits, how big the arrow is, how far the arcs
 * reach — is the file's number rather than a phone-scale approximation of it. The card then
 * scales as a unit: at any width the proportions are the reference's.
 *
 * An earlier pass rebuilt the card as flex rows with hand-picked sizes and the owner
 * rejected it on sight — it read as "inspired by" rather than as the design. Reproducing
 * the canvas is what makes the two identical.
 *
 * The artwork sits in the slot the reference draws its own artwork in, given as a share of
 * the canvas so it tracks the card at any width. Topics supply the owner's rendered PNGs:
 * hand-drawn vector got close to those renders across three passes and never matched them.
 *
 * Copy is svg text carrying the app's font family. That is what keeps the reference's
 * gradient fill on the accent line while still rendering Thai in the app's Thai face. The
 * card carries an accessibilityLabel, so a screen reader announces it as one control.
 */

/** The reference canvas. Everything below is expressed in it. */
const CANVAS = { width: 1600, height: 420 };

/**
 * The artwork slot. The reference draws its own at x 179–519, y 66–322; the owner asked
 * for a bigger picture on 2026-08-14 — 75pt tall on a 402pt-wide card — so the slot grew
 * about its original centre to 390 × 298.
 *
 * It stays in canvas units rather than points so the artwork scales WITH the card: 75pt is
 * what it measures at 402pt wide, and it keeps that share of the card at any width.
 */
const ART_SLOT = { x: 155, y: 61, width: 390, height: 298 };

/** CTA icon height in canvas units — 18pt on a 402pt card, the size it has elsewhere. */
const CTA_ICON_UNITS = 72;

/** The reference's accent size. */
const ACCENT_FONT_SIZE = 86;

/**
 * How much room the accent line has: from the copy's x to where the CTA icon starts.
 *
 * Svg text cannot wrap or ellipsize, so a line wider than this does not clip — it simply
 * runs under the arrow and off the card. "Chat with us on LINE" is about 946 units at 86,
 * against 784 here, so the accent shrinks to fit instead. Short accents ("Cashback",
 * "User Guide") are well inside the budget and keep the reference's size untouched.
 */
const ACCENT_MAX_WIDTH = 1414 - 630;

/**
 * Rough advance width per character for the app's bold face, as a share of the font size.
 * An estimate on purpose: measuring text needs a layout pass the svg does not give us, and
 * erring small only ever makes a long line slightly smaller than it had to be.
 */
const ACCENT_CHAR_WIDTH = 0.55;

function fitAccentFontSize(accent: string): number {
  const estimated = accent.length * ACCENT_CHAR_WIDTH * ACCENT_FONT_SIZE;
  if (estimated <= ACCENT_MAX_WIDTH) return ACCENT_FONT_SIZE;
  return Math.min(
    ACCENT_FONT_SIZE,
    Math.round(ACCENT_MAX_WIDTH / (accent.length * ACCENT_CHAR_WIDTH)),
  );
}

export function ShortcutCard({
  accessibilityLabel,
  accent,
  art,
  onPress,
  title,
}: {
  accessibilityLabel: string;
  /** The bold gradient line — the thing the card is FOR. */
  accent: string;
  /**
   * The topic artwork, laid into the slot the reference draws its own artwork in. Given as
   * a node so a topic can supply the owner's rendered PNG — a hand-drawn vector could get
   * close to those renders but never match them, which is why the PNG won.
   */
  art: ReactNode;
  onPress?: () => void;
  /** The quiet line above it. */
  title: string;
}) {
  const { colors } = useTheme();
  const dark = colors.isDark;
  /*
   * Per-instance ids for this card's gradients and filters.
   *
   * They used to be fixed strings, so three cards on one page meant three elements
   * sharing each id and `url(#scAccent)` resolving to whichever came first — every
   * card painted from the first card's definition, and all of them went blank
   * together whenever that card re-rendered or detached.
   *
   * useId is per-instance but its output carries delimiters that are not valid inside
   * an svg fragment reference, so it is stripped to alphanumerics before use.
   */
  const instanceId = useId().replace(/[^a-zA-Z0-9]/g, "");
  const washId = `scWash-${instanceId}`;
  const accentId = `scAccent-${instanceId}`;
  const cardShadowId = `scCardShadow-${instanceId}`;
  const objShadowId = `scObjShadow-${instanceId}`;
  const softShadowId = `scSoftShadow-${instanceId}`;
  // The icon is a component, not svg geometry, so it needs a real size — measured rather
  // than fixed, or it would stay phone-sized on a wide card while the rest scaled.
  const [cardWidth, setCardWidth] = useState(0);

  return (
    <MotionPressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="link"
      onPress={onPress}
      onLayout={(event) => setCardWidth(event.nativeEvent.layout.width)}
      pressScale={0.99}
      style={styles.card}
    >
      <Svg
        height="100%"
        viewBox={`0 0 ${CANVAS.width} ${CANVAS.height}`}
        width="100%"
      >
        <Defs>
          <LinearGradient
            gradientUnits="userSpaceOnUse"
            id={washId}
            x1="0"
            x2="1600"
            y1="0"
            y2="420"
          >
            {/* Dark keeps the same left-to-right lift in the card's own family. */}
            <Stop offset="0" stopColor={dark ? "#141A18" : "#FFFFFF"} />
            <Stop offset="0.72" stopColor={dark ? "#16211D" : "#F8FFFC"} />
            <Stop offset="1" stopColor={dark ? "#123027" : "#E6FFF5"} />
          </LinearGradient>
          <LinearGradient
            gradientUnits="userSpaceOnUse"
            id={accentId}
            x1="650"
            x2="980"
            y1="130"
            y2="270"
          >
            <Stop stopColor={dark ? "#2DD4AA" : "#0B8F68"} />
            <Stop offset="1" stopColor={dark ? "#7BEFC9" : "#16B784"} />
          </LinearGradient>
          <Filter height="160%" id={cardShadowId} width="120%" x="-10%" y="-20%">
            <FeDropShadow
              dx="0"
              dy="12"
              floodColor="#0F5132"
              floodOpacity="0.10"
              stdDeviation="14"
            />
          </Filter>
          <Filter height="160%" id={objShadowId} width="160%" x="-30%" y="-30%">
            <FeDropShadow
              dx="0"
              dy="10"
              floodColor="#0B8F68"
              floodOpacity="0.20"
              stdDeviation="10"
            />
          </Filter>
          <Filter height="160%" id={softShadowId} width="160%" x="-30%" y="-30%">
            <FeDropShadow
              dx="0"
              dy="6"
              floodColor="#0B8F68"
              floodOpacity="0.14"
              stdDeviation="8"
            />
          </Filter>
        </Defs>

        {/* Card */}
        <G filter={`url(#${cardShadowId})`}>
          <Rect
            fill={`url(#${washId})`}
            height="380"
            rx="42"
            stroke={dark ? "#243430" : "#D9E1DE"}
            strokeWidth="2"
            width="1560"
            x="20"
            y="20"
          />
        </G>

        {/* Decorative arcs. fill="none" on each: a path with no fill defaults to BLACK,
            which draws three filled wedges instead of three thin arcs. */}
        <G opacity={dark ? 0.3 : 0.24} stroke="#8CE8C4" strokeWidth="2">
          <Path d="M1325 400C1336 271 1435 172 1564 160" fill="none" />
          <Path d="M1268 400C1283 238 1401 118 1565 99" fill="none" />
          <Path d="M1207 400C1227 203 1373 57 1566 36" fill="none" />
        </G>

        {/* Copy — the reference's own positions and sizes */}
        <SvgText
          fill={dark ? colors.ink : "#1F2623"}
          fontFamily={typography.family}
          fontSize="54"
          fontWeight="400"
          x="630"
          y="175"
        >
          {title}
        </SvgText>
        <SvgText
          fill={`url(#${accentId})`}
          fontFamily={typography.family}
          fontSize={fitAccentFontSize(accent)}
          fontWeight="700"
          x="630"
          y="272"
        >
          {accent}
        </SvgText>

      </Svg>
      {/* CTA: the owner's plain icon in green, no filled circle (2026-08-14). Sized from
          the measured card so it scales with everything else on it. */}
      <View style={styles.ctaSlot}>
        <ExternalLinkIcon
          color={dark ? colors.primary : "#079B70"}
          size={Math.round(cardWidth * (CTA_ICON_UNITS / CANVAS.width)) || 18}
          strokeWidth={typography.iconStrokeWidth}
        />
      </View>
      {/* The reference's artwork slot, as a share of the canvas, so the art tracks the
          card at any width. pointerEvents none — the card itself is the control. */}
      <View style={styles.artSlot}>
        {art}
      </View>
    </MotionPressable>
  );
}

const pct = (value: number, total: number) =>
  `${(value / total) * 100}%` as `${number}%`;

const styles = StyleSheet.create({
  artSlot: {
    alignItems: "center",
    // In style, not as a prop: the prop is deprecated on react-native-web and
    // `web-style-deprecation-parity` fails the build over it. The card is the control.
    pointerEvents: "none",
    height: pct(ART_SLOT.height, CANVAS.height),
    justifyContent: "center",
    left: pct(ART_SLOT.x, CANVAS.width),
    position: "absolute",
    top: pct(ART_SLOT.y, CANVAS.height),
    width: pct(ART_SLOT.width, CANVAS.width),
  },
  ctaSlot: {
    alignItems: "center",
    bottom: 0,
    justifyContent: "center",
    // Centred on the reference's arrow: cx 1450, cy 210.
    pointerEvents: "none",
    position: "absolute",
    right: pct(CANVAS.width - 1450 - 47, CANVAS.width),
    top: 0,
    width: pct(94, CANVAS.width),
  },
  card: {
    // The reference's own canvas ratio, so the card keeps its shape at any width.
    aspectRatio: CANVAS.width / CANVAS.height,
    width: "100%",
  },
});
