import { View } from "react-native";

import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { Skeleton } from "@mobile/components/Skeleton";
import { useCopy } from "@mobile/i18n/useCopy";
import type {
  QuestResourceStatus,
  QuestScoring,
} from "@mobile/quest/questRankResource";
import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { createQuestScreenStyles } from "./questScreenStyles";

export function QuestScoringNotice({
  scoring,
}: {
  scoring: QuestScoring | null | undefined;
}) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();
  if (scoring?.policy !== "tracked_pending_v1") return null;
  if (scoring.state !== "live" && scoring.state !== "frozen") return null;

  const live = scoring.state === "live";
  return (
    <View style={styles.questScoringNotice}>
      <Text style={styles.questScoringTitle}>
        {tc(live ? "Provisional Quest points" : "Recorded Quest points")}
      </Text>
      <Text style={styles.questScoringBody}>
        {tc(
          live
            ? "Includes tracked purchases while pending. Rejected, reversed, or corrected purchases may change your points. Withdrawable cashback still requires approval."
            : "This Quest score is frozen and no longer changes.",
        )}
      </Text>
    </View>
  );
}

function QuestLeaderboardLoading() {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();
  return (
    <View
      accessibilityLabel={tc("Loading live Quest ranking")}
      accessibilityRole="progressbar"
      style={styles.questLeaderboardLoading}
    >
      {Array.from({ length: 3 }, (_, index) => (
        <View key={index} style={styles.questLeaderboardLoadingRow}>
          <Skeleton height={46} radius={23} width={46} />
          <Skeleton height={18} width="45%" />
          <Skeleton height={18} width={72} />
        </View>
      ))}
    </View>
  );
}

export function QuestLeaderboardFeedback({
  emptyMessage = "No points recorded in this Quest yet.",
  hasRows,
  onRetry,
  refreshing,
  status,
  updateDelayed,
}: {
  emptyMessage?: string;
  hasRows: boolean;
  onRetry: () => void;
  refreshing: boolean;
  status: QuestResourceStatus;
  updateDelayed: boolean;
}) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();

  if (status === "loading" && !hasRows) {
    return <QuestLeaderboardLoading />;
  }

  // #1864 — the fatal-error and settled-empty answers are the shared route
  // state now. The two transient notices below stay as the light inline text:
  // both render OVER cached rows that are still correct, and a full state card
  // on top of visible data would read as an outage that is not happening.
  if (status === "error") {
    return (
      <CustomerRouteState
        action={{ label: tc("Try again"), onPress: onRetry }}
        body={tc("We couldn’t load the live Quest ranking.")}
        embedded
        testID="quest-leaderboard-error"
        variant="error"
      />
    );
  }

  const notice = updateDelayed
    ? "Live score update is delayed. Your last confirmed view is still shown."
    : refreshing
      ? "Updating live Quest points…"
      : null;

  if (notice) {
    return (
      <View style={styles.questResourceState}>
        <Text
          accessibilityLiveRegion="polite"
          style={styles.questResourceMessage}
        >
          {tc(notice)}
        </Text>
        {updateDelayed ? (
          <MotionPressable
            accessibilityLabel={tc("Try again")}
            accessibilityRole="button"
            onPress={onRetry}
            pressScale={0.98}
            style={styles.questRetryButton}
          >
            <Text style={styles.questRetryText}>{tc("Try again")}</Text>
          </MotionPressable>
        ) : null}
      </View>
    );
  }

  if (status === "ready" && !hasRows) {
    return (
      <CustomerRouteState
        body={tc(emptyMessage)}
        embedded
        reason="zero"
        testID="quest-leaderboard-empty"
        variant="empty"
      />
    );
  }

  return null;
}
