import { StyleSheet, View } from "react-native";

import type { IconComponent } from "@mobile/theme/icons";
import {
  AirplaneTilt,
  Fire,
  ShoppingBag,
  SquaresFour,
  Trophy,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { MotionPressable } from "@mobile/components/MotionPressable";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import {
  v2Layout,
  v2Radius,
  v2Spacing,
  v2Typography,
} from "@mobile/v2/foundation/tokens";

export type GoGoV2QuickActionIcon =
  | "shop"
  | "deals"
  | "quests"
  | "travel"
  | "more";

export type GoGoV2QuickAction = {
  readonly id: string;
  readonly label: string;
  readonly icon: GoGoV2QuickActionIcon;
  readonly onPress: () => void;
};

const ICONS: Record<GoGoV2QuickActionIcon, IconComponent> = {
  shop: ShoppingBag,
  deals: Fire,
  quests: Trophy,
  travel: AirplaneTilt,
  more: SquaresFour,
};

export function GoGoV2QuickActions({
  actions,
}: {
  actions: readonly GoGoV2QuickAction[];
}) {
  const styles = useThemedStyles(createStyles);

  return (
    <View style={styles.root}>
      {actions.map((action) => {
        const Icon = ICONS[action.icon];
        return (
          <MotionPressable
            accessibilityLabel={action.label}
            accessibilityRole="button"
            key={action.id}
            onPress={action.onPress}
            style={styles.action}
          >
            <View style={styles.iconWrap}>
              <Icon color={styles.icon.color} size={24} strokeWidth={2} />
            </View>
            <Text numberOfLines={2} style={styles.label}>
              {action.label}
            </Text>
          </MotionPressable>
        );
      })}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: {
      flexDirection: "row",
      gap: v2Spacing.xs,
      justifyContent: "space-between",
    },
    action: {
      alignItems: "center",
      flex: 1,
      gap: v2Spacing.xs,
      minHeight: 78,
      minWidth: 0,
    },
    iconWrap: {
      alignItems: "center",
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: v2Radius.card,
      borderWidth: StyleSheet.hairlineWidth,
      height: v2Layout.quickActionIconSize,
      justifyContent: "center",
      width: v2Layout.quickActionIconSize,
    },
    icon: {
      color: colors.primaryDark,
    },
    label: {
      color: colors.ink,
      fontSize: v2Typography.eyebrow,
      fontWeight: "600",
      lineHeight: 17,
      textAlign: "center",
    },
  });
}
