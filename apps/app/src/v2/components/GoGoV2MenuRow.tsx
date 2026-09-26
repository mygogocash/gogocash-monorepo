import { StyleSheet, View } from "react-native";

import type { IconComponent } from "@mobile/theme/icons";
import {
  ChevronRight,
  Gift,
  Globe,
  Heart,
  HelpCircle,
  Settings,
  Star,
  UserRound,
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

export type GoGoV2MenuIcon =
  | "profile"
  | "premium"
  | "favorites"
  | "rewards"
  | "support"
  | "language"
  | "settings";

const ICONS: Record<GoGoV2MenuIcon, IconComponent> = {
  profile: UserRound,
  premium: Star,
  favorites: Heart,
  rewards: Gift,
  support: HelpCircle,
  language: Globe,
  settings: Settings,
};

export function GoGoV2MenuRow({
  icon,
  label,
  meta,
  onPress,
}: {
  icon: GoGoV2MenuIcon;
  label: string;
  meta?: string;
  onPress: () => void;
}) {
  const styles = useThemedStyles(createStyles);
  const Icon = ICONS[icon];

  return (
    <MotionPressable
      accessibilityRole="button"
      onPress={onPress}
      style={styles.root}
    >
      <View style={styles.iconWrap}>
        <Icon color={styles.icon.color} size={20} strokeWidth={1.9} />
      </View>
      <Text style={styles.label}>{label}</Text>
      {meta ? <Text numberOfLines={1} style={styles.meta}>{meta}</Text> : null}
      <ChevronRight color={styles.chevron.color} size={18} strokeWidth={1.8} />
    </MotionPressable>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: v2Radius.card,
      borderWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: v2Spacing.sm,
      minHeight: Math.max(v2Layout.touchTarget, 58),
      paddingHorizontal: v2Spacing.sm,
      paddingVertical: v2Spacing.xs,
    },
    iconWrap: {
      alignItems: "center",
      backgroundColor: colors.fieldMuted,
      borderRadius: v2Radius.control,
      height: 36,
      justifyContent: "center",
      width: 36,
    },
    icon: {
      color: colors.primaryDark,
    },
    label: {
      color: colors.ink,
      flex: 1,
      fontSize: v2Typography.body,
      fontWeight: "650",
      lineHeight: 20,
    },
    meta: {
      color: colors.muted,
      flexShrink: 1,
      fontSize: 12,
      lineHeight: 16,
      maxWidth: 110,
    },
    chevron: {
      color: colors.muted,
    },
  });
}
