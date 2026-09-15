import { Link } from "expo-router";
import { ScrollView } from "react-native";
import {
  webBrowseShortcuts,
  webHomeSectionOrder,
} from "@mobile/design/webDesignParity";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { motion } from "@mobile/theme/motion";
import { Text } from "@mobile/theme/AppText";
import { ShortcutIcon } from "./ShortcutIcon";
import { useHomeScreenStyles } from "./homeScreenHooks";

/**
 * The 38pt pill is a web-parity constant (`mobileShellLayout.shortcutPillHeight`),
 * so the touch target is raised with hitSlop rather than by growing the pill —
 * 38 + 8 + 8 = 54, clear of the 44pt minimum.
 *
 * Horizontal slop is 4 a side, exactly half the row's 8pt gap, so two neighbouring
 * pills' touch areas meet without overlapping. Any more and a tap aimed at the edge
 * of "Fashion" could land on "Travel".
 */
const SHORTCUT_PILL_HIT_SLOP = {
  bottom: 8,
  left: 4,
  right: 4,
  top: 8,
} as const;

export function BrowseShortcuts() {
  const styles = useHomeScreenStyles();
  const tc = useCopy();

  if (!webHomeSectionOrder.includes("browseShortcuts")) {
    return null;
  }

  return (
    <ScrollView
      contentContainerStyle={styles.shortcutRow}
      horizontal
      showsHorizontalScrollIndicator={false}
      testID="browse-shortcuts-scroll-viewport"
    >
      {webBrowseShortcuts.map((shortcut) => (
        <Link asChild href={shortcut.href as never} key={shortcut.id}>
          <MotionPressable
            accessibilityLabel={tc(shortcut.label)}
            accessibilityRole="button"
            hitSlop={SHORTCUT_PILL_HIT_SLOP}
            pressScale={motion.scale.subtlePress}
            style={styles.shortcutPill}
          >
            <ShortcutIcon name={shortcut.icon} />
            <Text
              ellipsizeMode="tail"
              numberOfLines={1}
              style={styles.shortcutText}
            >
              {tc(shortcut.label)}
            </Text>
          </MotionPressable>
        </Link>
      ))}
    </ScrollView>
  );
}
