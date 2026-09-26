import { StyleSheet, View } from "react-native";

import { Trophy } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { MotionPressable } from "@mobile/components/MotionPressable";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import {
  v2Radius,
  v2Spacing,
  v2Typography,
} from "@mobile/v2/foundation/tokens";

export type GoGoV2QuestCardProps = {
  readonly title: string;
  readonly description: string;
  readonly rewardLabel: string;
  readonly progress: number;
  readonly progressLabel: string;
  readonly onPress: () => void;
};

function clampProgress(progress: number): number {
  if (!Number.isFinite(progress)) {
    return 0;
  }
  return Math.min(1, Math.max(0, progress));
}

export function GoGoV2QuestCard({
  title,
  description,
  rewardLabel,
  progress,
  progressLabel,
  onPress,
}: GoGoV2QuestCardProps) {
  const styles = useThemedStyles(createStyles);
  const normalizedProgress = clampProgress(progress);

  return (
    <MotionPressable
      accessibilityLabel={`${title}. ${progressLabel}. Reward ${rewardLabel}`}
      accessibilityRole="button"
      onPress={onPress}
      style={styles.root}
    >
      <View style={styles.header}>
        <View style={styles.iconWrap}>
          <Trophy color={styles.icon.color} size={22} strokeWidth={2} />
        </View>
        <View style={styles.titleWrap}>
          <Text numberOfLines={1} style={styles.title}>
            {title}
          </Text>
          <Text numberOfLines={2} style={styles.description}>
            {description}
          </Text>
        </View>
        <Text style={styles.reward}>{rewardLabel}</Text>
      </View>

      <View
        accessibilityLabel={progressLabel}
        accessibilityRole="progressbar"
        accessibilityValue={{
          max: 100,
          min: 0,
          now: Math.round(normalizedProgress * 100),
        }}
        style={styles.track}
      >
        <View
          style={[
            styles.progress,
            { width: `${Math.round(normalizedProgress * 100)}%` },
          ]}
        />
      </View>

      <Text style={styles.progressLabel}>{progressLabel}</Text>
    </MotionPressable>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: v2Radius.card,
      borderWidth: StyleSheet.hairlineWidth,
      gap: v2Spacing.sm,
      padding: v2Spacing.md,
    },
    header: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: v2Spacing.sm,
    },
    iconWrap: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: v2Radius.control,
      height: 40,
      justifyContent: "center",
      width: 40,
    },
    icon: {
      color: colors.primaryDark,
    },
    titleWrap: {
      flex: 1,
      gap: 2,
      minWidth: 0,
    },
    title: {
      color: colors.ink,
      fontSize: v2Typography.bodyEmphasis,
      fontWeight: "700",
      lineHeight: 22,
    },
    description: {
      color: colors.muted,
      fontSize: v2Typography.eyebrow,
      lineHeight: 18,
    },
    reward: {
      color: colors.primaryDark,
      fontSize: 14,
      fontWeight: "800",
      lineHeight: 20,
    },
    track: {
      backgroundColor: colors.fieldMuted,
      borderRadius: v2Radius.pill,
      height: 8,
      overflow: "hidden",
    },
    progress: {
      backgroundColor: colors.primaryDark,
      borderRadius: v2Radius.pill,
      height: "100%",
    },
    progressLabel: {
      color: colors.muted,
      fontSize: v2Typography.eyebrow,
      fontWeight: "600",
      lineHeight: 18,
    },
  });
}
