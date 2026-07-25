import { Link } from "expo-router";
import {
  ChevronUp as ChevronUpIcon,
  CircleDollarSign as CoinIcon,
  DeviceMobile as DeviceMobileIcon,
  MousePointerClick as MousePointerClickIcon,
  Plane as PlaneIcon,
  Sparkles as SparklesIcon,
  Storefront as StorefrontIcon,
  Trophy as TrophyIcon,
} from "@mobile/theme/icons";
import type { IconComponent } from "@mobile/theme/icons";
import { useMemo, useState } from "react";
import {
  Image,
  Modal,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import profileAvatarImage from "../../assets/profile-avatar.png";
import questBannerImage from "../../assets/quest-banner-en.png";
import questHowToEarnImage from "../../assets/quest-how-to-earn-en.png";
import questPromoImage from "../../assets/quest-banner2.png";
import questRank1 from "../../assets/quest-rank/rank1.png";
import questRank2 from "../../assets/quest-rank/rank2.png";
import questRank3 from "../../assets/quest-rank/rank3.png";
import questRank4 from "../../assets/quest-rank/rank4.png";
import questRank5 from "../../assets/quest-rank/rank5.png";
import questRank6to10 from "../../assets/quest-rank/rank6_10.png";
import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { QuestCoinIcon } from "@mobile/components/QuestCoinIcon";
import { ExploreOtherShopsSection } from "@mobile/screens/ExploreOtherShopsSection";
import { trackQuestStarted } from "@mobile/analytics/events";
import { useAnalytics } from "@mobile/analytics/useAnalytics";
import { useCopy } from "@mobile/i18n/useCopy";
import { haptics } from "@mobile/lib/haptics";
import type {
  QuestTaskResourceStatus,
  QuestTaskRow,
} from "@mobile/quest/questTaskResource";
import {
  mergeQuestTaskCatalogProgress,
  useQuestTaskCatalog,
  useQuestTaskRows,
} from "@mobile/quest/questTaskResource";
import {
  QUEST_HISTORY_ROUND_PERIOD_ID,
  questHistoryPeriodOptions,
} from "@mobile/quest/questHistoryPeriods";
import {
  QUEST_LEADERBOARD_TOP_N,
  useMyQuestRank,
  useQuestLeaderboard,
  useQuestWindow,
} from "@mobile/quest/questRankResource";
import {
  mobileShellLayout,
  webAccountPageSurface,
  webQuestHistory,
  webQuestMyRank,
  webQuestTabs,
} from "@mobile/design/webDesignParity";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";

type QuestTabId = (typeof webQuestTabs)[number]["id"];

export function CustomerQuestScreen({
  history = false,
}: {
  history?: boolean;
}) {
  if (history) {
    return <CustomerQuestHistoryScreen />;
  }
  return <CustomerQuestMainScreen />;
}

function CustomerQuestHistoryScreen() {
  const tc = useCopy();

  return (
    <AccountPageShell
      activeRouteId="quest"
      tabletContentMode="fluid"
      title={tc("Quest History")}
    >
      <QuestHistoryView />
    </AccountPageShell>
  );
}

function CustomerQuestMainScreen() {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();
  const [activeTab, setActiveTab] = useState<QuestTabId>("how-to-win");
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const shellWidth = Math.min(
    width,
    isDesktop
      ? webAccountPageSurface.desktopContentMaxWidth
      : mobileShellLayout.contentMaxWidth,
  );
  const contentWidth =
    shellWidth -
    (isDesktop
      ? mobileShellLayout.desktopContentHorizontalPadding * 2
      : mobileShellLayout.contentHorizontalPadding * 2);
  const heroHeight = contentWidth / (1200 / 675);
  const mediaColumnWidth = isDesktop
    ? (contentWidth - spacing.lg) / 2
    : contentWidth;

  return (
    <AccountPageShell
      activeRouteId="quest"
      tabletContentMode="fluid"
      title={tc("Quest")}
    >
      <Image
        alt={tc("GoGoQuest bonus banner")}
        resizeMode="cover"
        source={questBannerImage}
        style={[styles.heroBanner, { height: heroHeight }]}
      />
      {/* Desktop already shows How-to-win + Tasks + Leaderboard in one two-column
          layout, so the mobile tab strip is redundant and hidden there. */}
      {isDesktop ? null : (
        <View style={styles.tabStrip}>
          {webQuestTabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <MotionPressable
                hoverLift={false}
                key={tab.id}
                onPress={() => {
                  haptics.impact();
                  setActiveTab(tab.id);
                }}
                pressScale={0.98}
                style={[styles.tabButton, active ? styles.tabButtonActive : null]}
              >
                <Text
                  style={[styles.tabText, active ? styles.tabTextActive : null]}
                >
                  {"icon" in tab ? "🏆 " : ""}
                  {tc(tab.label)}
                </Text>
              </MotionPressable>
            );
          })}
        </View>
      )}
      {isDesktop ? (
        <View style={[styles.questGrid, styles.questGridDesktop]}>
          <View style={styles.questColumn}>
            <Image
              alt={tc("GoGoQuest how to earn illustration")}
              resizeMode="cover"
              source={questHowToEarnImage}
              style={[
                styles.howToEarnImage,
                { height: mediaColumnWidth / (1216 / 930) },
              ]}
            />
            <QuestTaskPanel />
          </View>
          <View style={styles.questColumn}>
            <QuestLeaderboardPanel
              limit={QUEST_LEADERBOARD_TOP_N}
              mediaColumnWidth={mediaColumnWidth}
            />
          </View>
        </View>
      ) : (
        <View style={styles.questGrid}>
          {activeTab === "how-to-win" ? (
            <View style={styles.questColumn}>
              <Image
                alt={tc("GoGoQuest how to earn illustration")}
                resizeMode="cover"
                source={questHowToEarnImage}
                style={[
                  styles.howToEarnImage,
                  { height: mediaColumnWidth / (1216 / 930) },
                ]}
              />
              {/* Prod parity: the task list is visible under the how-to-earn tab too. */}
              <QuestTaskPanel />
            </View>
          ) : null}
          {activeTab === "tasks" ? (
            <View style={styles.questColumn}>
              <QuestTaskPanel />
            </View>
          ) : null}
          {activeTab === "leaderboard" ? (
            // Full leaderboard: list every ranked participant (no limit).
            <QuestLeaderboardPanel mediaColumnWidth={contentWidth} />
          ) : null}
        </View>
      )}
      <ExploreOtherShopsSection contentWidth={contentWidth} />
    </AccountPageShell>
  );
}

