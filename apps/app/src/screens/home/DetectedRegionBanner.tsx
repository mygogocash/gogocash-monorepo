import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { X as CloseIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useRegion } from "@mobile/i18n/LocaleProvider";
import { sessionMembershipMarket } from "@mobile/i18n/regionCatalogFilter";
import { resolveRegionPickerOption } from "@mobile/i18n/regionPickerOptions";
import { useRegionPickerOptions } from "@mobile/i18n/useRegionPickerOptions";
import {
  readRegionBannerDismissed,
  writeRegionBannerDismissed,
} from "@mobile/i18n/regionStorage";
import { useCopy } from "@mobile/i18n/useCopy";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/**
 * One-time confirm strip for the DETECTED (never user-confirmed) region:
 * "Showing deals for Malaysia 🇲🇾 — Change". Renders only while
 * `regionSource === "detected"` and never after a dismiss (persisted).
 * An explicit region pick flips the source to "user", retiring it forever.
 */
export function DetectedRegionBanner({
  onChangePress,
  surface = "brand",
}: {
  onChangePress: () => void;
  surface?: "brand" | "neutral";
}) {
  const styles = useThemedStyles(createDetectedRegionBannerStyles);
  const tc = useCopy();
  const { region, regionSource } = useRegion();
  const { options: regionOptions } = useRegionPickerOptions();
  const membershipMarket = sessionMembershipMarket(useMobileSessionSnapshot());
  // null = dismissal state still loading — render nothing rather than flashing.
  const [dismissed, setDismissed] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    void readRegionBannerDismissed().then((value) => {
      if (active) {
        setDismissed(value);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  if (
    membershipMarket ||
    regionSource !== "detected" ||
    dismissed !== false
  ) {
    return null;
  }

  const option = resolveRegionPickerOption(regionOptions, region);
  const label = option ? `${tc(option.label)} ${option.flag}` : region;

  return (
    <View style={[styles.bannerRow, surface === "neutral" ? styles.neutralRow : null]}>
      <Text numberOfLines={1} style={[styles.bannerText, surface === "neutral" ? styles.neutralText : null]}>
        {`${tc("Showing deals for")} ${label}`}
      </Text>
      <MotionPressable
        accessibilityRole="button"
        onPress={onChangePress}
        pressScale={motion.scale.subtlePress}
        style={styles.bannerChangeButton}
      >
        <Text style={[styles.bannerChangeText, surface === "neutral" ? styles.neutralText : null]}>{tc("Change")}</Text>
      </MotionPressable>
      <Pressable
        accessibilityLabel={tc("Dismiss region notice")}
        accessibilityRole="button"
        onPress={() => {
          setDismissed(true);
          void writeRegionBannerDismissed();
        }}
        style={styles.bannerDismissButton}
      >
        <CloseIcon color={(surface === "neutral" ? styles.neutralText.color : styles.bannerText.color) as string} size={14} strokeWidth={2} />
      </Pressable>
    </View>
  );
}

function createDetectedRegionBannerStyles(colors: ThemeColors) {
  // The banner sits on the always-green header gradient (theme-independent
  // surface), so its ink is constant white like the sibling header copy
  // (mobileTabletHeaderSubcopy) — theme-aware dark ink was unreadable there.
  return StyleSheet.create({
    neutralRow: { backgroundColor: colors.fieldMuted, marginTop: 0 },
    neutralText: { color: colors.ink },
    bannerRow: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, "rgba(255, 255, 255, 0.16)", "rgba(255, 255, 255, 0.12)"),
      borderRadius: radii.md,
      flexDirection: "row",
      gap: spacing.sm,
      marginTop: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
    },
    bannerText: {
      color: "rgba(255, 255, 255, 0.88)",
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      minWidth: 0,
    },
    bannerChangeButton: {
      paddingVertical: 4,
    },
    bannerChangeText: {
      color: "#FFFFFF",
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    bannerDismissButton: {
      alignItems: "center",
      height: 24,
      justifyContent: "center",
      width: 24,
    },
  });
}
