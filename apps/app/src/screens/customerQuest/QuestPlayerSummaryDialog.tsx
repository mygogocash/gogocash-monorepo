import { Modal, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import type { QuestHistoryPlayerSummary } from "./questScreenModel";
import { createQuestScreenStyles } from "./questScreenStyles";

// Per-player summary dialog (web parity: GogoquestPlayerSummaryDialog) — an RN Modal opened from a
// row's "View" button; shows the player's rank, points, and rewards for the selected period.
export function QuestPlayerSummaryDialog({
  player,
  onClose,
}: {
  player: QuestHistoryPlayerSummary | null;
  onClose: () => void;
}) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();
  if (!player) {
    return null;
  }
  return (
    <Modal animationType="fade" onRequestClose={onClose} transparent visible>
      <MotionPressable
        hoverLift={false}
        onPress={onClose}
        pressScale={1}
        style={styles.dialogOverlay}
      >
        <View onStartShouldSetResponder={() => true} style={styles.dialogCard}>
          <View style={styles.dialogHeader}>
            <Text style={styles.dialogTitle}>{tc("Player quest summary")}</Text>
            <MotionPressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={onClose}
              pressScale={0.97}
            >
              <Text style={styles.dialogClose}>{tc("Close")}</Text>
            </MotionPressable>
          </View>
          {/* name/points arrive already privacy-shortened + formatted from the rendered row, so a
              live row is never re-truncated on top of the mapper's own shortening. */}
          <Text style={styles.dialogPlayerName}>{player.name}</Text>
          <View style={styles.dialogStatsRow}>
            <View style={styles.dialogStat}>
              <Text style={styles.dialogStatLabel}>{tc("Rank")}</Text>
              <Text style={styles.dialogStatValue}>{player.rank}</Text>
            </View>
            <View style={styles.dialogStat}>
              <Text style={styles.dialogStatLabel}>{tc("Points")}</Text>
              <Text style={styles.dialogStatValue}>{player.points}</Text>
            </View>
          </View>
          <Text style={styles.dialogRewardsTitle}>
            {tc("Rewards this period")}
          </Text>
          <Text style={styles.dialogNoRewards}>
            {tc("No rewards recorded for this period.")}
          </Text>
        </View>
      </MotionPressable>
    </Modal>
  );
}
