import { StyleSheet, View } from "react-native";

import {
  formatActivityTabBadge,
  type ActivityTabUnread,
} from "@mobile/chat/activityTabUnread";
import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape } from "@mobile/theme/v2Tokens";

/** Disc diameter; the ring adds `RING` on each side. */
const DISC = 16;
const RING = 2;

/**
 * Text on the danger disc. Light: white on #CD0D0D (5.7:1). Dark: the bar's
 * own card colour on #F87171 (6.0:1); white there would be 2.8:1.
 */
export function activityTabBadgeInk(colors: Pick<ThemeColors, "isDark" | "card" | "white">) {
  return colors.isDark ? colors.card : colors.white;
}

/**
 * The unread count on the v2 Activity bottom-bar tab (in-app support chat plan
 * §10.1): a danger disc with a 2dp ring in the bar colour, "1"–"9" then "9+".
 * Sits at the top-right of the 24dp tab glyph.
 *
 * Decorative for assistive tech: the tab's own label says "Activity, N unread
 * messages", so the badge is hidden rather than read twice. No motion: it
 * appears and updates in place, which is also the Reduce Motion behaviour.
 */
export function ActivityTabBadgeV2({ unread }: { readonly unread: ActivityTabUnread | null }) {
  const { colors } = useTheme();
  const text = formatActivityTabBadge(unread);
  if (text === null) return null;
  return (
    <View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.badge, { backgroundColor: colors.danger, borderColor: colors.card }]}
      testID="activity-tab-badge"
    >
      <Text
        maxFontSizeMultiplier={1.3}
        numberOfLines={1}
        style={[styles.count, { color: activityTabBadgeInk(colors) }]}
      >
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    borderWidth: RING,
    justifyContent: "center",
    left: 14,
    // Min, not fixed: larger Dynamic Type grows the disc instead of clipping.
    minHeight: DISC + RING * 2,
    minWidth: DISC + RING * 2,
    paddingHorizontal: 3,
    pointerEvents: "none",
    position: "absolute",
    top: -8,
  },
  count: {
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
    includeFontPadding: false,
    lineHeight: 16,
    textAlign: "center",
  },
});