// The public catalog owns task identity and presentation. Authenticated progress is merged onto
// those definitions by quest_id + task_key, so a signed-in shopper sees the same rows with live
// progress instead of a second, potentially duplicated task list.
function QuestTaskPanel() {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();
  const catalog = useQuestTaskCatalog();
  const progress = useQuestTaskRows();
  const rows = mergeQuestTaskCatalogProgress(catalog.rows, progress.rows);
  const catalogReady = catalog.status === "ready";
  return (
    <View style={styles.taskPanel}>
      <Text style={styles.taskTitle}>{tc("Let’s Get the Tasks Done!")}</Text>

      <QuestTaskResourceState
        kind="catalog"
        onRetry={catalog.retry}
        status={catalog.status}
      />
      {rows.map((task) => (
        <QuestTaskListRow key={task.key} task={task} />
      ))}
      {catalogReady && rows.length === 0 ? (
        <Text style={styles.taskResourceMessage}>
          {tc("No active quest tasks right now.")}
        </Text>
      ) : null}
      {catalogReady && rows.length > 0 ? (
        <QuestTaskResourceState
          kind="progress"
          onRetry={progress.retry}
          status={progress.status}
        />
      ) : null}
    </View>
  );
}

function QuestTaskResourceState({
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

function QuestTaskListRow({ task }: { task: QuestTaskRow }) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();
  const analytics = useAnalytics();
  const content = (
    <>
      <TaskLogo task={task} />
      <View style={styles.taskCopy}>
        <Text numberOfLines={2} style={styles.taskName}>
          {tc(task.title)}
        </Text>
        {task.progressLabel ? (
          <Text numberOfLines={1} style={styles.taskProgress}>
            {task.progressLabel}
          </Text>
        ) : null}
        {task.stateLabel ? (
          <Text
            numberOfLines={1}
            style={[
              styles.taskState,
              task.state === "completed" ? styles.taskStateCompleted : null,
              task.state === "compensated" ? styles.taskStateCompensated : null,
            ]}
          >
            {task.stateLabel}
          </Text>
        ) : null}
        {task.capReached && task.capLabel ? (
          <Text numberOfLines={1} style={styles.taskCapState}>
            {task.capLabel}
          </Text>
        ) : null}
      </View>
      <TaskPointsPill points={task.points} />
    </>
  );

  if (task.href) {
    return (
      // Starting a quest task = tapping through to its merchant; fire quest_started
      // on the Link (composed before navigation, mirroring the promotion wiring).
      <Link
        asChild
        href={task.href as never}
        onPress={() => trackQuestStarted(analytics, { source: "quest_tasks" })}
      >
        <MotionPressable
          accessibilityRole="link"
          pressScale={0.98}
          style={styles.taskRow}
        >
          {content}
        </MotionPressable>
      </Link>
    );
  }

  return <View style={styles.taskRow}>{content}</View>;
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

function TaskLogo({ task }: { task: QuestTaskRow }) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const { colors } = useTheme();
  const Glyph = taskGlyphByIcon[task.icon] ?? StorefrontIcon;
  if (task.logoUri) {
    return (
      <View style={styles.taskLogo}>
        <Image
          alt={`${task.title} logo`}
          resizeMode="cover"
          source={{ uri: task.logoUri }}
          style={styles.taskLogoImage}
        />
      </View>
    );
  }

  return (
    <View style={styles.taskLogo}>
      <Glyph
        color={colors.primaryDark}
        size={18}
        strokeWidth={typography.iconStrokeWidth}
      />
    </View>
  );
}

function TaskPointsPill({ points }: { points: string }) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const { colors } = useTheme();
  return (
    <View style={styles.taskPointsPill}>
      <Text numberOfLines={1} style={styles.taskPointsText}>
        {points}
      </Text>
      <CoinIcon
        color={colors.primaryDark}
        size={14}
        strokeWidth={typography.iconStrokeWidth}
      />
    </View>
  );
}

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
};

