import { View } from "react-native";

import { BrandLogoTile } from "@mobile/components/BrandLogoTile";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import type {
  QuestTaskResourceStatus,
  QuestTaskRow,
} from "@mobile/quest/questTaskResource";
import { Text } from "@mobile/theme/AppText";
import { pickThemed } from "@mobile/theme/colorPalettes";
import {
  DeviceMobile as DeviceMobileIcon,
  MousePointerClick as MousePointerClickIcon,
  Plane as PlaneIcon,
  Sparkles as SparklesIcon,
  Storefront as StorefrontIcon,
} from "@mobile/theme/icons";
import type { IconComponent } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { createQuestScreenStyles } from "./questScreenStyles";

export function QuestTaskResourceState({
  kind,
  status,
  onRetry,
}: {
  kind: "catalog" | "progress";
  status: QuestTaskResourceStatus;
  onRetry: () => void;
}) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();
  if (status === "loading") {
    return (
      <Text style={styles.taskResourceMessage}>
        {tc(
          kind === "catalog"
            ? "Loading quest tasks…"
            : "Loading quest progress…",
        )}
      </Text>
    );
  }
  if (status === "error") {
    return (
      <View style={styles.taskResourceState}>
        <Text style={styles.taskResourceMessage}>
          {tc(
            kind === "catalog"
              ? "We couldn’t load quest tasks."
              : "We couldn’t load your quest progress.",
          )}
        </Text>
        <MotionPressable
          accessibilityRole="button"
          onPress={onRetry}
          pressScale={0.98}
          style={styles.taskRetryButton}
        >
          <Text style={styles.taskRetryText}>{tc("Try again")}</Text>
        </MotionPressable>
      </View>
    );
  }
  return null;
}

// Web renders every task row with a circular mint bubble (bg #E8FBF5). Map each task's icon
// kind to a clean glyph so the column reads as an intentional, uniform list (the way the web
// merchant logos do) instead of mismatched colored boxes.
const taskGlyphByIcon: Record<string, IconComponent> = {
  watchAds: MousePointerClickIcon,
  orbit: PlaneIcon,
  pixel: DeviceMobileIcon,
  glow: SparklesIcon,
  go: StorefrontIcon,
};

export function TaskLogo({ task }: { task: QuestTaskRow }) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const { colors } = useTheme();
  const Glyph = taskGlyphByIcon[task.icon] ?? StorefrontIcon;
  const fallbackTint = pickThemed(colors, "#E8FBF5", colors.primarySoft);
  if (task.logoUri) {
    return (
      <BrandLogoTile
        brand={task.title}
        containerStyle={styles.taskLogo}
        source={{ uri: task.logoUri }}
        sourceKey={task.logoUri}
        tint={fallbackTint}
      />
    );
  }

  return (
    <View style={[styles.taskLogo, { backgroundColor: fallbackTint }]}>
      <Glyph
        color={colors.primaryDark}
        size={22}
        strokeWidth={typography.iconStrokeWidth}
      />
    </View>
  );
}

export function TaskPointsPill({ points }: { points: string }) {
  const styles = useThemedStyles(createQuestScreenStyles);
  // "+N Points" carries the unit on its own. #1227 — the pill used to trail a
  // CircleDollarSign, which put a `$` mark on a THB product and disagreed with
  // the ฿ QuestCoinIcon on the leaderboard directly beside it.
  const label = points.trim();
  return (
    <View accessibilityLabel={points} style={styles.taskPointsPill}>
      <Text numberOfLines={1} style={styles.taskPointsText}>
        {label}
      </Text>
    </View>
  );
}
