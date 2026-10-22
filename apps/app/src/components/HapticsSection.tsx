import { Platform, StyleSheet, Switch, View } from "react-native";

import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { setHapticsEnabled, useHapticsEnabled } from "@mobile/lib/hapticsPreference";
import { SETTINGS_GUIDE_COPY } from "@mobile/screens/guide/settings/settingsGuideCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Text } from "@mobile/theme/AppText";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

type HapticsSectionProps = {
  /** Injectable for tests; defaults to the running platform. */
  platformOs?: string;
};

/**
 * The Haptics switch on the current Account Settings page (owner, 2026-10-22):
 * on by default, this device only. Same preference and copy as the design-mix
 * Settings screen, so the two never disagree. Absent on web, which has no
 * haptics.
 */
export function HapticsSection({ platformOs = Platform.OS }: HapticsSectionProps = {}) {
  const styles = useThemedStyles(createHapticsSectionStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const on = useHapticsEnabled();

  if (platformOs === "web") {
    return null;
  }

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{tc(SETTINGS_GUIDE_COPY.haptics)}</Text>
      <View style={styles.row}>
        <Text numberOfLines={2} style={styles.label}>
          {tc(SETTINGS_GUIDE_COPY.hapticsSub)}
        </Text>
        <Switch
          accessibilityLabel={tc(SETTINGS_GUIDE_COPY.hapticsSub)}
          ios_backgroundColor={colors.border}
          onValueChange={(next) => {
            // Switch first, so turning it on is the first haptic it allows; turning it off is silent.
            void setHapticsEnabled(next);
            if (next) playHaptic("toggle");
          }}
          thumbColor={colors.white}
          trackColor={{ false: colors.border, true: colors.primary }}
          value={on}
        />
      </View>
    </View>
  );
}

function createHapticsSectionStyles(colors: ThemeColors) {
  return StyleSheet.create({
    label: {
      color: colors.muted,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 17,
      minWidth: 0,
    },
    // Matches BiometricUnlockSection's row, so the switches on this page line up.
    row: {
      alignItems: "center",
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      minHeight: 56,
      paddingHorizontal: spacing.md,
      paddingVertical: 8,
    },
    section: {
      gap: spacing.md,
    },
    sectionTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "600",
    },
  });
}
