import { useRouter } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { markOnboardingSeen } from "@mobile/onboarding/onboardingSeen";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/**
 * Slice-1 placeholder for the first-launch onboarding route. It exists so the
 * gate has a real destination with a way back to Home, and so the route,
 * flag and seen-flag plumbing can ship and be verified before the three-card
 * experience (slice 2) replaces this body. Reached only when the `onboarding-v1`
 * UI flag is "on" for a device that has not seen it.
 */
export default function OnboardingRoute() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const tc = useCopy();

  async function finish(): Promise<void> {
    // Awaited so the device flag is written before Home remounts and re-reads
    // it. markOnboardingSeen never rejects and latches "seen" in memory first,
    // so an unwritable store cannot bounce the member back into the intro.
    await markOnboardingSeen();
    router.replace("/" as never);
  }

  return (
    <View
      style={[
        styles.screen,
        {
          backgroundColor: colors.background,
          paddingBottom: insets.bottom + spacing.lg,
          paddingTop: insets.top + spacing.xl,
        },
      ]}
      testID="onboarding-placeholder"
    >
      <Text style={[styles.title, { color: colors.ink }]}>
        {tc("Welcome to GoGoCash")}
      </Text>
      <MotionPressable
        accessibilityLabel={tc("Let's go")}
        accessibilityRole="button"
        onPress={() => void finish()}
        pressScale={motion.scale.press}
        style={[styles.cta, { backgroundColor: colors.primary }]}
        testID="onboarding-finish"
      >
        <Text style={[styles.ctaLabel, { color: colors.onPrimary }]}>
          {tc("Let's go")}
        </Text>
      </MotionPressable>
    </View>
  );
}

/** 44pt minimum control, fully rounded — the locked mobile control rules. */
const CTA_HEIGHT = 44;

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
  },
  title: {
    fontFamily: typography.family,
    fontSize: 28,
    fontWeight: "700",
  },
  cta: {
    alignItems: "center",
    borderRadius: radii.chip,
    height: CTA_HEIGHT,
    justifyContent: "center",
  },
  ctaLabel: {
    fontFamily: typography.family,
    fontSize: 16,
    fontWeight: "600",
  },
});