function QuestMyRankCard({
  data = webQuestMyRank,
}: {
  data?: QuestMyRankData;
}) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const [expanded, setExpanded] = useState(false);
  return (
    <View>
      <View style={styles.myRankCard}>
        <View style={styles.myRankColumn}>
          <Text numberOfLines={1} style={styles.myRankLabel}>
            {tc(data.rankLabel)}
          </Text>
          <View style={styles.myRankValueWrap}>
            <Text style={styles.myRankValue}>{data.rankValue}</Text>
          </View>
        </View>
        <View style={styles.myRankColumn}>
          <Text numberOfLines={1} style={styles.myRankLabel}>
            {tc(data.pointsLabel)}
          </Text>
          <View style={styles.myRankValueWrap}>
            <Text style={styles.myRankValue}>{data.pointsValue}</Text>
          </View>
        </View>
      </View>
      <MotionPressable
        hitSlop={8}
        hoverLift={false}
        onPress={() => {
          haptics.impact();
          setExpanded((prev) => !prev);
        }}
        pressScale={0.98}
        style={styles.viewPointsButton}
      >
        <Text numberOfLines={1} style={styles.viewPointsText}>
          {tc(data.viewPointsLabel)}
        </Text>
        <ChevronUpIcon
          color={colors.primary}
          size={18}
          strokeWidth={typography.iconStrokeWidth}
          style={expanded ? undefined : styles.viewPointsIconCollapsed}
        />
      </MotionPressable>
      {expanded ? (
        <View style={styles.myRankBreakdown}>
          <View style={styles.myRankBreakdownColumn}>
            <Text style={styles.myRankBreakdownLabel}>
              {tc(data.spendingLabel)}
            </Text>
            <Text style={styles.myRankBreakdownValue}>
              {data.spendingValue}
            </Text>
          </View>
          <Text style={styles.myRankBreakdownPlus}>+</Text>
          <View style={styles.myRankBreakdownColumn}>
            <Text style={styles.myRankBreakdownLabel}>
              {tc(data.specialTasksLabel)}
            </Text>
            <Text style={styles.myRankBreakdownValue}>
              {data.specialTasksValue}
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

function QuestLeaderboardPanel({
  mediaColumnWidth,
  // undefined -> list EVERY ranked participant (the leaderboard tab). A number caps the
  // rows (the compact desktop side-rail passes QUEST_LEADERBOARD_TOP_N for a glance).
  limit,
}: {
  mediaColumnWidth: number;
  limit?: number;
}) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  // Real quest data from the shared /point/* API. In non-backend (design/preview) builds
  // these fall back to the designed fixtures; on a backend error the leaderboard shows an
  // honest empty state and My Rank shows zeros rather than fabricated numbers.
  const { window: questWindow } = useQuestWindow();
  const leaderboard = useQuestLeaderboard(questWindow);
  const myRank = useMyQuestRank(questWindow);
  const rows =
    typeof limit === "number"
      ? leaderboard.rows.slice(0, limit)
      : leaderboard.rows;
  return (
    <View style={styles.leaderboardPanel}>
      <Image
        alt={tc("GoGoQuest leaderboard tips illustration")}
        resizeMode="cover"
        source={questPromoImage}
        style={[styles.promoImage, { height: mediaColumnWidth / (484 / 320) }]}
      />
      <QuestMyRankCard data={{ ...webQuestMyRank, ...myRank.data }} />
      <View style={styles.leaderboardCard}>
        <View style={styles.leaderboardHeader}>
          <View style={styles.leaderboardTitleRow}>
            <Text style={styles.leaderboardEmoji}>🏆</Text>
            <Text style={styles.leaderboardTitle}>GoGoQuest</Text>
          </View>
          <Link asChild href="/quest/history">
            <MotionPressable
              hitSlop={8}
              pressScale={0.98}
              style={styles.historyButton}
            >
              <TrophyIcon
                color={colors.primaryDark}
                size={20}
                strokeWidth={typography.iconStrokeWidth}
              />
              <Text
                numberOfLines={1}
                style={styles.historyLink}
              >{`GoGoQuest ${tc("History")}`}</Text>
            </MotionPressable>
          </Link>
        </View>
        <QuestRankRows rows={rows} />
      </View>
    </View>
  );
}

// Web parity: rendered trophy PNGs per place (public/quest/rank{1..5}.png + rank6_10.png),
// not a tinted flat icon. Index 0-4 map to rank1-5; rank 6+ shares rank6_10.
const rankTrophyImages = [
  questRank1,
  questRank2,
  questRank3,
  questRank4,
  questRank5,
] as const;

function RankTrophy({ index }: { index: number }) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const source = rankTrophyImages[index] ?? questRank6to10;
  return (
    <View style={styles.rankTrophy}>
      <Image
        alt={`rank ${index + 1} trophy`}
        resizeMode="contain"
        source={source}
        style={styles.rankTrophyImage}
      />
    </View>
  );
}

// Web parity: the history leaderboard table lists only the top 10 ranks.
const QUEST_HISTORY_RANK_ROW_LIMIT = 10;

// Static mock quest-history data (web parity: src/mocks/homeApi.ts mock-mode fixtures). No live data here.
const QUEST_HISTORY_MOCK = {
  periodRange: "March 1 – March 31, 2026",
  daysLeft: "4 days left in this round",
  score: "940",
  monthly: [
    { month: "March 2026", points: 520 },
    { month: "February 2026", points: 380 },
    { month: "January 2026", points: 210 },
  ],
  rewards: [
    {
      id: "reward-1",
      title: "March top-10 bonus",
      description: "Campaign leaderboard reward",
      date: "Mar 20, 2026",
      points: 80,
      isNew: true,
    },
    {
      id: "reward-2",
      title: "Social share milestone",
      description: "",
      date: "Mar 12, 2026",
      points: 25,
      isNew: false,
    },
    {
      id: "reward-3",
      title: "Spend bonus over 300",
      description: "",
      date: "Feb 28, 2026",
      points: 30,
      isNew: false,
    },
  ],
} as const;
const QUEST_HISTORY_MONTHLY_MAX = Math.max(
  ...QUEST_HISTORY_MOCK.monthly.map((row) => row.points),
);

// Full mock leaderboard (web parity: src/mocks/homeApi.ts getMockQuestLeaderboard). The active user
// "Demo Shopper" sits at rank 4 with 940 pts. Usernames are stored in full and truncated at render.
const QUEST_HISTORY_LEADERBOARD = [
  { id: "rank-1", name: "StarHunter", points: 2100, rank: 1 },
  { id: "rank-2", name: "LunaMint", points: 1840, rank: 2 },
  { id: "rank-3", name: "QuestKid", points: 1590, rank: 3 },
  { id: "rank-4", name: "Demo Shopper", points: 940, rank: 4 },
  { id: "rank-5", name: "NeoShop", points: 720, rank: 5 },
  { id: "rank-6", name: "PixelPilot", points: 695, rank: 6 },
  { id: "rank-7", name: "CashFlowCat", points: 672, rank: 7 },
  { id: "rank-8", name: "TurboSaver", points: 648, rank: 8 },
  { id: "rank-9", name: "MintMarathon", points: 625, rank: 9 },
  { id: "rank-10", name: "ShopHunter88", points: 601, rank: 10 },
  { id: "rank-11", name: "BonusBuilder", points: 578, rank: 11 },
  { id: "rank-12", name: "QuestNova", points: 554, rank: 12 },
  { id: "rank-13", name: "DealDrifter", points: 531, rank: 13 },
  { id: "rank-14", name: "RewardRider", points: 508, rank: 14 },
  { id: "rank-15", name: "TierTrader", points: 484, rank: 15 },
  { id: "rank-16", name: "CashbackAce", points: 461, rank: 16 },
  { id: "rank-17", name: "OfferOptIn", points: 438, rank: 17 },
  { id: "rank-18", name: "StackStar", points: 414, rank: 18 },
  { id: "rank-19", name: "PointsPanda", points: 391, rank: 19 },
  { id: "rank-20", name: "SwiftShopper", points: 368, rank: 20 },
] as const;

// What the "View" dialog shows: the already-rendered row values plus its rank. Display-shaped (not
// tied to the mock const) so a live leaderboard row opens the same dialog.
type QuestHistoryPlayerSummary = {
  name: string;
  points: string;
  rank: number;
};

// Active user's My Rank (web mock: rank 4, 940 pts = 725 spending + 215 special tasks). Labels reuse
// the shared webQuestMyRank fixture; only the values are overridden for the history view.
const QUEST_HISTORY_MY_RANK = {
  ...webQuestMyRank,
  rankValue: "4th",
  pointsValue: "940",
  spendingValue: "725",
  specialTasksValue: "215",
};

// Thousands separator (e.g. 2100 -> "2,100").
function formatPoints(value: number): string {
  return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

// Privacy-shortened username (web parity: <=11 chars -> first3...last3, else first6...last6).
function truncateQuestName(username: string): string {
  const name = username.trim();
  return name.length <= 11
    ? `${name.slice(0, 3)}...${name.slice(-3)}`
    : `${name.slice(0, 6)}...${name.slice(-6)}`;
}

// Static-mock interpolation for the web's ICU {placeholder} copy (this build has no live quest data).
function fillTemplate(template: string, vars: Record<string, string>): string {
  return Object.entries(vars).reduce(
    (acc, [key, value]) => acc.split(`{${key}}`).join(value),
    template,
  );
}

type QuestRankDisplayRow = { key: string; name: string; points: string };

// Reusable leaderboard rank rows — shared by the /quest tab panel and the history leaderboard.
// When onView + viewLabel are supplied, each row gets a "View" button (history leaderboard).
function QuestRankRows({
  rows,
  onView,
  viewLabel,
}: {
  rows: QuestRankDisplayRow[];
  onView?: (index: number) => void;
  viewLabel?: string;
}) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();
  return (
    <>
      {rows.map((row, index) => (
        <View key={row.key} style={styles.rankRow}>
          <Image
            alt={`${row.name} ${tc("avatar")}`}
            source={profileAvatarImage}
            style={styles.rankAvatarImage}
          />
          <Text numberOfLines={1} style={styles.rankName}>
            {row.name}
          </Text>
          <RankTrophy index={index} />
          <View style={styles.rankPointRow}>
            <QuestCoinIcon size={18} />
            <Text style={styles.rankPoint}>{row.points}</Text>
          </View>
          {onView && viewLabel ? (
            <MotionPressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => onView(index)}
              pressScale={0.97}
              style={styles.rankViewButton}
            >
              <Text style={styles.rankViewText}>{viewLabel}</Text>
            </MotionPressable>
          ) : null}
        </View>
      ))}
    </>
  );
}

