import { StyleSheet, View } from "react-native";

import { resolveGoLinkMode } from "@mobile/config/featureFlags";
import { useCopy } from "@mobile/i18n/useCopy";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Text } from "@mobile/theme/AppText";
import { radii, typography } from "@mobile/theme/tokens";

// Shared GoLink coming-soon nav helpers so BOTH bottom-nav components (the home
// screen's and the shell's) render the "GoGoLink" tab identically while it is in
// the coming-soon state: dimmed, badged "Soon", and non-interactive.

/** Opacity applied to the GoLink tab / box while it is in the coming-soon state. */
export const GOLINK_COMING_SOON_OPACITY = 0.5;

/** True when THIS nav item is the GoLink tab AND GoLink is in coming-soon mode. */
export function isGoLinkComingSoonTab(href: string): boolean {
  return href === "/golink" && resolveGoLinkMode() === "comingSoon";
}

/** Small "Soon" pill overlaid on the GoGoLink tab icon in coming-soon mode. */
export function GoLinkSoonBadge() {
  const tc = useCopy();
  const { colors } = useTheme();
  return (
    <View style={[styles.badge, { backgroundColor: colors.primary }]}>
      <Text style={styles.badgeText}>{tc("Soon")}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    // A View defaults to alignItems: "stretch", so the label filled the pill and
    // sat wherever its own line box put it. Centre on both axes instead.
    alignItems: "center",
    borderRadius: radii.chip,
    justifyContent: "center",
    paddingHorizontal: 6,
    paddingVertical: 2,
    position: "absolute",
    right: -12,
    top: -8,
  },
  badgeText: {
    color: "#FFFFFF",
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "700",
    // Explicit: an unset lineHeight is platform-dependent, so 1pt of vertical
    // padding cannot centre the glyph reliably. 11 leaves 1pt above and below a
    // 9px cap height, which the padding then mirrors.
    lineHeight: 18,
    textAlign: "center",
  },
});
