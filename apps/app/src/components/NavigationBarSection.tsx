import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { webAccountSettingsPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { useNavDensityPreference } from "@mobile/navigation/NavDensityProvider";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { Text } from "@mobile/theme/AppText";
import {
  DeviceMobile,
  Grid2X2,
  List,
  type IconComponent,
} from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import type { UserMobileNavDensity } from "@gogocash/contracts";

const NAV_DENSITY_OPTION_ICONS: Record<UserMobileNavDensity, IconComponent> = {
  country: DeviceMobile,
  3: List,
  5: Grid2X2,
};

function optionToOverride(
  id: (typeof webAccountSettingsPage.navigation.options)[number]["id"],
): UserMobileNavDensity {
  switch (id) {
    case "3":
      return 3;
    case "5":
      return 5;
    case "country":
      return "country";
  }
}

export function NavigationBarSection() {
  const variant = useCustomerShellVariant();
  const tc = useCopy();
  const { colors } = useTheme();
  const { override, setOverride } = useNavDensityPreference();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const copy = webAccountSettingsPage.navigation;

  if (variant === "v2") return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{tc(copy.title)}</Text>
      <Text style={styles.helper}>{tc("Your navigation is Home, Deals, Activity and Me. Your previous layout preference is saved.")}</Text>
    </View>
  );

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{tc(copy.title)}</Text>
      <Text style={styles.helper}>{tc(copy.helper)}</Text>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={tc(copy.title)}
        style={styles.segmentTrack}
      >
        {copy.options.map((option) => {
          const optionId = optionToOverride(option.id);
          return (
            <NavigationOption
              key={option.id}
              icon={NAV_DENSITY_OPTION_ICONS[optionId]}
              label={tc(option.label)}
              onSelect={() => setOverride(optionId)}
              selected={override === optionId}
              styles={styles}
            />
          );
        })}
      </View>
    </View>
  );
}

function NavigationOption({
  icon: Icon,
  label,
  onSelect,
  selected,
  styles,
}: {
  icon: IconComponent;
  label: string;
  onSelect: () => void;
  selected: boolean;
  styles: ReturnType<typeof createStyles>;
}) {
  const { colors } = useTheme();
  const iconColor = selected ? colors.primaryDark : colors.muted;
  const [hovered, setHovered] = useState(false);

  return (
    <MotionPressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      hoverLift={false}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onPress={onSelect}
      style={[
        styles.segment,
        selected ? styles.segmentSelected : null,
        !selected && hovered ? styles.segmentHovered : null,
      ]}
    >
      <View style={styles.segmentContent}>
        <Icon color={iconColor} size={18} strokeWidth={selected ? 2 : 1.75} />
        <Text
          numberOfLines={2}
          style={[styles.segmentLabel, selected ? styles.segmentLabelSelected : null]}
        >
          {label}
        </Text>
      </View>
    </MotionPressable>
  );
}

function createStyles(colors: ThemeColors) {
  const segmentShadow = pickThemed(
    colors,
    "0 2px 10px rgba(16, 53, 34, 0.1)",
    "0 2px 10px rgba(0, 0, 0, 0.35)",
  );

  return StyleSheet.create({
    section: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 24,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.lg,
    },
    sectionTitle: sectionHeaderStyle(colors),
    helper: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 20,
    },
    segmentTrack: {
      backgroundColor: pickThemed(colors, "#E8EFEB", colors.fieldMuted),
      borderRadius: radii.lg,
      flexDirection: "row",
      gap: 2,
      padding: 3,
      width: "100%",
    },
    segment: {
      alignItems: "center",
      borderColor: "transparent",
      borderRadius: radii.md,
      borderWidth: 1,
      flex: 1,
      flexBasis: 0,
      justifyContent: "center",
      minHeight: 52,
      paddingHorizontal: 4,
      paddingVertical: 8,
    },
    segmentHovered: {
      backgroundColor: pickThemed(colors, "rgba(255, 255, 255, 0.45)", "rgba(255, 255, 255, 0.06)"),
    },
    segmentSelected: {
      backgroundColor: colors.card,
      borderColor: pickThemed(colors, "rgba(0, 204, 153, 0.18)", colors.borderStrong),
      boxShadow: segmentShadow,
    },
    segmentContent: {
      alignItems: "center",
      gap: 4,
      justifyContent: "center",
      maxWidth: "100%",
    },
    segmentLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "500",
      letterSpacing: 0.1,
      lineHeight: 16,
      textAlign: "center",
    },
    segmentLabelSelected: {
      color: colors.primaryDark,
      fontWeight: "600",
    },
  });
}
