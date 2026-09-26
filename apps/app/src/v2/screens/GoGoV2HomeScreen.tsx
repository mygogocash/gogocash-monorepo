import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Bell, Search } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { MotionPressable } from "@mobile/components/MotionPressable";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import {
  GoGoV2CashbackHero,
  type GoGoV2CashbackHeroProps,
} from "@mobile/v2/components/GoGoV2CashbackHero";
import {
  GoGoV2QuickActions,
  type GoGoV2QuickAction,
} from "@mobile/v2/components/GoGoV2QuickActions";
import {
  GoGoV2MerchantCard,
  type GoGoV2MerchantCardProps,
} from "@mobile/v2/components/GoGoV2MerchantCard";
import {
  GoGoV2QuestCard,
  type GoGoV2QuestCardProps,
} from "@mobile/v2/components/GoGoV2QuestCard";
import { GoGoV2SectionHeader } from "@mobile/v2/components/GoGoV2SectionHeader";
import {
  v2Layout,
  v2Radius,
  v2Spacing,
  v2Typography,
} from "@mobile/v2/foundation/tokens";

export type GoGoV2HomeMerchant = Omit<GoGoV2MerchantCardProps, "onPress"> & {
  readonly id: string;
  readonly onPress: () => void;
};

export type GoGoV2HomeScreenProps = {
  readonly greeting: string;
  readonly cashback: GoGoV2CashbackHeroProps;
  readonly quickActions: readonly GoGoV2QuickAction[];
  readonly recommendations: readonly GoGoV2HomeMerchant[];
  readonly quest?: GoGoV2QuestCardProps | null;
  readonly onPressNotifications: () => void;
  readonly onPressSearch: () => void;
  readonly recommendationSubtitle?: string;
};

export function GoGoV2HomeScreen({
  greeting,
  cashback,
  quickActions,
  recommendations,
  quest,
  onPressNotifications,
  onPressSearch,
  recommendationSubtitle = "Higher-value cashback picked for you",
}: GoGoV2HomeScreenProps) {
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
      <View style={styles.header}>
        <View style={styles.headerCopy}>
          <Text style={styles.brand}>GoGoCash</Text>
          <Text numberOfLines={1} style={styles.greeting}>
            {greeting}
          </Text>
        </View>
        <MotionPressable
          accessibilityLabel="Notifications"
          accessibilityRole="button"
          onPress={onPressNotifications}
          style={styles.iconButton}
        >
          <Bell color={styles.headerIcon.color} size={22} strokeWidth={2} />
        </MotionPressable>
      </View>

      <GoGoV2CashbackHero {...cashback} />

      <MotionPressable
        accessibilityLabel="Search stores, products, and cashback"
        accessibilityRole="search"
        onPress={onPressSearch}
        style={styles.search}
      >
        <Search color={styles.searchIcon.color} size={20} strokeWidth={2} />
        <Text style={styles.searchText}>Search stores, products & cashback</Text>
      </MotionPressable>

      <GoGoV2QuickActions actions={quickActions} />

      {recommendations.length > 0 ? (
        <View style={styles.section}>
          <GoGoV2SectionHeader
            subtitle={recommendationSubtitle}
            title="Best cashback for you"
          />
          <ScrollView
            contentContainerStyle={styles.merchantRail}
            horizontal
            showsHorizontalScrollIndicator={false}
          >
            {recommendations.map(({ id, ...merchant }) => (
              <GoGoV2MerchantCard key={id} {...merchant} />
            ))}
          </ScrollView>
        </View>
      ) : null}

      {quest ? (
        <View style={styles.section}>
          <GoGoV2SectionHeader
            subtitle="Keep momentum and unlock your next reward"
            title="Continue your quest"
          />
          <GoGoV2QuestCard {...quest} />
        </View>
      ) : null}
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
    header: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: v2Layout.touchTarget,
    },
    headerCopy: {
      flex: 1,
      minWidth: 0,
    },
    brand: {
      color: colors.primaryDark,
      fontSize: v2Typography.eyebrow,
      fontWeight: "800",
      letterSpacing: 0.2,
      lineHeight: 18,
    },
    greeting: {
      color: colors.ink,
      fontSize: v2Typography.title,
      fontWeight: "700",
      lineHeight: 29,
    },
    iconButton: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: v2Radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      height: v2Layout.touchTarget,
      justifyContent: "center",
      width: v2Layout.touchTarget,
    },
    headerIcon: {
      color: colors.ink,
    },
    search: {
      alignItems: "center",
      backgroundColor: colors.field,
      borderColor: colors.border,
      borderRadius: v2Radius.control,
      borderWidth: 1,
      flexDirection: "row",
      gap: v2Spacing.sm,
      minHeight: 52,
      paddingHorizontal: v2Spacing.md,
    },
    searchIcon: {
      color: colors.muted,
    },
    searchText: {
      color: colors.placeholder,
      flex: 1,
      fontSize: v2Typography.body,
      lineHeight: 20,
    },
    section: {
      gap: v2Layout.sectionHeaderGap,
    },
    merchantRail: {
      gap: v2Layout.cardGap,
      paddingRight: v2Spacing.md,
    },
  });
}
