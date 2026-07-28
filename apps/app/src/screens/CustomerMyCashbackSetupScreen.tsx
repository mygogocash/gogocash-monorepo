import { Link } from "expo-router";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChevronLeft as ChevronLeftIcon } from "@mobile/theme/icons";

import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { ProfileMyCashbackLinkSection } from "@mobile/components/ProfileMyCashbackLinkSection";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { spacing, typography } from "@mobile/theme/tokens";

/**
 * Dedicated MyCashBack Setup (#1119) — link/manage MCB accounts outside the
 * buried Personal Information form. Reuses ProfileMyCashbackLinkSection.
 */
export function CustomerMyCashbackSetupScreen() {
  const styles = useThemedStyles(createMyCashbackSetupStyles);
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;

  return (
    <AccountPageShell activeRouteId="profile" showTitle={false} title={tc("Profile")}>
      <View style={styles.viewport}>
        {isDesktop ? null : (
          <View style={[styles.topBar, { paddingTop: Math.max(spacing.md, insets.top) }]}>
            <Link asChild href="/profile">
              <Pressable accessibilityRole="link" style={styles.backRow}>
                <ChevronLeftIcon color={styles.backText.color as string} size={20} strokeWidth={2} />
                <Text style={styles.backText}>{tc("Profile")}</Text>
              </Pressable>
            </Link>
          </View>
        )}
        <ScrollView
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
        >
          <Text style={styles.title}>{tc("MyCashBack Setup")}</Text>
          <Text style={styles.intro}>
            {tc(
              "Link your MyCashBack account to recover your cashback balance in GoGoCash — works for every sign-in method.",
            )}
          </Text>
          <ProfileMyCashbackLinkSection />
        </ScrollView>
      </View>
    </AccountPageShell>
  );
}

function createMyCashbackSetupStyles(colors: ThemeColors) {
  return StyleSheet.create({
    viewport: {
      backgroundColor: colors.background,
      flex: 1,
    },
    topBar: {
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.sm,
    },
    backRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.xs,
    },
    backText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "500",
    },
    content: {
      gap: spacing.lg,
      paddingBottom: spacing.xl,
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
    },
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "700",
    },
    intro: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 22,
    },
  });
}
