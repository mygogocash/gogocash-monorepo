import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Search } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { MotionPressable } from "@mobile/components/MotionPressable";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import {
  GoGoV2CategoryChip,
} from "@mobile/v2/components/GoGoV2CategoryChip";
import {
  GoGoV2MerchantCard,
  type GoGoV2MerchantCardProps,
} from "@mobile/v2/components/GoGoV2MerchantCard";
import { GoGoV2SectionHeader } from "@mobile/v2/components/GoGoV2SectionHeader";
import {
  v2Layout,
  v2Radius,
  v2Spacing,
  v2Typography,
} from "@mobile/v2/foundation/tokens";

export type GoGoV2ShopCategory = {
  readonly id: string;
  readonly label: string;
};

export type GoGoV2ShopMerchant = Omit<GoGoV2MerchantCardProps, "onPress"> & {
  readonly id: string;
  readonly onPress: () => void;
};

export function GoGoV2ShopScreen({
  activeCategoryId,
  categories,
  merchants,
  onPressCategory,
  onPressSearch,
}: {
  activeCategoryId?: string;
  categories: readonly GoGoV2ShopCategory[];
  merchants: readonly GoGoV2ShopMerchant[];
  onPressCategory: (id: string) => void;
  onPressSearch: () => void;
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
        <Text style={styles.eyebrow}>GoGoCash</Text>
        <Text style={styles.title}>Shop</Text>
        <Text style={styles.subtitle}>
          Find the best cashback before you buy.
        </Text>
      </View>

      <MotionPressable
        accessibilityLabel="Search merchants and products"
        accessibilityRole="search"
        onPress={onPressSearch}
        style={styles.search}
      >
        <Search color={styles.searchIcon.color} size={20} strokeWidth={2} />
        <Text style={styles.searchText}>Search merchants, products & travel</Text>
      </MotionPressable>

      <ScrollView
        contentContainerStyle={styles.categories}
        horizontal
        showsHorizontalScrollIndicator={false}
      >
        {categories.map((category) => (
          <GoGoV2CategoryChip
            active={category.id === activeCategoryId}
            key={category.id}
            label={category.label}
            onPress={() => onPressCategory(category.id)}
          />
        ))}
      </ScrollView>

      <View style={styles.section}>
        <GoGoV2SectionHeader
          subtitle="High-value offers across your favorite stores"
          title="Best cashback"
        />
        <View style={styles.merchantGrid}>
          {merchants.map(({ id, ...merchant }) => (
            <GoGoV2MerchantCard key={id} {...merchant} />
          ))}
        </View>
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
    subtitle: {
      color: colors.muted,
      fontSize: v2Typography.body,
      lineHeight: 21,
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
    },
    categories: {
      gap: v2Spacing.xs,
      paddingRight: v2Spacing.md,
    },
    section: {
      gap: v2Layout.sectionHeaderGap,
    },
    merchantGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: v2Layout.cardGap,
    },
  });
}