// Month-over-month insight (web parity: GogoquestHistoryInsightSection). Static example values
// since this build has no live monthly data.
function QuestHistoryInsight() {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();
  // Derive the insight from the mock monthly data so it stays consistent (recent vs previous month).
  const [recentMonth, olderMonth] = QUEST_HISTORY_MOCK.monthly;
  const percent = Math.round(
    ((recentMonth.points - olderMonth.points) / olderMonth.points) * 100,
  );
  const activeMonths = QUEST_HISTORY_MOCK.monthly.filter(
    (row) => row.points > 0,
  ).length;
  return (
    <View style={styles.historyInsightCard}>
      <Text style={styles.historyInsightTitle}>
        {tc("A quick read on your months")}
      </Text>
      <Text style={styles.historyInsightBody}>
        {fillTemplate(
          tc(
            "You earned about {percent}% more points in {recentMonth} than in {olderMonth}.",
          ),
          {
            percent: String(percent),
            recentMonth: recentMonth.month,
            olderMonth: olderMonth.month,
          },
        )}
      </Text>
      <Text style={styles.historyInsightStrip}>
        {fillTemplate(
          tc(
            "You picked up quest points in {active} of the last {total} months.",
          ),
          {
            active: String(activeMonths),
            total: String(QUEST_HISTORY_MOCK.monthly.length),
          },
        )}
      </Text>
    </View>
  );
}

