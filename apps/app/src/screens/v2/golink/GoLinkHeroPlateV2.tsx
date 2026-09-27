import { useMemo, useState } from "react";
import {
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import Animated from "react-native-reanimated";

import { IllustrationCard } from "@mobile/components/v2/IllustrationCard";
import { ServiceArt } from "@mobile/components/v2/serviceArt/ServiceArt";
import { SparkleField, type SparkleSpec } from "@mobile/components/v2/SparkleField";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { ClipboardText, Copy, ShoppingBag, type IconComponent } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";

import { GOLINK_V2, GoLinkDecorative, goLinkV2Palette, type GoLinkV2Palette } from "./goLinkV2Parts";

/** Inset of the steps column inside the plate (dp). */
const STEPS_INSET = 16;
/** Vertical gap between chips; a connector fills it (dp). */
const CHIP_GAP = 8;
/** Chip padding, top / right / bottom / left. */
const CHIP_PAD = { top: 6, right: 12, bottom: 6, left: 6 } as const;
const ART_LEFT = 12;
const CONNECTOR_WIDTH = 2;

/*
 * The v2 GoGoLink hero: a violet illustration plate (Gojek's saturated card
 * whose art breaks its top edge) carrying the three steps members already
 * know from the legacy header, as white numbered chips joined by connectors:
 * Copy link -> Paste here -> Shop & earn.
 *
 * The plate, art, sparkles and connectors are decorative and hidden from
 * assistive tech. Each chip is one accessible element read as "1. Copy link".
 *
 * Size: the width is measured from the slot (starting from the sheet's
 * content width so the first paint is right on phones), and the height grows
 * with the measured chips, so large text never overflows the plate. The
 * gradient is painted at those numeric sizes (LinearGradientFill through
 * IllustrationCard), never at "100%", which native Svg would freeze at its
 * first size.
 *
 * Motion: the art pops once per app session and the chips rise in a short
 * stagger, once per session each. Sparkles are static. Reduce Motion: none.
 */
export function GoLinkHeroPlateV2() {
  const { colors } = useTheme();
  const palette = goLinkV2Palette(colors);
  const tc = useCopy();
  const { height, width } = useWindowDimensions();
  const short = height < GOLINK_V2.shortScreenHeight;
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const [stepsHeight, setStepsHeight] = useState(0);
  const art = useSessionEntrance("golink-v2:hero-art", 0, "pop");

  const plateWidth =
    measuredWidth ??
    Math.max(0, Math.min(width, GOLINK_V2.sheetMaxWidth) - 2 * GOLINK_V2.gutter);
  const plateHeight = Math.max(
    short ? GOLINK_V2.plateMinHeightShort : GOLINK_V2.plateMinHeight,
    stepsHeight + 2 * STEPS_INSET,
  );
  const artSize = short ? GOLINK_V2.artSizeShort : GOLINK_V2.artSize;

  // Left-zone sparkles are placed in dp (converted to the field's fractions),
  // so they stay beside the art and clear of the chips at any plate width.
  const sparkles = useMemo<readonly SparkleSpec[]>(() => {
    const safeWidth = Math.max(1, plateWidth);
    return [
      { x: 118 / safeWidth, y: 0.1, size: 14, tone: "shine" },
      { x: 22 / safeWidth, y: 0.8, size: 10, tone: "goldLight" },
      { x: 96 / safeWidth, y: 0.76, size: 8, tone: "shine" },
      { x: 0.97, y: 0.9, size: 12, tone: "goldLight" },
    ];
  }, [plateWidth]);

  const steps: ReadonlyArray<{ readonly label: string; readonly Icon: IconComponent }> = [
    { label: tc("Copy link"), Icon: Copy },
    { label: tc("Paste here"), Icon: ClipboardText },
    { label: tc("Shop & earn"), Icon: ShoppingBag },
  ];

  const onSlotLayout = (event: LayoutChangeEvent) => {
    const next = Math.round(event.nativeEvent.layout.width);
    if (next > 0 && next !== measuredWidth) setMeasuredWidth(next);
  };
  const onStepsLayout = (event: LayoutChangeEvent) => {
    const next = Math.ceil(event.nativeEvent.layout.height);
    if (next !== stepsHeight) setStepsHeight(next);
  };

  return (
    <View onLayout={onSlotLayout} style={styles.slot}>
      <IllustrationCard
        direction="diagonal135"
        fill={palette.plateStops}
        height={plateHeight}
        radius={GOLINK_V2.plateRadius}
        testID="golink-v2-hero"
        width={plateWidth}
      >
        <Animated.View
          style={[
            styles.art,
            { height: artSize, left: ART_LEFT, top: -GOLINK_V2.artRise, width: artSize },
            art.style,
          ]}
        >
          <ServiceArt id="golink" size={artSize} />
        </Animated.View>
        <SparkleField
          animated={false}
          height={plateHeight}
          sparkles={sparkles}
          width={plateWidth}
        />
        <View onLayout={onStepsLayout} style={styles.steps} testID="golink-v2-steps">
          {steps.map((step, index) => (
            <GoLinkStepChipV2
              Icon={step.Icon}
              index={index}
              // The step list is a constant; index keys are stable.
              key={index}
              label={step.label}
              palette={palette}
              withConnector={index < steps.length - 1}
            />
          ))}
        </View>
      </IllustrationCard>
    </View>
  );
}

function GoLinkStepChipV2({
  Icon,
  index,
  label,
  palette,
  withConnector,
}: {
  readonly Icon: IconComponent;
  readonly index: number;
  readonly label: string;
  readonly palette: GoLinkV2Palette;
  readonly withConnector: boolean;
}) {
  const entrance = useSessionEntrance(`golink-v2:step-${index}`, index + 1, "rise");
  const number = index + 1;

  return (
    <Animated.View style={[styles.chipSlot, entrance.style]}>
      <View
        accessible
        accessibilityLabel={`${number}. ${label}`}
        accessibilityRole="text"
        style={[styles.chip, { backgroundColor: palette.chipFill }]}
        testID={`golink-v2-step-${number}`}
      >
        <GoLinkDecorative>
          <View style={[styles.numeral, { backgroundColor: palette.tone.solid }]}>
            <Text style={[styles.numeralText, { color: palette.tone.onSolid }]}>{number}</Text>
          </View>
        </GoLinkDecorative>
        <GoLinkDecorative>
          <Icon color={palette.tone.fg} size={16} weight="bold" />
        </GoLinkDecorative>
        <Text numberOfLines={2} style={[styles.chipLabel, { color: palette.chipInk }]}>
          {label}
        </Text>
      </View>
      {withConnector ? (
        <View
          accessible={false}
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.connector, { backgroundColor: palette.connector }]}
        />
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  slot: {
    alignSelf: "stretch",
  },
  art: {
    pointerEvents: "none",
    position: "absolute",
  },
  steps: {
    left: GOLINK_V2.plateArtZone,
    position: "absolute",
    right: STEPS_INSET,
    top: STEPS_INSET,
  },
  chipSlot: {
    alignItems: "flex-start",
  },
  chip: {
    alignItems: "center",
    alignSelf: "flex-start",
    borderRadius: GOLINK_V2.pillRadius,
    flexDirection: "row",
    gap: 8,
    maxWidth: "100%",
    minHeight: GOLINK_V2.chipMinHeight,
    paddingBottom: CHIP_PAD.bottom,
    paddingLeft: CHIP_PAD.left,
    paddingRight: CHIP_PAD.right,
    paddingTop: CHIP_PAD.top,
  },
  numeral: {
    alignItems: "center",
    borderRadius: GOLINK_V2.numeralSize / 2,
    height: GOLINK_V2.numeralSize,
    justifyContent: "center",
    width: GOLINK_V2.numeralSize,
  },
  numeralText: {
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    fontWeight: "600",
    lineHeight: 18,
  },
  chipLabel: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 18,
  },
  // Centred under the numeral disc: left padding + half the disc - half the line.
  connector: {
    height: CHIP_GAP,
    marginLeft: CHIP_PAD.left + GOLINK_V2.numeralSize / 2 - CONNECTOR_WIDTH / 2,
    opacity: 0.7,
    width: CONNECTOR_WIDTH,
  },
});
