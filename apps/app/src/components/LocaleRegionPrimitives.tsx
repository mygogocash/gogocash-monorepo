import { StyleSheet } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { getThemeSurfaces, type ThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { typography } from "@mobile/theme/tokens";

function useLocaleRegionOptionStyles() {
  const { colors, resolved } = useTheme();
  const surfaces = getThemeSurfaces(colors, resolved);
  return useThemedStyles((palette) =>
    createLocaleRegionOptionStyles(palette, surfaces),
  );
}

export function LocaleSectionTitle({ children }: { children: string }) {
  const styles = useLocaleRegionOptionStyles();
  return <Text style={styles.sectionTitle}>{children}</Text>;
}

export function LocaleOption({
  flag,
  label,
  onPress,
  selected,
}: {
  flag: string;
  label: string;
  onPress: () => void;
  selected: boolean;
}) {
  const styles = useLocaleRegionOptionStyles();
  return (
    <MotionPressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={() => {
        // Language and region pickers on every surface (mobile sheet, globe
        // popover, Settings) share this row. Only a real change ticks:
        // choosing the one already on changes nothing.
        if (!selected) playHaptic("segmentChange");
        onPress();
      }}
      pressScale={motion.scale.subtlePress}
      style={[styles.option, selected ? styles.optionSelected : null]}
    >
      <Text style={styles.optionFlag}>{flag}</Text>
      <Text
        style={[styles.optionLabel, selected ? styles.optionLabelSelected : null]}
      >
        {label}
      </Text>
    </MotionPressable>
  );
}

function createLocaleRegionOptionStyles(
  colors: ThemeColors,
  _surfaces: ThemeSurfaces,
) {
  return StyleSheet.create({
    sectionTitle: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "700",
      letterSpacing: 0,
      lineHeight: 16,
      textTransform: "uppercase",
    },
    option: {
      alignItems: "center",
      borderRadius: 8,
      flexDirection: "row",
      gap: 10,
      minHeight: 44,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    optionSelected: {
      backgroundColor: pickThemed(colors, "#E8FAF5", colors.primarySoft),
    },
    optionFlag: {
      fontSize: 20,
      lineHeight: 20,
    },
    optionLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      lineHeight: 20,
    },
    optionLabelSelected: {
      color: colors.primary,
    },
  });
}
