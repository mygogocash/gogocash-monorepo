import { StyleSheet, View } from "react-native";
import Svg, { Circle } from "react-native-svg";

import type { ReferralCardCopy } from "@mobile/api/referralBonusCopy";
import { LinearGradientFill, type GradientFillStop } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { ServiceArt } from "@mobile/components/v2/serviceArt/ServiceArt";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Share2 } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

import { resolveShopV2ReferralCopy } from "./shopV2ExtrasModel";

const BAND_HEIGHT = 96;
const ART_PLATE = 72;
const ART_SIZE = 56;

/*
 * v2 referral promo (Gojek promo-card pattern): a vivid referral-hue band with
 * the Invite Friends illustration, then the SAME copy the legacy card shows.
 * `referralCopy` is the controller's buildReferralCardCopy(
 * referralCashBonusPercent(useReferralProgramme()), …) — the live percent,
 * never a number typed here — and `onShare` is the controller's
 * handleShareReferral (a guest signs in first; a member copies their own
 * invite link, then toasts). The controller draws this card only while the
 * admin bonus switch is on and the percent is live (#3101); the number-free
 * headline remains for a caller that passes no percent, never the fixture's
 * figure. The title carries the percent, so it stays strong ink: colour marks
 * the band, never the figure.
 */
export function ShopV2ReferralCard({
  bonusPercent,
  onShare,
  referralCopy: controllerCopy,
}: {
  /** The live percent (referralCashBonusPercent); undefined when none is known. */
  readonly bonusPercent: number | undefined;
  readonly onShare: () => void;
  readonly referralCopy: ReferralCardCopy;
}) {
  const tc = useCopy();
  const referralCopy = resolveShopV2ReferralCopy(controllerCopy, bonusPercent);
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tone = getServiceTone(colors, "referral");
  const bandStops: ReadonlyArray<GradientFillStop> = [
    ["0", tone.gradient[0]],
    ["1", tone.gradient[1]],
  ];

  return (
    <SurfaceCard style={styles.card} testID="shop-detail-v2-referral">
      <View style={styles.band} testID="shop-detail-v2-referral-band">
        <LinearGradientFill direction="diagonal135" stops={bandStops} />
        {/* The View hides the decoration: react-native-svg would pass these
            props straight to the web DOM. */}
        <View
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          style={styles.bubbles}
        >
          <Svg height="100%" width="100%">
            <Circle cx="12%" cy="118%" fill={tone.onSolid} fillOpacity={0.14} r={44} />
            <Circle cx="58%" cy="-10%" fill={tone.onSolid} fillOpacity={0.12} r={30} />
            <Circle cx="94%" cy="96%" fill={tone.onSolid} fillOpacity={0.16} r={36} />
          </Svg>
        </View>
        <View style={styles.bandRow}>
          <View style={[styles.eyebrow, { backgroundColor: colors.card }]}>
            <Text numberOfLines={1} style={[styles.eyebrowText, { color: colors.ink }]}>
              {tc("Invite Friends")}
            </Text>
          </View>
          <View style={[styles.artPlate, { backgroundColor: tone.onSolid }]}>
            <ServiceArt id="referral" size={ART_SIZE} />
          </View>
        </View>
      </View>
      <View style={styles.body}>
        <Text numberOfLines={2} style={[styles.title, { color: surfaces.inkStrong }]}>
          {tc(referralCopy.title)}
        </Text>
        <Text numberOfLines={2} style={[styles.subtitle, { color: colors.ink }]}>
          {tc(referralCopy.subtitle)}
        </Text>
        <Text style={[styles.copy, { color: colors.muted }]}>{tc(referralCopy.body)}</Text>
        <SpringPressable
          accessibilityRole="button"
          contentStyle={[styles.share, { backgroundColor: tone.solid }]}
          onPress={onShare}
          pressScale={motion.scale.press}
          style={styles.shareCell}
          testID="shop-detail-v2-referral-share"
        >
          <View
            accessibilityElementsHidden
            aria-hidden
            importantForAccessibility="no-hide-descendants"
          >
            <Share2 color={tone.onSolid} size={18} weight="bold" />
          </View>
          <Text numberOfLines={1} style={[styles.shareText, { color: tone.onSolid }]}>
            {tc(referralCopy.actionLabel)}
          </Text>
        </SpringPressable>
      </View>
    </SurfaceCard>
  );
}

const styles = StyleSheet.create({
  card: {
    overflow: "hidden",
  },
  band: {
    height: BAND_HEIGHT,
    overflow: "hidden",
    position: "relative",
  },
  bubbles: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    pointerEvents: "none",
  },
  bandRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
  },
  eyebrow: {
    minHeight: 28,
    justifyContent: "center",
    paddingHorizontal: 12,
    borderRadius: v2Shape.pill,
  },
  eyebrowText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  artPlate: {
    width: ART_PLATE,
    height: ART_PLATE,
    borderRadius: ART_PLATE / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  body: {
    gap: 4,
    padding: 16,
  },
  title: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "700",
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  copy: {
    fontSize: 13,
    lineHeight: 18,
  },
  shareCell: {
    alignSelf: "flex-start",
    marginTop: 12,
  },
  share: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 20,
    borderRadius: v2Shape.pill,
  },
  shareText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
});
