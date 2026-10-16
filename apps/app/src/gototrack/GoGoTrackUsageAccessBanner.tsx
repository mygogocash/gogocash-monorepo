import { useCallback, useEffect } from "react";
import { AppState, StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { webGoGoTrackPermissionsPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { haptics } from "@mobile/lib/haptics";
import { motion } from "@mobile/theme/motion";
import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing } from "@mobile/theme/tokens";

import type { GoGoTrackDetector } from "./detector";
import { useGoGoTrack } from "./useGoGoTrack";

const { usageAccessPrimer, usageAccessPrimerSteps } = webGoGoTrackPermissionsPage;

const permissionsScopeApi = {
  detect: async () => ({ matched: false }),
};

type GoGoTrackUsageAccessBannerProps = {
  detector: GoGoTrackDetector;
};

/**
 * Hub-level gate: impossible-to-miss Usage Access CTA until Android permission
 * is granted. Refreshes when the customer returns from system settings.
 */
export function GoGoTrackUsageAccessBanner({
  detector,
}: GoGoTrackUsageAccessBannerProps) {
  const styles = useThemedStyles(createUsageAccessBannerStyles);
  const tc = useCopy();
  const { state, refreshPermission, requestPermission } = useGoGoTrack({
    detector,
    api: permissionsScopeApi,
    // #973 — permission-only surface: it calls refreshPermission /
    // requestPermission and never polls, so it has no legitimate package to
    // upload. An empty allowlist states that, and fails closed if a poll is
    // ever added here.
    merchantPackages: [],
  });

  useEffect(() => {
    void refreshPermission();
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") {
        void refreshPermission({ fromForeground: true });
      }
    });
    return () => subscription.remove();
  }, [refreshPermission]);

  const onGrant = useCallback(() => {
    void haptics.impact();
    void requestPermission();
  }, [requestPermission]);

  if (!state.supported || state.permissionGranted) {
    return null;
  }

  return (
    <View
      accessibilityRole="alert"
      style={styles.banner}
      testID="gototrack-usage-access-banner"
    >
      <Text style={styles.title}>{tc("Usage access required")}</Text>
      <Text style={styles.body}>{tc(usageAccessPrimer.primerBody)}</Text>
      <View style={styles.steps}>
        {usageAccessPrimerSteps.map((step, index) => (
          <View key={step} style={styles.stepRow}>
            <Text style={styles.stepNumber}>{index + 1}.</Text>
            <Text style={styles.stepText}>{tc(step)}</Text>
          </View>
        ))}
      </View>
      <MotionPressable
        accessibilityLabel={tc("Open Usage Access settings")}
        accessibilityRole="button"
        onPress={onGrant}
        pressScale={motion.scale.subtlePress}
        style={styles.button}
        testID="gototrack-usage-access-settings-button"
      >
        <Text numberOfLines={1} style={styles.buttonText}>
          {tc("Open Usage Access settings")}
        </Text>
      </MotionPressable>
    </View>
  );
}

function createUsageAccessBannerStyles(colors: ThemeColors) {
  return StyleSheet.create({
    banner: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.danger,
      borderRadius: radii.lg,
      borderWidth: 2,
      gap: spacing.sm,
      padding: spacing.md,
    },
    title: {
      color: colors.danger,
      fontSize: 17,
      fontWeight: "800",
    },
    body: {
      color: colors.ink,
      fontSize: 15,
      lineHeight: 18,
    },
    steps: {
      gap: spacing.xs,
    },
    stepRow: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: spacing.xs,
    },
    stepNumber: {
      color: colors.ink,
      fontSize: 15,
      fontWeight: "700",
      lineHeight: 20,
      minWidth: 18,
    },
    stepText: {
      color: colors.ink,
      flex: 1,
      fontSize: 15,
      lineHeight: 20,
    },
    button: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 46,
      paddingHorizontal: spacing.md,
    },
    buttonText: {
      color: colors.onPrimary,
      fontSize: 15,
      fontWeight: "700",
    },
  });
}
