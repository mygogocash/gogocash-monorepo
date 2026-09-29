import { Image, View } from "react-native";

import profileAvatarImage from "../../../assets/profile-avatar.png";
import questRank1 from "../../../assets/quest-rank/rank1.png";
import questRank2 from "../../../assets/quest-rank/rank2.png";
import questRank3 from "../../../assets/quest-rank/rank3.png";
import questRank4 from "../../../assets/quest-rank/rank4.png";
import questRank5 from "../../../assets/quest-rank/rank5.png";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { QuestCoinIcon } from "@mobile/components/QuestCoinIcon";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { ChevronRight as ChevronRightIcon } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { createQuestScreenStyles } from "./questScreenStyles";

// Web parity: rendered trophy PNGs for places 1–5 only (public/quest/rank{1..5}.png).
// Places 6+ earn no trophy — but they DO get a rank number now (see RankBadge).
const rankTrophyImages = [
  questRank1,
  questRank2,
  questRank3,
  questRank4,
  questRank5,
] as const;
const QUEST_TROPHY_REWARD_TOP_N = rankTrophyImages.length;

/**
 * The member's place, on every row.
 *
 * Founder call 2026-08-14. Trophy art covers places 1-5 and every later place used to
 * render a 44x48 EMPTY SPACER — so a shopper at 6th and one at 10th looked identical, and
 * neither could tell which they were. The badge is unconditional; the trophy is a reward
 * shown NEXT TO it, not a replacement for it.
 */
function RankBadge({ rank }: { rank: number }) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const podium = rank <= QUEST_TROPHY_REWARD_TOP_N;
  return (
    <View style={[styles.rankBadge, podium ? styles.rankBadgePodium : null]}>
      <Text
        style={[
          styles.rankBadgeText,
          podium ? styles.rankBadgeTextPodium : null,
        ]}
      >
        {rank}
      </Text>
    </View>
  );
}

/** Trophy art for the places that earn one. Renders nothing for the rest. */
function RankTrophy({ index, size }: { index: number; size: number }) {
  const source =
    index < QUEST_TROPHY_REWARD_TOP_N ? rankTrophyImages[index] : undefined;
  if (!source) {
    return null;
  }
  return (
    <Image
      alt={`rank ${index + 1} trophy`}
      resizeMode="contain"
      source={source}
      style={{ height: size, width: size }}
    />
  );
}

export type QuestRankDisplayRow = { key: string; name: string; points: string };

/**
 * A leaderboard row, in the two shapes the two pages asked for (founder call 2026-08-14 —
 * the shared 72pt row was "way too big").
 *
 * - "compact" (design C, 52pt) — GoGoQuest. One line. NO chevron: those rows open nothing,
 *   and an arrow pointing at nothing reads as a broken control, not a missing feature.
 * - "stacked" (design D, 64pt) — Quest History. Name on its own line so it takes the full
 *   width and cannot be truncated the way five-across could. Its rows DO open the player
 *   dialog, so the whole row is the control and the separate "View" button is gone.
 *
 * Both carry RankBadge, so a place outside the trophies still shows a number.
 */
export function QuestRankRows({
  rows,
  onView,
  variant,
}: {
  rows: QuestRankDisplayRow[];
  /** Row press. Omitted by GoGoQuest, whose rows are display-only. */
  onView?: (index: number) => void;
  variant: "compact" | "stacked";
}) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const stacked = variant === "stacked";

  return (
    <>
      {rows.map((row, index) => {
        const body = stacked ? (
          <>
            <Image
              alt={`${row.name} ${tc("avatar")}`}
              source={profileAvatarImage}
              style={styles.rankAvatarImage}
            />
            <View style={styles.rankStackedBody}>
              <Text numberOfLines={1} style={styles.rankNameStacked}>
                {row.name}
              </Text>
              <View style={styles.rankStackedMeta}>
                <RankBadge rank={index + 1} />
                <RankTrophy index={index} size={18} />
                <QuestCoinIcon size={14} />
                <Text style={styles.rankPoint}>{row.points}</Text>
              </View>
            </View>
            <ChevronRightIcon
              color={colors.muted}
              size={18}
              strokeWidth={typography.iconStrokeWidth}
            />
          </>
        ) : (
          <>
            <RankBadge rank={index + 1} />
            <Image
              alt={`${row.name} ${tc("avatar")}`}
              source={profileAvatarImage}
              style={styles.rankAvatarImage}
            />
            <Text numberOfLines={1} style={styles.rankName}>
              {row.name}
            </Text>
            <RankTrophy index={index} size={22} />
            <View style={styles.rankPointRow}>
              <QuestCoinIcon size={14} />
              <Text style={styles.rankPoint}>{row.points}</Text>
            </View>
          </>
        );

        // A row that does nothing must not be a button: it would take focus, announce
        // itself as pressable and do nothing when activated.
        return onView ? (
          <MotionPressable
            accessibilityRole="button"
            key={row.key}
            onPress={() => onView(index)}
            pressScale={0.99}
            style={stacked ? styles.rankRowStacked : styles.rankRow}
          >
            {body}
          </MotionPressable>
        ) : (
          <View
            key={row.key}
            style={stacked ? styles.rankRowStacked : styles.rankRow}
          >
            {body}
          </View>
        );
      })}
    </>
  );
}
