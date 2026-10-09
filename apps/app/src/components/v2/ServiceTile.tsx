import { useEffect } from "react";
import { iosTextWeight } from "@mobile/design/designMixType";
import { StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { ServiceArt } from "@mobile/components/v2/serviceArt/ServiceArt";
import { SERVICE_BANK_PLATE, ServiceBankIcon } from "@mobile/components/v2/ServiceBankIcon";
import { SERVICE_ART_TILE } from "@mobile/components/v2/serviceArt/serviceArtShapes";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import {
  v2ChromeLabelLines,
  v2ChromeLabelMaxFontScale,
  v2Shape,
} from "@mobile/theme/v2Tokens";

type ServiceTileProps = {
  readonly id: string;
  readonly label: string;
  readonly onPress: () => void;
  /** Visible but not actionable (GoLink "coming soon" policy). */
  readonly disabled?: boolean;
  /** Muted badge text for a disabled tile, e.g. tc("Soon"). */
  readonly badge?: string;
  readonly accessibilityLabel: string;
  /** Entrance group; tiles in one group stagger by `index`. */
  readonly entranceKey: string;
  readonly index: number;
  readonly testID?: string;
  /** Local design mix "icons B": a simple icon on a round plate instead of the art. */
  readonly look?: "art" | "bank";
};

/*
 * Gojek-pattern service tile: a pastel squircle in the service's own hue with
 * colourful flat-3D art (serviceArt/) that hangs slightly past the plate's
 * top-right corner, the label in ink below (never the hue — colour finds, text
 * confirms). The art is identical in light and dark; only the plate re-tints.
 * On first appearance the tile pops in on the gentle spring and its art gives
 * one small "hello" tilt on the bouncy spring — the only overshoot, once per
 * session. Press dips to `motion.scale.tilePress`. A disabled ("Soon") tile
 * keeps its silhouette in the neutral More palette, without the gold accent.
 */
export function ServiceTile({
  id,
  label,
  onPress,
  disabled = false,
  badge,
  accessibilityLabel,
  entranceKey,
  index,
  testID,
  look = "art",
}: ServiceTileProps) {
  const { colors } = useTheme();
  const reducedMotion = useReducedMotion();
  const tone = getServiceTone(colors, disabled ? "more" : id);
  const { style: entrance, firstPlay } = useSessionEntrance(
    `${entranceKey}:${id}`,
    index,
    "pop",
  );
  const tilt = useSharedValue(0);

  useEffect(() => {
    if (!firstPlay || reducedMotion || disabled) return;
    // One greeting per session, after the pop lands.
    const delay =
      Math.min(index, motion.staggerMaxItems - 1) * motion.staggerStep +
      motion.duration.base;
    tilt.value = withDelay(
      delay,
      withSequence(
        withTiming(-8, timingConfig(motion.duration.fast, "out")),
        withSpring(0, springConfig("bouncy")),
      ),
    );
  }, [disabled, firstPlay, index, reducedMotion, tilt]);

  const artStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${tilt.value}deg` }],
  }));

  return (
    <SpringPressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      pressScale={motion.scale.tilePress}
      style={styles.cell}
      contentStyle={styles.content}
      testID={testID}
    >
      <Animated.View style={[styles.plateBox, look === "bank" ? styles.plateBoxBank : null, entrance]}>
        {look === "bank" ? (
          <ServiceBankIcon disabled={disabled} id={id} />
        ) : (
          <>
            <View style={[styles.plate, { backgroundColor: tone.tint }]} />
            <Animated.View
              style={[styles.art, disabled ? styles.artDisabled : null, artStyle]}
            >
              <ServiceArt disabled={disabled} id={id} size={SERVICE_ART_TILE.art} />
            </Animated.View>
          </>
        )}
        {badge ? (
          <View
            style={[
              styles.badge,
              { backgroundColor: colors.fieldMuted, borderColor: colors.border },
            ]}
          >
            <Text numberOfLines={1} style={[styles.badgeText, { color: colors.muted }]}>
              {badge}
            </Text>
          </View>
        ) : null}
      </Animated.View>
      {/* A quarter-width cell: at 200% text "GoGoTrack" was split mid-word
          and cut ("GoGoTr"). A Latin word gets one line; a phrase ("Invite
          Friends") and any Thai label ("ร้านค้าที่ชื่นชอบ") get two, capped
          and shrink-to-fit on native; the tile's accessibilityLabel keeps
          the full name. */}
      <Text
        adjustsFontSizeToFit
        ellipsizeMode="tail"
        maxFontSizeMultiplier={v2ChromeLabelMaxFontScale}
        numberOfLines={v2ChromeLabelLines(label)}
        style={[styles.label, look === "bank" ? styles.labelBank : null, look === "bank" ? iosTextWeight("label") : null, { color: disabled ? colors.muted : colors.ink }]}
      >
        {label}
      </Text>
    </SpringPressable>
  );
}

/**
 * A tile's exact footprint — the same cell, plate box and label box — with no
 * art, animation, press handling or entrance: what Home holds in place while
 * the member's saved order loads, so the real tiles mount once.
 */
export function ServiceTileFootprint({ label }: { readonly label: string }) {
  return (
    <View style={styles.cell}>
      <View style={styles.content}>
        <View style={styles.plateBox} />
        <Text
          adjustsFontSizeToFit
          ellipsizeMode="tail"
          maxFontSizeMultiplier={v2ChromeLabelMaxFontScale}
          numberOfLines={v2ChromeLabelLines(label)}
          style={styles.label}
        >
          {label}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  cell: {
    width: "25%",
    minHeight: 88,
    alignItems: "center",
  },
  content: {
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 2,
  },
  plateBox: {
    width: SERVICE_ART_TILE.plate,
    height: SERVICE_ART_TILE.plate,
    // The art and the Soon badge deliberately hang past the plate.
    overflow: "visible",
  },
  plate: {
    width: SERVICE_ART_TILE.plate,
    height: SERVICE_ART_TILE.plate,
    borderRadius: v2Shape.tile + 4,
  },
  art: {
    position: "absolute",
    top: -SERVICE_ART_TILE.overflow,
    right: -SERVICE_ART_TILE.overflow,
    width: SERVICE_ART_TILE.art,
    height: SERVICE_ART_TILE.art,
  },
  artDisabled: {
    opacity: SERVICE_ART_TILE.disabledOpacity,
  },
  badge: {
    position: "absolute",
    top: -8,
    right: -10,
    borderWidth: 1,
    borderRadius: v2Shape.pill,
    paddingHorizontal: 6,
  },
  badgeText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  label: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    textAlign: "center",
  },
  // Local design mix "icons B": the bank apps' menu words, in an even number.
  plateBoxBank: {
    width: SERVICE_BANK_PLATE,
    height: SERVICE_BANK_PLATE,
  },
  labelBank: {
    fontSize: 12,
    lineHeight: 16,
  },
});
