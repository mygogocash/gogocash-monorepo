import { StyleSheet, View } from "react-native";

import { FeatureBetaBadge } from "@mobile/components/FeatureBetaBadge";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { elevationCss } from "@mobile/theme/elevation";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Heart, UserPlus, type IconComponent } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { getServiceTone, type ServiceToneId } from "@mobile/theme/serviceColors";
import { v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

export type MeQuickTileModel = {
  readonly href: string;
  readonly label: string;
  readonly showBeta: boolean;
};

/*
 * Two-up illustrated tiles (Revolut / Grab / Airbnb pattern): Invite your
 * Friends and Favorite Brands. The invite subtitle is the REAL number of
 * people invited only once the backend list is ready and non-zero; before
 * that (loading, empty, fixtures) it is the neutral "Share your invite link"
 * — never a default count. One tile hidden by its flag: the other goes full
 * width. Navigation stays silent (no haptic).
 */
export function MeQuickTiles({
  favorite,
  invite,
  invitedCount,
  onNavigate,
}: {
  readonly favorite: MeQuickTileModel | null;
  readonly invite: MeQuickTileModel | null;
  /** Backend-sourced invite count, or null when it is not known to be real. */
  readonly invitedCount: number | null;
  readonly onNavigate: (href: string) => void;
}) {
  const tc = useCopy();
  if (!invite && !favorite) return null;
  return (
    <View style={styles.row} testID="me-v2-quick-tiles">
      {invite ? (
        <QuickTile
          icon={UserPlus}
          onPress={() => onNavigate(invite.href)}
          showBeta={invite.showBeta}
          subtitle={
            invitedCount !== null && invitedCount > 0
              ? tc("{count} invited", { count: invitedCount })
              : tc("Share your invite link")
          }
          testID="me-v2-tile-invite"
          title={tc(invite.label)}
          tone="referral"
        />
      ) : null}
      {favorite ? (
        <QuickTile
          icon={Heart}
          onPress={() => onNavigate(favorite.href)}
          showBeta={favorite.showBeta}
          subtitle={tc("Brands you saved")}
          testID="me-v2-tile-favorite"
          title={tc(favorite.label)}
          tone="favorite"
        />
      ) : null}
    </View>
  );
}

function QuickTile({
  icon: Icon,
  onPress,
  showBeta,
  subtitle,
  testID,
  title,
  tone,
}: {
  readonly icon: IconComponent;
  readonly onPress: () => void;
  readonly showBeta: boolean;
  readonly subtitle: string;
  readonly testID: string;
  readonly title: string;
  readonly tone: ServiceToneId;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const hue = getServiceTone(colors, tone);
  const tc = useCopy();
  return (
    <SpringPressable
      accessibilityLabel={[title, subtitle, showBeta ? tc("Beta") : ""].filter(Boolean).join(", ")}
      accessibilityRole="button"
      contentStyle={[
        styles.tile,
        {
          backgroundColor: colors.card,
          borderColor: surfaces.borderSubtle,
          boxShadow: colors.isDark ? "none" : elevationCss(colors, "card"),
        },
      ]}
      onPress={onPress}
      pressScale={motion.scale.press}
      style={styles.cell}
      testID={testID}
    >
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.blob, { backgroundColor: hue.tint, pointerEvents: "none" }]}
      />
      <View style={styles.topRow}>
        <View style={[styles.plate, { backgroundColor: hue.tint }]}>
          <Icon color={hue.fg} size={22} weight="duotone" />
        </View>
        {showBeta ? <FeatureBetaBadge /> : null}
      </View>
      <View style={styles.copy}>
        <Text numberOfLines={1} style={[styles.title, { color: surfaces.inkStrong }]}>
          {title}
        </Text>
        <Text numberOfLines={1} style={[styles.subtitle, { color: colors.muted }]}>
          {subtitle}
        </Text>
      </View>
    </SpringPressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: 12,
  },
  cell: {
    flex: 1,
    minWidth: 0,
  },
  tile: {
    minHeight: 112,
    padding: 14,
    borderWidth: 1,
    borderRadius: v2Shape.card,
    overflow: "hidden",
    justifyContent: "space-between",
    gap: 12,
  },
  blob: {
    position: "absolute",
    right: -16,
    bottom: -16,
    width: 64,
    height: 64,
    borderRadius: v2Shape.pill,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  plate: {
    width: 40,
    height: 40,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  copy: {
    gap: 2,
  },
  title: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
});
