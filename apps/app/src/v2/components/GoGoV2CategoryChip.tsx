import { StyleSheet } from "react-native";

import { Text } from "@mobile/theme/AppText";
import { MotionPressable } from "@mobile/components/MotionPressable";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import {
  v2Layout,
  v2Radius,
  v2Spacing,
} from "@mobile/v2/foundation/tokens";

export function GoGoV2CategoryChip({
  active = false,
  label,
  onPress,
}: {
  active?: boolean;
  label: string;
  onPress: () => void;
}) {
  const styles = useThemedStyles(createStyles);

  return (
    <MotionPressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[styles.root, active ? styles.rootActive : null]}
    >
      <Text style={[styles.label, active ? styles.labelActive : null]}>
        {label}
      </Text>
    </MotionPressable>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: v2Radius.pill,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: v2Layout.touchTarget,
      paddingHorizontal: v2Spacing.md,
    },
    rootActive: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.primaryDark,
    },
    label: {
      color: colors.ink,
      fontSize: 14,
      fontWeight: "600",
    },
    labelActive: {
      color: colors.primaryDark,
      fontWeight: "700",
    },
  });
}
