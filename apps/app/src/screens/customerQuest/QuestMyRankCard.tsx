import { StyleSheet, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { QuestCoinIcon } from "@mobile/components/QuestCoinIcon";
import { Skeleton } from "@mobile/components/Skeleton";
import { webQuestMyRank } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import type { QuestResourceStatus } from "@mobile/quest/questRankResource";
import {
  resolveQuestRankProgress,
  type QuestLeaderboardRow,
} from "@mobile/quest/questRankMapper";
import { Text } from "@mobile/theme/AppText";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { radii } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { fillTemplate } from "./questScreenModel";
import { createQuestScreenStyles } from "./questScreenStyles";

type QuestMyRankData = {
  rankLabel: string;
  rankValue: string;
  pointsLabel: string;
  pointsValue: string;
  viewPointsLabel: string;
  spendingLabel: string;
  spendingValue: string;
  specialTasksLabel: string;
  specialTasksValue: string;
  /**
   * Numeric placement + total, present only on LIVE data — the web-parity fixture is
   * display strings alone. Optional rather than defaulted, so a fixtures build shows no
   * target line instead of one computed from numbers it does not have.
   */
  rank?: number;
  points?: number;
};

/**
 * Gradient ids are module constants because react-native-svg resolves `url(#id)` against a
 * document-wide table: two cards mounting the same literal would collide, and the second
 * would silently paint with the first one's stops.
 */
/**
 * The target sentence, as ONE translatable phrase.
 *
 * `{gap}` is the points still needed and `{rank}` the ordinal being chased. Kept whole so a
 * translator controls the word order — the wallet's page summary carries the same note for
 * the same reason.
 */
const QUEST_RANK_TARGET_TEMPLATE = "{gap} points to reach {rank}";
const QUEST_RANK_LEADING_TEMPLATE = "You are in the lead";

const QUEST_RANK_BAR_GRADIENT_ID = "questRankBarGradient";
const QUEST_RANK_CARD_GRADIENT_ID = "questRankCardGradient";

/** Bar height, shared by the svg and the layout so they cannot drift apart. */
const QUEST_RANK_BAR_HEIGHT = 10;

/**
 * "My Rank" — position first, with a target (founder call 2026-08-14, direction 1 + B).
 *
 * It was two numbers of equal weight plus a "View Points" tap hiding a two-number sum, so
 * nothing led the eye and nothing said how the member was doing. Now the placement leads,
 * the points sit beside it, and a gradient bar shows the distance to the place above.
 *
 * The gap is only ever drawn when it can be PROVEN — see `resolveQuestRankProgress`. It is
 * a claim about someone else's score, so an unfetched or short leaderboard renders no bar
 * and no sentence rather than an estimate.
 *
 * The breakdown stopped hiding behind a tap: it is a dot legend on the card, which also
 * retires the "245 + 0" formula that read as arithmetic rather than a summary.
 */
export function QuestMyRankCard({
  data = webQuestMyRank,
  leaderboard = [],
  status = "fixtures",
}: {
  data?: QuestMyRankData;
  /**
   * The rows behind this card. Optional so a caller without them still renders a valid
   * card — just without the target line.
   */
  leaderboard?: readonly QuestLeaderboardRow[];
  status?: QuestResourceStatus;
}) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const waitingForRank = status === "loading" || status === "error";
  const signedOut = status === "signed-out";

  const progress =
    waitingForRank || signedOut
      ? null
      : resolveQuestRankProgress(
          typeof data.rank === "number" && typeof data.points === "number"
            ? { rank: data.rank, points: data.points }
            : null,
          leaderboard,
        );

  return (
    <View style={styles.myRankCard}>
      {/* Painted behind the content: RN has no CSS gradient, and an absolutely-positioned
          Svg is how every other gradient in this app is drawn. */}
      <Svg height="100%" style={StyleSheet.absoluteFill} width="100%">
        <Defs>
          <LinearGradient
            id={QUEST_RANK_CARD_GRADIENT_ID}
            x1="0"
            x2="0"
            y1="0"
            y2="1"
          >
            <Stop
              offset="0"
              stopColor={pickThemed(colors, "#E4FBF4", colors.primarySoft)}
            />
            <Stop
              offset="1"
              stopColor={pickThemed(colors, "#FFFFFF", colors.card)}
            />
          </LinearGradient>
        </Defs>
        <Rect
          fill={`url(#${QUEST_RANK_CARD_GRADIENT_ID})`}
          height="100%"
          rx={radii.xl}
          width="100%"
        />
      </Svg>

      <View style={styles.myRankBody}>
        <View style={styles.myRankTopRow}>
          {/*
           * #1868 — while `waitingForRank`, this block is a loading window and
           * has to say so. The announcement sits on the WRAPPER because
           * Skeleton.tsx hides its placeholders from assistive tech on purpose
           * (Skeleton.tsx:20-21,:31-41); same shape as
           * CustomerRouteState.tsx:169-178. The role is conditional so a
           * settled rank is a value, not a permanent progress bar.
           *
           * The label is composed from the card's OWN heading rather than a new
           * "Loading your rank" string: both halves already resolve to Thai, so
           * this needs no catalog key, and a rename of the heading carries the
           * announcement with it instead of leaving the two to drift.
           */}
          <View
            accessibilityLabel={
              waitingForRank
                ? `${tc("Loading…")} ${tc(data.rankLabel)}`
                : undefined
            }
            accessibilityLiveRegion={waitingForRank ? "polite" : undefined}
            accessibilityRole={waitingForRank ? "progressbar" : undefined}
            style={styles.myRankHeadlineBlock}
          >
            <Text numberOfLines={1} style={styles.myRankLabel}>
              {tc(data.rankLabel)}
            </Text>
            {waitingForRank ? (
              <Skeleton height={44} testID="quest-my-rank-loading" width={96} />
            ) : (
              <Text
                accessibilityLiveRegion="polite"
                style={styles.myRankHeadline}
              >
                {signedOut ? "—" : data.rankValue}
              </Text>
            )}
          </View>
          {/* Labelled separately from the rank block above. The two settle on
              the same flag, but they are two different facts, so a reader who
              lands on either one should hear which value is still pending
              rather than a second unqualified "loading". */}
          <View
            accessibilityLabel={
              waitingForRank
                ? `${tc("Loading…")} ${tc(data.pointsLabel)}`
                : undefined
            }
            accessibilityLiveRegion={waitingForRank ? "polite" : undefined}
            accessibilityRole={waitingForRank ? "progressbar" : undefined}
            style={styles.myRankPointsBlock}
          >
            {waitingForRank ? (
              <Skeleton
                height={26}
                testID="quest-my-points-loading"
                width={80}
              />
            ) : (
              <View style={styles.myRankPointsRow}>
                <QuestCoinIcon size={18} />
                <Text
                  accessibilityLiveRegion="polite"
                  style={styles.myRankPointsValue}
                >
                  {signedOut ? "—" : data.pointsValue}
                </Text>
              </View>
            )}
            <Text numberOfLines={1} style={styles.myRankLabel}>
              {tc(data.pointsLabel)}
            </Text>
          </View>
        </View>

        {/* No provable gap -> no bar and no sentence. */}
        {progress ? (
          <>
            <Svg height={QUEST_RANK_BAR_HEIGHT} width="100%">
              <Defs>
                <LinearGradient
                  id={QUEST_RANK_BAR_GRADIENT_ID}
                  x1="0"
                  x2="1"
                  y1="0"
                  y2="0"
                >
                  <Stop
                    offset="0"
                    stopColor={pickThemed(colors, "#7BE3C0", colors.accent)}
                  />
                  <Stop offset="1" stopColor={colors.primary} />
                </LinearGradient>
              </Defs>
              <Rect
                fill={pickThemed(colors, "#DCF3EC", colors.fieldMuted)}
                height={QUEST_RANK_BAR_HEIGHT}
                rx={QUEST_RANK_BAR_HEIGHT / 2}
                width="100%"
              />
              <Rect
                fill={`url(#${QUEST_RANK_BAR_GRADIENT_ID})`}
                height={QUEST_RANK_BAR_HEIGHT}
                rx={QUEST_RANK_BAR_HEIGHT / 2}
                // Percentage width keeps it fluid: no onLayout, so it cannot paint at the
                // wrong length for a frame before measuring settles.
                width={`${Math.min(100, Math.max(0, (progress.kind === "chasing" ? progress.progress : 1) * 100))}%`}
              />
            </Svg>
            {/* ONE template, not concatenated fragments: Thai does not order "N points to
                reach 5th" the way English does, and translating "to reach" on its own
                gives a translator no way to fix that. Same rule as the wallet's page
                summary.

                It also costs the bold-on-the-number the preview showed — emphasising a
                fragment means knowing where that fragment lands in every language, which
                a template deliberately does not promise. */}
            <Text style={styles.myRankTargetText}>
              {progress.kind === "leading"
                ? tc(QUEST_RANK_LEADING_TEMPLATE)
                : fillTemplate(tc(QUEST_RANK_TARGET_TEMPLATE), {
                    gap: String(progress.gap),
                    rank: progress.nextRankLabel,
                  })}
            </Text>
          </>
        ) : null}

        {signedOut ? (
          <Text style={styles.questResourceMessage}>
            {tc("Sign in to see your Quest points and rank.")}
          </Text>
        ) : null}

        <View style={styles.myRankDivider} />
        <View style={styles.myRankLegendRow}>
          <View style={styles.myRankLegend}>
            <View
              style={[styles.myRankLegendDot, styles.myRankLegendDotSpending]}
            />
            <Text numberOfLines={1} style={styles.myRankLegendText}>
              {`${tc(data.spendingLabel)} ${signedOut ? "—" : data.spendingValue}`}
            </Text>
          </View>
          <View style={styles.myRankLegend}>
            <View
              style={[styles.myRankLegendDot, styles.myRankLegendDotTasks]}
            />
            <Text numberOfLines={1} style={styles.myRankLegendText}>
              {`${tc(data.specialTasksLabel)} ${signedOut ? "—" : data.specialTasksValue}`}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
