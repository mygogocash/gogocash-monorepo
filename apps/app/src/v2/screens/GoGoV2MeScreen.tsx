import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import {
  GoGoV2MenuRow,
  type GoGoV2MenuIcon,
} from "@mobile/v2/components/GoGoV2MenuRow";
import {
  v2Layout,
  v2Radius,
  v2Spacing,
  v2Typography,
} from "@mobile/v2/foundation/tokens";

export type GoGoV2MeMenuItem = {
  readonly id: string;
  readonly icon: GoGoV2MenuIcon;
  readonly label: string;
  readonly meta?: string;
  readonly onPress: () => void;
};

export function GoGoV2MeScreen({
  initials,
  name,
  tierLabel,
  menuItems,
}: {
  initials: string;
  name: string;
  tierLabel: string;
  menuItems: readonly GoGoV2MeMenuItem[];
}) {
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();

  return (
    <ScrollView
      contentContainerStyle={[
        styles.content,
        {
          paddingTop: Math.max(insets.top, v2Spacing.md),
          paddingBottom: Math.max(insets.bottom, v2Spacing.lg) + v2Spacing.xl,
        },
      ]}
      showsVerticalScrollIndicator={false}
      style={styles.root}
    >
      <View style={styles.heading}>
        <Text style={styles.eyebrow}>Account</Text>
        <Text style={styles.title}>Me</Text>
      </View>

      <View style={styles.profileCard}>
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>{initials}</Text>
        </View>
        <View style={styles.profileCopy}>
          <Text numberOfLines={1} style={styles.name}>{name}</Text>
          <Text numberOfLines={1} style={styles.tier}>{tierLabel}</Text>
        </View>
      </View>

      <View style={styles.menu}>
        {menuItems.map((item) => (
          <GoGoV2MenuRow
            icon={item.icon}
            key={item.id}
            label={item.label}
            meta={item.meta}
            onPress={item.onPress}
          />
        ))}
      </View>
    </ScrollView>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: {
      backgroundColor: colors.background,
      flex: 1,
    },
    content: {
      alignSelf: "center",
      gap: v2Layout.sectionGap,
      maxWidth: 560,
      paddingHorizontal: v2Layout.screenPadding,
      width: "100%",
    },
    heading: {
      gap: 2,
    },
    eyebrow: {
      color: colors.primaryDark,
      fontSize: v2Typography.eyebrow,
      fontWeight: "800",
      lineHeight: 18,
    },
    title: {
      color: colors.ink,
      fontSize: 30,
      fontWeight: "700",
      lineHeight: 36,
    },
    profileCard: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderColor: colors.border,
      borderRadius: v2Radius.hero,
      borderWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: v2Spacing.md,
      padding: v2Spacing.md,
    },
    avatar: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderRadius: v2Radius.pill,
      height: 56,
      justifyContent: "center",
      width: 56,
    },
    avatarText: {
      color: colors.primaryDark,
      fontSize: 19,
      fontWeight: "800",
    },
    profileCopy: {
      flex: 1,
      minWidth: 0,
    },
    name: {
      color: colors.ink,
      fontSize: 20,
      fontWeight: "700",
      lineHeight: 26,
    },
    tier: {
      color: colors.muted,
      fontSize: v2Typography.body,
      lineHeight: 21,
    },
    menu: {
      gap: v2Spacing.xs,
    },
  });
}
