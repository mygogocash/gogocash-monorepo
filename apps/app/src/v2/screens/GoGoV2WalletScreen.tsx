import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import {
  GoGoV2CashbackHero,
  type GoGoV2CashbackHeroProps,
} from "@mobile/v2/components/GoGoV2CashbackHero";
import {
  GoGoV2TransactionRow,
  type GoGoV2TransactionRowProps,
} from "@mobile/v2/components/GoGoV2TransactionRow";
import { GoGoV2SectionHeader } from "@mobile/v2/components/GoGoV2SectionHeader";
import {
  v2Layout,
  v2Spacing,
  v2Typography,
} from "@mobile/v2/foundation/tokens";

export type GoGoV2WalletTransaction = GoGoV2TransactionRowProps & {
  readonly id: string;
};

export function GoGoV2WalletScreen({
  cashback,
  transactions,
}: {
  cashback: GoGoV2CashbackHeroProps;
  transactions: readonly GoGoV2WalletTransaction[];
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
        <Text style={styles.eyebrow}>Your rewards</Text>
        <Text style={styles.title}>Wallet</Text>
        <Text style={styles.subtitle}>
          See what is available, what is pending, and where it came from.
        </Text>
      </View>

      <GoGoV2CashbackHero {...cashback} />

      <View style={styles.section}>
        <GoGoV2SectionHeader
          subtitle="Cashback, bonuses, and withdrawals"
          title="Recent activity"
        />
        <View style={styles.transactions}>
          {transactions.map(({ id, ...transaction }) => (
            <GoGoV2TransactionRow key={id} {...transaction} />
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
    section: {
      gap: v2Layout.sectionHeaderGap,
    },
    transactions: {
      gap: v2Layout.cardGap,
    },
  });
}
