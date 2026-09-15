import { Link } from "expo-router";
import { StyleSheet, View } from "react-native";

import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { MotionPressable } from "@mobile/components/MotionPressable";
import {
  getProfileMenuIcon,
  type ProfileMenuIcon,
} from "@mobile/components/profileMenuIcons";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  LEGAL_GROUP_LABEL,
  partitionLegalGroupChildren,
  useLegalGroupChildren,
} from "@mobile/legal/legalNavigation";
import { type ThemeColors } from "@mobile/theme/colorPalettes";
import { Text } from "@mobile/theme/AppText";
import {
  ChevronRight as ChevronRightIcon,
} from "@mobile/theme/icons";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * #1344 — `GoGoCash Terms and Conditions`.
 *
 * The four legal rows used to sit as peers in the profile menu, which made a
 * short menu read as a wall of near-identical entries. They now live here,
 * behind one parent row.
 *
 * The list is NOT hard-coded: it renders exactly the items
 * `groupLegalProfileMenuItems` pulled out of the profile menu, so a newly
 * published legal document appears here automatically instead of reappearing
 * as a loose top-level row.
 */
/**
 * The two group headings (founder call 2026-08-14). Declared here rather than inline so the
 * Thai-coverage suite can see them: `tc()` resolves Thai by looking the ENGLISH string up,
 * so a literal it cannot find renders English to Thai members with nothing failing.
 */
const LEGAL_CHOICES_HEADING = "Your choices";
const LEGAL_DOCUMENTS_HEADING = "Documents";

export function CustomerLegalTermsScreen() {
  const tc = useCopy();
  const { choices, documents } = partitionLegalGroupChildren(
    useLegalGroupChildren(),
  );

  return (
    /*
     * The shared Profile sub-page layout — see ProfileSubPageFrame.
     *
     * #1423 gave this page a back row because it had none: a member who tapped in could
     * only leave with the OS gesture. It was built "same shape as those screens rather
     * than a new one", and that shape is now a component — so the copy goes and the page
     * takes the original, along with the sheet and the locked 24/16 rhythm.
     */
    <ProfileSubPageFrame title={tc(LEGAL_GROUP_LABEL)}>
      {/* Founder call 2026-08-14: the row you CHANGE is split from the rows you READ. All
          four looked identical, so the only actionable one was buried among three a member
          opens once. Each group renders only when it has rows — the document list is
          dynamic, and a heading over nothing is worse than no heading. */}
      <LegalMenuGroup heading={LEGAL_CHOICES_HEADING} items={choices} />
      <LegalMenuGroup heading={LEGAL_DOCUMENTS_HEADING} items={documents} />
    </ProfileSubPageFrame>
  );
}

/** One headed group of menu rows. Renders nothing at all when it has no rows. */
function LegalMenuGroup({
  heading,
  items,
}: {
  heading: string;
  items: readonly { href: string; label: string }[];
}) {
  const styles = useThemedStyles(createLegalTermsStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  if (items.length === 0) return null;

  return (
    <View>
      <Text style={styles.groupHeading}>{tc(heading)}</Text>
      <View style={styles.group}>
        {items.map((item) => {
          const Icon: ProfileMenuIcon = getProfileMenuIcon(item.label);
          return (
            <Link asChild href={item.href} key={item.href}>
              <MotionPressable
                accessibilityLabel={tc(item.label)}
                accessibilityRole="link"
                pressScale={0.98}
                style={styles.row}
              >
                <Icon
                  color={colors.primaryDark}
                  size={24}
                  strokeWidth={typography.iconStrokeWidth}
                />
                <Text numberOfLines={1} style={styles.rowLabel}>
                  {tc(item.label)}
                </Text>
                <ChevronRightIcon
                  color={colors.muted}
                  size={20}
                  strokeWidth={typography.iconStrokeWidth}
                />
              </MotionPressable>
            </Link>
          );
        })}
      </View>
    </View>
  );
}

function createLegalTermsStyles(colors: ThemeColors) {
  return StyleSheet.create({
    groupHeading: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "700",
      letterSpacing: 0.6,
      paddingBottom: 6,
      paddingHorizontal: 4,
      textTransform: "uppercase",
    },
    group: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      overflow: "hidden",
    },
    row: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: spacing.md,
      // 44pt floor: these rows are the only route to the legal pages.
      minHeight: 56,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    rowLabel: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "500",
      lineHeight: 20,
    },
  });
}
