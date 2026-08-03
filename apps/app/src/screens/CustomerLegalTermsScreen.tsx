import { Link } from "expo-router";
import { StyleSheet, Text, View } from "react-native";

import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { MotionPressable } from "@mobile/components/MotionPressable";
import {
  getProfileMenuIcon,
  type ProfileMenuIcon,
} from "@mobile/components/profileMenuIcons";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  LEGAL_GROUP_LABEL,
  useLegalGroupChildren,
} from "@mobile/legal/legalNavigation";
import { type ThemeColors } from "@mobile/theme/colorPalettes";
import { ChevronRight as ChevronRightIcon } from "@mobile/theme/icons";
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
export function CustomerLegalTermsScreen() {
  const styles = useThemedStyles(createLegalTermsStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const children = useLegalGroupChildren();

  return (
    <AccountPageShell activeRouteId="profile" title={tc(LEGAL_GROUP_LABEL)}>
      <View style={styles.group}>
        {children.map((item) => {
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
    </AccountPageShell>
  );
}

function createLegalTermsStyles(colors: ThemeColors) {
  return StyleSheet.create({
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
      fontSize: 15,
      fontWeight: "500",
      lineHeight: 20,
    },
  });
}