// "How shoppers rank" leaderboard: section + period picker + ranking table + my-rank.
//
// The SELECTED PERIOD IS AUTHORITATIVE. It used to be decorative — the chips only changed the
// "You are viewing" label while the rows and My Rank came from static constants, so every period
// showed the same numbers. Each option now carries the concrete window that /point/check-points
// and /point/my-quest-list are queried with (react-query keys already include the window, so the
// periods are cached separately rather than sharing one frozen entry), and a period with no rows
// renders an explicit empty state — never another period's data.
function QuestHistoryLeaderboard() {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();
  const { window: roundWindow } = useQuestWindow();
  const periods = useMemo(
    () => questHistoryPeriodOptions(roundWindow, new Date()),
    [roundWindow],
  );
  const [selectedPeriodId, setSelectedPeriodId] = useState<string>(
    QUEST_HISTORY_ROUND_PERIOD_ID,
  );
  // Fall back to the round option if the id no longer resolves (the month list is rebuilt when the
  // live round window arrives), so the picker can never end up pointing at nothing.
  const selectedPeriod =
    periods.find((period) => period.id === selectedPeriodId) ?? periods[0];
  const leaderboard = useQuestLeaderboard(selectedPeriod.window);
  const myRank = useMyQuestRank(selectedPeriod.window);
  const [viewPlayer, setViewPlayer] =
    useState<QuestHistoryPlayerSummary | null>(null);

  // Design/preview builds (accountDataSource !== "backend") keep the designed mock ranking so the
  // visual fixture is unchanged; backend builds only ever show real rows for the picked period.
  const rankRows: QuestRankDisplayRow[] = leaderboard.usesFixture
    ? QUEST_HISTORY_LEADERBOARD.slice(0, QUEST_HISTORY_RANK_ROW_LIMIT).map(
        (row) => ({
          key: row.id,
          name: truncateQuestName(row.name),
          points: formatPoints(row.points),
        }),
      )
    : leaderboard.rows.slice(0, QUEST_HISTORY_RANK_ROW_LIMIT);
  const myRankData = leaderboard.usesFixture
    ? QUEST_HISTORY_MY_RANK
    : { ...webQuestMyRank, ...myRank.data };
  // Distinguish "still loading" / "request failed" / "genuinely nothing ranked" instead of showing
  // a bare empty table that reads like stale data.
  const emptyRankingCopy =
    leaderboard.status === "loading"
      ? "Loading the ranking for this period…"
      : leaderboard.status === "error"
        ? "We could not load the ranking for this period."
        : "No ranking recorded for this period.";

  return (
    <View style={styles.historySection}>
      <Text style={styles.historySectionTitle}>{tc("How shoppers rank")}</Text>
      <Text style={styles.historySectionHint}>
        {tc(
          "See how your score compares for the period you picked. Names are shortened to protect privacy. Tap View on a row to see that shopper’s points and rewards for the same dates.",
        )}
      </Text>
      <View style={styles.historyPickerCard}>
        <Text style={styles.historyPickerLabel}>
          {tc("Which period do you want to see?")}
        </Text>
        <View style={styles.historyPickerChips}>
          {periods.map((period) => {
            const active = period.id === selectedPeriod.id;
            return (
              <MotionPressable
                key={period.id}
                onPress={() => setSelectedPeriodId(period.id)}
                pressScale={0.98}
                style={[
                  styles.historyChip,
                  active ? styles.historyChipActive : null,
                ]}
              >
                <Text
                  style={[
                    styles.historyChipText,
                    active ? styles.historyChipTextActive : null,
                  ]}
                >
                  {tc(period.label)}
                </Text>
              </MotionPressable>
            );
          })}
        </View>
        <Text style={styles.historyPickerSelected}>
          {fillTemplate(tc("You are viewing: {period}"), {
            // Dates only when we actually know them; otherwise name the period, never a
            // hardcoded range that would not match what was fetched.
            period: selectedPeriod.rangeLabel || tc(selectedPeriod.label),
          })}
        </Text>
      </View>
      <QuestMyRankCard data={myRankData} />
      <View style={styles.leaderboardCard}>
        {rankRows.length > 0 ? (
          <QuestRankRows
            onView={(index) =>
              setViewPlayer({
                name: rankRows[index].name,
                points: rankRows[index].points,
                rank: index + 1,
              })
            }
            rows={rankRows}
            viewLabel={tc("View")}
          />
        ) : (
          <Text style={styles.historyLeaderboardEmpty}>
            {tc(emptyRankingCopy)}
          </Text>
        )}
      </View>
      <QuestPlayerSummaryDialog
        onClose={() => setViewPlayer(null)}
        player={viewPlayer}
      />
    </View>
  );
}

