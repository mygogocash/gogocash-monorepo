import { View, StyleSheet } from "react-native";

import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { v2Spacing, v2Typography } from "@mobile/v2/foundation/tokens";

export function GoGoV2SectionHeader({
  title,
  subtitle,
}: {
  title: string;
  subtitle?: string;
}) {
  const styles = useThemedStyles(createStyles);

  return (
    <View style={styles.root}>
      <Text style={styles.title}>{title}</Text>
      {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: {
      gap: v2Spacing.xxs,
      minWidth: 0,
    },
    title: {
      color: colors.ink,
      fontSize: v2Typography.sectionTitle,
      fontWeight: "700",
      lineHeight: 26,
    },
    subtitle: {
      color: colors.muted,
      fontSize: v2Typography.body,
      lineHeight: 20,
    },
  });
}
