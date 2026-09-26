import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Star, Trophy } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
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

export type GoGoV2EarnQuest = GoGoV2QuestCardProps & {
  readonly id: string;
};

export function GoGoV2EarnScreen({
  levelLabel,
  levelProgress,
  levelProgressLabel,
  quests,
}: {
  levelLabel: string;
  levelProgress: number;
  levelProgressLabel: string;
  quests: readonly GoGoV2EarnQuest[];
}) {
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  const normalizedProgress = Math.min(1, Math.max(0, levelProgress));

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
        <Text style={styles.eyebrow}>Rewards</Text>
        <Text style={styles.title}>Earn</Text>
        <Text style={styles.subtitle}>
          Build streaks, finish quests, and unlock more value.
        </Text>
      </View>

      <View style={styles.levelCard}>
        <View style={styles.levelHeader}>
          <View style={styles.levelIcon}>
            <Star color={styles.icon.color} size={22} strokeWidth={2} />
          </View>
          <View style={styles.levelCopy}>
            <Text style={styles.levelLabel}>{levelLabel}</Text>
            <Text style={styles.levelMeta}>{levelProgressLabel}</Text>
          </View>
          <Trophy color={styles.icon.color} size={22} strokeWidth={2} />
        </View>
        <View style={styles.track}>
          <View
            style={[
              styles.progress,
              { width: `${Math.round(normalizedProgress * 100)}%` },
            ]}
          />
        </View>
      </View>

      <View style={styles.section}>
        <GoGoV2SectionHeader
          subtitle="Your most relevant earning opportunities"
          title="Active quests"
        />
        <View style={styles.questList}>
          {quests.map(({ id, ...quest }) => (
            <GoGoV2QuestCard key={id} {...quest} />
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
    levelCard: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.border,
      borderRadius: v2Radius.hero,
      borderWidth: StyleSheet.hairlineWidth,
      gap: v2Spacing.md,
      padding: v2Spacing.md,
    },
    levelHeader: {
      alignItems: "center",
      flexDirection: "row",
      gap: v2Spacing.sm,
    },
    levelIcon: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderRadius: v2Radius.control,
      height: 40,
      justifyContent: "center",
      width: 40,
    },
    icon: {
      color: colors.primaryDark,
    },
    levelCopy: {
      flex: 1,
      minWidth: 0,
    },
    levelLabel: {
      color: colors.ink,
      fontSize: v2Typography.bodyEmphasis,
      fontWeight: "700",
      lineHeight: 22,
    },
    levelMeta: {
      color: colors.muted,
      fontSize: v2Typography.eyebrow,
      lineHeight: 18,
    },
    track: {
      backgroundColor: colors.card,
      borderRadius: v2Radius.pill,
      height: 10,
      overflow: "hidden",
    },
    progress: {
      backgroundColor: colors.primaryDark,
      borderRadius: v2Radius.pill,
      height: "100%",
    },
    section: {
      gap: v2Layout.sectionHeaderGap,
    },
    questList: {
      gap: v2Layout.cardGap,
    },
  });
}