// Per-player summary dialog (web parity: GogoquestPlayerSummaryDialog) — an RN Modal opened from a
// row's "View" button; shows the player's rank, points, and rewards for the selected period.
function QuestPlayerSummaryDialog({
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

function QuestHistoryView() {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();
  return (
    <View style={styles.historyView}>
      {/* Hero + plan card */}
      <View style={styles.historyHero}>
        <Text style={styles.historyKicker}>
          {tc(webQuestHistory.heroKicker)}
        </Text>
        <Text style={styles.historyHeroTitle}>
          {tc(webQuestHistory.heroTitle)}
        </Text>
        <Text style={styles.historyIntro}>{tc(webQuestHistory.pageIntro)}</Text>
        <View style={styles.historyPlanCard}>
          <Text style={styles.historyPlanTitle}>
            {tc(webQuestHistory.planTitle)}
          </Text>
          {webQuestHistory.planSteps.map((step, index) => (
            <View key={step} style={styles.historyPlanStepRow}>
              <Text style={styles.historyPlanStepNumber}>{index + 1}.</Text>
              <Text style={styles.historyPlanStepText}>{tc(step)}</Text>
            </View>
          ))}
          <View style={styles.historyPlanCtaRow}>
            <Link asChild href="/quest">
              <MotionPressable
                pressScale={0.98}
                style={styles.historyPlanCtaSecondary}
              >
                <Text style={styles.historyPlanCtaSecondaryText}>
                  {tc(webQuestHistory.viewQuestHubShort)}
                </Text>
              </MotionPressable>
            </Link>
            <Link asChild href="/brand">
              <MotionPressable
                pressScale={0.98}
                style={styles.historyPlanCtaPrimary}
              >
                <Text style={styles.historyPlanCtaPrimaryText}>
                  {tc("Brands")}
                </Text>
              </MotionPressable>
            </Link>
          </View>
        </View>
      </View>

      {/* This round — campaign card */}
      <View style={styles.historySection}>
        <Text style={styles.historySectionTitle}>
          {tc(webQuestHistory.currentCampaign)}
        </Text>
        <Text style={styles.historySectionHint}>
          {tc(webQuestHistory.roundShopHint)}
        </Text>
        <View style={styles.historyCampaignCard}>
          <View style={styles.historyCampaignColumn}>
            <Text style={styles.historyCampaignLabel}>
              {tc(webQuestHistory.periodLabel)}
            </Text>
            <Text style={styles.historyCampaignPeriod}>
              {QUEST_HISTORY_MOCK.periodRange}
            </Text>
            <View style={styles.historyDaysLeftBadge}>
              <Text style={styles.historyDaysLeftText}>
                {QUEST_HISTORY_MOCK.daysLeft}
              </Text>
            </View>
          </View>
          <View style={styles.historyScoreCard}>
            <Text style={styles.historyCampaignLabel}>
              {tc(webQuestHistory.yourScoreLabel)}
            </Text>
            <Text style={styles.historyScoreValue}>
              {QUEST_HISTORY_MOCK.score}
            </Text>
            <Text style={styles.historyScoreFootnote}>
              {tc(webQuestHistory.scoreFootnote)}
            </Text>
          </View>
        </View>
      </View>

      {/* A quick read on your months (web parity: GogoquestHistoryInsightSection) */}
      <QuestHistoryInsight />

      {/* Your points by month — mock data with proportional bars (web parity) */}
      <View style={styles.historySection}>
        <Text style={styles.historySectionTitle}>
          {tc(webQuestHistory.monthlySection)}
        </Text>
        <Text style={styles.historySectionHint}>
          {tc(webQuestHistory.monthlySectionHint)}
        </Text>
        <View style={styles.historyMonthlyCard}>
          {QUEST_HISTORY_MOCK.monthly.map((row) => (
            <View key={row.month} style={styles.historyMonthlyRow}>
              <Text numberOfLines={1} style={styles.historyMonthlyLabel}>
                {row.month}
              </Text>
              <View style={styles.historyMonthlyBarTrack}>
                <View
                  style={[
                    styles.historyMonthlyBarFill,
                    {
                      width: `${Math.round((row.points / QUEST_HISTORY_MONTHLY_MAX) * 100)}%`,
                    },
                  ]}
                />
              </View>
              <Text style={styles.historyMonthlyPoints}>
                {`${row.points} ${tc(webQuestHistory.pointsSuffix)}`}
              </Text>
            </View>
          ))}
        </View>
      </View>

      {/* Bonuses you earned — mock data (web parity) */}
      <View style={styles.historySection}>
        <Text style={styles.historySectionTitle}>
          {tc(webQuestHistory.rewardsSection)}
        </Text>
        <Text style={styles.historySectionHint}>
          {tc(webQuestHistory.rewardsSectionHint)}
        </Text>
        <View style={styles.historyRewardsCard}>
          {QUEST_HISTORY_MOCK.rewards.map((reward) => (
            <View key={reward.id} style={styles.historyRewardRow}>
              <View style={styles.historyRewardInfo}>
                <View style={styles.historyRewardTitleRow}>
                  <Text numberOfLines={1} style={styles.historyRewardTitle}>
                    {reward.title}
                  </Text>
                  {reward.isNew ? (
                    <View style={styles.historyRewardNewBadge}>
                      <Text style={styles.historyRewardNewText}>
                        {tc("New")}
                      </Text>
                    </View>
                  ) : null}
                </View>
                {reward.description ? (
                  <Text style={styles.historyRewardDesc}>
                    {reward.description}
                  </Text>
                ) : null}
                <Text style={styles.historyRewardDate}>{reward.date}</Text>
              </View>
              <View style={styles.historyRewardPointsPill}>
                <Text style={styles.historyRewardPoints}>
                  {`+${reward.points} ${tc(webQuestHistory.pointsSuffix)}`}
                </Text>
              </View>
            </View>
          ))}
        </View>
      </View>

      {/* How shoppers rank — leaderboard + period picker (web parity: GogoquestHistory leaderboard) */}
      <QuestHistoryLeaderboard />
    </View>
  );
}

function createQuestScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    historyView: {
      gap: spacing.xl,
    },
    historyHero: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.lg,
    },
    historyKicker: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "600",
      letterSpacing: 1,
      textTransform: "uppercase",
    },
    historyHeroTitle: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: typography.title,
      fontWeight: "700",
      lineHeight: 28,
    },
    historyIntro: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      lineHeight: 22,
    },
    historyPlanCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.md,
    },
    historyPlanTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "600",
    },
    historyPlanStepRow: {
      flexDirection: "row",
      gap: spacing.xs,
    },
    historyPlanStepNumber: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "700",
    },
    historyPlanStepText: {
      color: colors.muted,
      flex: 1,
      fontFamily: typography.family,
      fontSize: typography.body,
      lineHeight: 21,
    },
    historyPlanCtaRow: {
      flexDirection: "row",
      gap: spacing.sm,
      marginTop: spacing.xs,
    },
    historyPlanCtaSecondary: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.primaryDark,
      borderRadius: radii.chip,
      borderWidth: 1,
      flex: 1,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.md,
    },
    historyPlanCtaSecondaryText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "600",
    },
    historyPlanCtaPrimary: {
      alignItems: "center",
      backgroundColor: colors.primaryDark,
      borderRadius: radii.chip,
      flex: 1,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.md,
    },
    historyPlanCtaPrimaryText: {
      color: colors.white,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "600",
    },
    historySection: {
      gap: spacing.sm,
    },
    historySectionTitle: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: typography.title,
      fontWeight: "700",
    },
    historySectionHint: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: 18,
    },
    historyCampaignCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      marginTop: spacing.xs,
      padding: spacing.lg,
    },
    historyCampaignColumn: {
      gap: spacing.xs,
    },
    historyCampaignLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "500",
    },
    historyCampaignPeriod: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "600",
    },
    historyScoreCard: {
      backgroundColor: colors.background,
      borderRadius: radii.md,
      gap: spacing.xs,
      padding: spacing.md,
    },
    historySignInHint: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
    },
    historyScoreFootnote: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: 16,
    },
    historyDaysLeftBadge: {
      alignSelf: "flex-start",
      backgroundColor: pickThemed(colors, "#E6FAF5", colors.primarySoft),
      borderRadius: radii.chip,
      paddingHorizontal: spacing.sm,
      paddingVertical: 4,
    },
    historyDaysLeftText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 12,
      fontWeight: "600",
    },
    historyScoreValue: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 32,
      fontWeight: "700",
    },
    historyMonthlyCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      marginTop: spacing.xs,
      padding: spacing.lg,
    },
    historyMonthlyRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
    },
    historyMonthlyLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 13,
      width: 96,
    },
    historyMonthlyBarTrack: {
      backgroundColor: colors.background,
      borderRadius: radii.chip,
      flex: 1,
      height: 10,
      overflow: "hidden",
    },
    historyMonthlyBarFill: {
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      height: "100%",
    },
    historyMonthlyPoints: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
      textAlign: "right",
      width: 64,
    },
    historyRewardsCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      marginTop: spacing.xs,
      padding: spacing.lg,
    },
    historyRewardRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.md,
      justifyContent: "space-between",
    },
    historyRewardInfo: {
      flex: 1,
      gap: 2,
      minWidth: 0,
    },
    historyRewardTitleRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
    },
    historyRewardTitle: {
      color: colors.ink,
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "600",
    },
    historyRewardNewBadge: {
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
    },
    historyRewardNewText: {
      color: colors.white,
      fontFamily: typography.family,
      fontSize: 11,
      fontWeight: "700",
    },
    historyRewardDesc: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 12,
    },
    historyRewardDate: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 12,
    },
    historyRewardPointsPill: {
      backgroundColor: pickThemed(colors, "#E8FBF5", colors.primarySoft),
      borderRadius: radii.chip,
      paddingHorizontal: spacing.md,
      paddingVertical: 6,
    },
    historyRewardPoints: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "700",
    },
    historyInsightCard: {
      backgroundColor: pickThemed(colors, "#F6FDFB", colors.card),
      borderColor: pickThemed(colors, "#D8F8EF", colors.border),
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.xs,
      marginTop: spacing.xs,
      padding: spacing.lg,
    },
    historyInsightTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "600",
    },
    historyInsightBody: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 14,
      lineHeight: 20,
    },
    historyInsightStrip: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 14,
      lineHeight: 20,
    },
    historyPickerCard: {
      backgroundColor: colors.background,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.sm,
      marginTop: spacing.xs,
      padding: spacing.md,
    },
    historyPickerLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "500",
    },
    historyPickerChips: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.sm,
    },
    historyChip: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      paddingHorizontal: spacing.md,
      paddingVertical: 8,
    },
    historyChipActive: {
      backgroundColor: colors.primaryDark,
      borderColor: colors.primaryDark,
    },
    historyChipText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    historyChipTextActive: {
      color: colors.white,
    },
    historyPickerSelected: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
    },
    // Empty/loading/error line inside the leaderboard card, where the rank rows would be.
    historyLeaderboardEmpty: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 14,
      lineHeight: 20,
      paddingVertical: spacing.md,
      textAlign: "center",
    },
    heroBanner: {
      borderRadius: radii.lg,
      width: "100%",
    },
    tabStrip: {
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
    },
    tabButton: {
      alignItems: "center",
      backgroundColor: colors.fieldMuted,
      borderTopLeftRadius: radii.md,
      borderTopRightRadius: radii.md,
      flex: 1,
      justifyContent: "center",
      minHeight: 48,
      paddingHorizontal: spacing.sm,
    },
    tabButtonActive: {
      backgroundColor: colors.card,
      borderBottomColor: colors.primary,
      borderBottomWidth: 2,
    },
    // Normal weight — the mint underline + color already mark the active tab
    // (design feedback 2026-07-10).
    tabText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "400",
      textAlign: "center",
    },
    tabTextActive: {
      color: colors.primaryDark,
    },
    questGrid: {
      gap: spacing.lg,
    },
    questGridDesktop: {
      flexDirection: "row",
    },
    questColumn: {
      flex: 1,
      gap: spacing.md,
      minWidth: 0,
    },
    howToEarnImage: {
      borderRadius: radii.md,
      width: "100%",
    },
    promoImage: {
      borderRadius: radii.md,
      width: "100%",
    },
    leaderboardPanel: {
      gap: spacing.lg,
      width: "100%",
    },
    // Compact premium task list — denser rows for desktop/mobile without losing
    // tap targets on the row itself (pill is a badge, not the primary hit area).
    taskPanel: {
      gap: 0,
      paddingTop: spacing.md,
    },
    taskTitle: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 18,
      fontWeight: "600",
      letterSpacing: -0.2,
      lineHeight: 24,
      marginBottom: spacing.sm,
    },
    taskSectionLabel: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "600",
      letterSpacing: 0.5,
      marginTop: spacing.lg,
      textTransform: "uppercase",
    },
    taskResourceState: {
      alignItems: "flex-start",
      gap: spacing.sm,
      paddingVertical: spacing.sm,
    },
    taskResourceMessage: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.label,
      lineHeight: typography.labelLineHeight,
      paddingVertical: spacing.sm,
    },
    taskRetryButton: {
      backgroundColor: colors.primary,
      borderRadius: radii.md,
      minHeight: 40,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    taskRetryText: {
      color: colors.white,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: "600",
    },
    taskRow: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: spacing.sm,
      minHeight: 52,
      paddingVertical: 10,
    },
    taskLogo: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, "#E8FBF5", colors.primarySoft),
      borderRadius: radii.chip,
      height: 36,
      justifyContent: "center",
      overflow: "hidden",
      width: 36,
    },
    taskLogoImage: {
      height: "100%",
      width: "100%",
    },
    taskCopy: {
      flex: 1,
      gap: 2,
      minWidth: 0,
    },
    taskName: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: typography.labelWeight,
      lineHeight: typography.labelLineHeight,
    },
    taskProgress: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: typography.captionLineHeight,
    },
    taskState: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "500",
      lineHeight: typography.captionLineHeight,
    },
    taskStateCompleted: {
      color: colors.primaryDark,
    },
    taskStateCompensated: {
      color: colors.danger,
    },
    taskCapState: {
      color: colors.accentSoft,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "600",
      lineHeight: typography.captionLineHeight,
    },
    taskPointsPill: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, "#E8FBF5", colors.primarySoft),
      borderColor: pickThemed(colors, "rgba(16, 185, 129, 0.35)", colors.border),
      borderRadius: radii.chip,
      borderWidth: 1,
      flexDirection: "row",
      flexShrink: 0,
      gap: 4,
      justifyContent: "center",
      minHeight: 28,
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
    taskPointsText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "600",
      letterSpacing: 0.1,
    },
    leaderboardCard: {
      gap: spacing.sm,
    },
    myRankCard: {
      backgroundColor: pickThemed(colors, "#F1FFFC", colors.primarySoft),
      borderColor: colors.primary,
      borderRadius: radii.xl,
      borderWidth: 1,
      flexDirection: "row",
      justifyContent: "space-around",
      marginTop: spacing.lg,
      padding: spacing.md,
    },
    myRankColumn: {
      alignItems: "center",
      gap: spacing.sm,
    },
    myRankLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      textAlign: "center",
    },
    myRankValueWrap: {
      alignItems: "center",
      height: 65,
      justifyContent: "center",
    },
    myRankValue: {
      color: colors.accentSoft,
      fontFamily: typography.family,
      fontSize: 40,
      fontWeight: "700",
      textAlign: "center",
    },
    viewPointsButton: {
      alignItems: "center",
      alignSelf: "flex-end",
      flexDirection: "row",
      gap: spacing.xs,
      marginVertical: spacing.sm,
    },
    viewPointsText: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "500",
    },
    viewPointsIconCollapsed: {
      transform: [{ rotate: "90deg" }],
    },
    myRankBreakdown: {
      alignItems: "center",
      borderColor: colors.border,
      borderRadius: radii.sm,
      borderWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      padding: spacing.md,
    },
    myRankBreakdownColumn: {
      gap: spacing.xs,
    },
    myRankBreakdownLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
    },
    myRankBreakdownValue: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 24,
      fontWeight: "500",
    },
    myRankBreakdownPlus: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 24,
      marginHorizontal: spacing.md,
    },
    leaderboardHeader: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
      gap: spacing.sm,
      marginBottom: spacing.sm,
    },
    leaderboardTitleRow: {
      alignItems: "center",
      flexDirection: "row",
      flex: 1,
      gap: spacing.sm,
      minWidth: 0,
    },
    leaderboardEmoji: {
      fontSize: 28,
      lineHeight: 32,
    },
    leaderboardTitle: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "600",
    },
    historyButton: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.xs,
      justifyContent: "flex-end",
    },
    historyLink: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.bodyWeight,
    },
    rankRow: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: spacing.md,
      minHeight: 72,
      paddingVertical: spacing.md,
    },
    rankAvatarImage: {
      borderRadius: radii.chip,
      height: 46,
      width: 46,
    },
    rankName: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 18,
      minWidth: 0,
    },
    rankTrophy: {
      alignItems: "center",
      justifyContent: "center",
    },
    rankTrophyImage: {
      height: 48,
      width: 44,
    },
    rankViewButton: {
      borderColor: pickThemed(
        colors,
        "rgba(0, 170, 128, 0.4)",
        colors.borderStrong,
      ),
      borderRadius: radii.md,
      borderWidth: 1,
      minHeight: 36,
      paddingHorizontal: spacing.md,
      paddingVertical: 6,
    },
    rankViewText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    dialogOverlay: {
      alignItems: "center",
      backgroundColor: "rgba(0, 0, 0, 0.45)",
      flex: 1,
      justifyContent: "center",
      padding: spacing.lg,
    },
    dialogCard: {
      backgroundColor: colors.card,
      borderRadius: radii.lg,
      gap: spacing.md,
      maxWidth: 420,
      padding: spacing.lg,
      width: "100%",
    },
    dialogHeader: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
    },
    dialogTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "700",
    },
    dialogClose: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "600",
    },
    dialogPlayerName: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 18,
      fontWeight: "700",
    },
    dialogStatsRow: {
      flexDirection: "row",
      gap: spacing.md,
    },
    dialogStat: {
      backgroundColor: colors.background,
      borderRadius: radii.md,
      flex: 1,
      gap: spacing.xs,
      padding: spacing.md,
    },
    dialogStatLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 12,
    },
    dialogStatValue: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: "700",
    },
    dialogRewardsTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "600",
    },
    dialogNoRewards: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 18,
    },
    rankPointRow: {
      alignItems: "center",
      backgroundColor: colors.background,
      borderRadius: radii.chip,
      flexDirection: "row",
      gap: spacing.xs,
      justifyContent: "center",
      minWidth: 88,
      paddingHorizontal: spacing.md,
      paddingVertical: 6,
    },
    rankPoint: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: 18,
      fontWeight: "500",
    },
  });
}
