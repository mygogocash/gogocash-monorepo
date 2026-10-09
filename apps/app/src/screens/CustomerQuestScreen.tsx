import { Link, useRouter } from "expo-router";
import {
  CircleHelp as CircleHelpIcon,
  ClipboardText as ClipboardTextIcon,
  Trophy as TrophyIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import type { IconComponent } from "@mobile/theme/icons";
import { Fragment, useCallback, useMemo, useState } from "react";
import {
  Image,
  type ImageSourcePropType,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";

import questBannerImage from "../../assets/quest-banner-en.png";
import questHowToEarnImage from "../../assets/quest-how-to-earn-en.png";
import questPromoImage from "../../assets/quest-banner2.png";
import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { ExploreOtherShopsSection } from "@mobile/screens/ExploreOtherShopsSection";
import { SponsoredMissionsSection } from "@mobile/components/SponsoredMissionsSection";
import { useUiFlag } from "@mobile/analytics/uiFlags";
import { useLoginState } from "@mobile/analytics/useLoginState";
import type { MobileSessionIdentity } from "@mobile/auth/session";
import { GoGoPassQuestMoments } from "@mobile/billing/upsell/GoGoPassMoments";
import {
  GoGoPassQuestBonusLine,
  GoGoPassQuestUpsellCard,
} from "@mobile/billing/upsell/GoGoPassUpsellRows";
import {
  EMPTY_GOGOPASS_QUEST_MOMENT,
  type GoGoPassQuestMoment,
} from "@mobile/billing/upsell/gogoPassUpsellModel";
import { isGoGoPassUpsellBuildEnabled } from "@mobile/billing/upsell/useGoGoPassUpsellAudience";
import { getMobileEnv } from "@mobile/config/env";
import { isDesignMixOn } from "@mobile/design/designMix";
import { QuestGuideHistoryPage, QuestGuidePage } from "@mobile/screens/guide/quest/QuestGuide";
import {
  getAccountShellFrameMetrics,
  mobileShellLayout,
  webQuestHistory,
  webQuestMyRank,
  webQuestTabs,
} from "@mobile/design/webDesignParity";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { haptics } from "@mobile/lib/haptics";
import {
  QUEST_HISTORY_ROUND_PERIOD_ID,
  formatQuestDaysLeft,
  questHistoryPeriodOptions,
} from "@mobile/quest/questHistoryPeriods";
import {
  questMediaHeight,
  resolveQuestMediaSources,
} from "@mobile/quest/questMedia";
import {
  useMyQuestPointSumMonths,
  useMyQuestRank,
  useQuestLeaderboard,
  useQuestWindow,
} from "@mobile/quest/questRankResource";
import { useQuestRouteRefreshActive } from "@mobile/quest/useQuestRouteRefreshActive";
import { useQuestPullToRefresh } from "@mobile/quest/useQuestPullToRefresh";
import type { QuestTaskRow } from "@mobile/quest/questTaskResource";
import { questMediaAspectRatio } from "@gogocash/contracts";

import { useMeasuredImageRatio } from "@mobile/quest/useMeasuredImageRatio";
import {
  mergeQuestTaskCatalogProgress,
  useQuestTaskCatalog,
  useQuestTaskRows,
} from "@mobile/quest/questTaskResource";
import {
  fireQuestTaskClicked,
  useLeaderboardViewedOnce,
  useQuestStartedOnce,
  useQuestTaskImpressions,
  type QuestTaskClickSurface,
} from "@mobile/quest/questTaskTelemetry";
import {
  QUEST_DAILY_RESET_TEMPLATE,
  deviceUtcOffsetMinutes,
  formatQuestDailyResetTime,
} from "@mobile/quest/questDailyReset";
import { HOME_TOP_BRANDS_HREF } from "@mobile/screens/home/homeSectionFocus";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import {
  QuestLeaderboardFeedback,
  QuestScoringNotice,
} from "@mobile/screens/customerQuest/QuestLeaderboardStates";
import { QuestMyRankCard } from "@mobile/screens/customerQuest/QuestMyRankCard";
import { QuestPlayerSummaryDialog } from "@mobile/screens/customerQuest/QuestPlayerSummaryDialog";
import {
  QuestRankRows,
  type QuestRankDisplayRow,
} from "@mobile/screens/customerQuest/QuestRankRows";
import {
  QuestTaskResourceState,
  TaskLogo,
  TaskPointsPill,
} from "@mobile/screens/customerQuest/QuestTaskRowParts";
import {
  QUEST_DESKTOP_COLUMN_GAP,
  QUEST_DESKTOP_PRIMARY_FLEX,
  QUEST_DESKTOP_RAIL_FLEX,
  fillTemplate,
  questActiveTabTint,
  sameQuestWindow,
  truncateQuestName,
  type QuestHistoryPlayerSummary,
} from "@mobile/screens/customerQuest/questScreenModel";
import { createQuestScreenStyles } from "@mobile/screens/customerQuest/questScreenStyles";

type QuestTabId = (typeof webQuestTabs)[number]["id"];

/**
 * Quest tab widths (owner rule, 2026-08-06).
 *
 * Three equal thirds gave "Task" (25pt of text) the same room as "How to score!"
 * (77pt), so the long labels clipped on narrow phones while Task sat half empty.
 * Instead: the selected tab and Task each keep their own content width, and the
 * one remaining tab absorbs the leftover — clipping only when there is not enough.
 *
 * Task is pinned by id, not by label, so translating or renaming it cannot silently
 * unpin the anchor.
 */
const QUEST_TASK_TAB_ID: QuestTabId = "tasks";

const questTabGlyphById: Record<QuestTabId, IconComponent> = {
  "how-to-win": CircleHelpIcon,
  leaderboard: TrophyIcon,
  tasks: ClipboardTextIcon,
};

const QUEST_TAB_ICON_SIZE = 15;

/**
 * The selected tab and Task are deliberately unshrinkable, so at very large OS text
 * sizes they would push the third tab off-screen and out of reach. This app sets no
 * font-scaling policy anywhere, so the cap has to live here: 1.6x is the largest
 * multiplier that still fits "How to score!" + "Task" on a 320pt phone while leaving
 * the third tab wide enough to tap.
 */
const QUEST_TAB_MAX_FONT_SCALE = 1.6;

export function CustomerQuestScreen({
  history = false,
  questId,
}: {
  history?: boolean;
  /**
   * Which quest this page is showing.
   *
   * Absent keeps the page asking for "the quest that is open", which the server
   * pins to GoGoQuest — the behaviour every existing entry point wants. The
   * quest chooser opens a NAMED quest, and without this the page would render
   * the monthly campaign's window, tasks and board under whichever card was
   * tapped, convincingly and wrongly.
   */
  questId?: string;
}) {
  const liveRefreshActive = useQuestRouteRefreshActive();
  const { width } = useWindowDimensions();
  // Design guide (owner approved, 2026-10-08): on a phone, Quest is the drawn page.
  if (width < mobileShellLayout.desktopBreakpoint && isDesignMixOn("guideQuest")) {
    return (
      <QuestGuideScreen
        history={history}
        liveRefreshActive={liveRefreshActive}
        questId={questId}
      />
    );
  }
  if (history) {
    return <CustomerQuestHistoryScreen />;
  }
  return (
    <CustomerQuestMainScreen
      liveRefreshActive={liveRefreshActive}
      questId={questId}
    />
  );
}

function QuestGuideScreen({
  history,
  liveRefreshActive,
  questId,
}: {
  history: boolean;
  liveRefreshActive: boolean;
  questId?: string;
}) {
  const tc = useCopy();
  const { onRefresh } = useQuestPullToRefresh();
  return (
    <AccountPageShell
      activeRouteId="quest"
      contentEdgeToEdge
      onRefresh={onRefresh}
      showTitle={false}
      title={history ? tc("GoGoQuest history") : tc("Quest")}
    >
      {history ? (
        <QuestGuideHistoryPage />
      ) : (
        <QuestGuidePage liveRefreshActive={liveRefreshActive} questId={questId} />
      )}
    </AccountPageShell>
  );
}

function CustomerQuestHistoryScreen() {
  const tc = useCopy();
  const router = useRouter();

  /*
   * Back goes to QUEST, not Profile.
   *
   * The frame's default link is /profile, which is right for the five pages reached from
   * the Profile menu. This one is reached from the "History" link on the Quest page, so
   * /profile would drop the member somewhere they were never standing.
   *
   * `router.back()` first so it returns to wherever they actually came from; the replace
   * is the fallback for a deep link or a refresh straight onto this URL, where there is
   * no history to go back to. Same shape the money pages use.
   */
  const goBackToQuest = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/quest");
  }, [router]);

  return (
    /*
     * The locked sub-page layout (founder call 2026-08-14). This page had no frame at all
     * — no sheet, and no title, because the shell's quest branch renders none: the `title`
     * it was handed had never appeared on screen. Worse, it had no way back, so a member
     * who tapped "History" could only leave through the bottom nav.
     *
     * `activeRouteId` is explicit because the frame defaults to "profile", and this page
     * belongs to the Quest tab.
     */
    <ProfileSubPageFrame
      // Matches the shell branch below. /quest and /quest/history are the same
      // screen; they had different tablet widths only because the frame could
      // not carry this through.
      tabletContentMode="fluid"
      activeRouteId="quest"
      onBackPress={goBackToQuest}
      title={tc("GoGoQuest History")}
    >
      <QuestHistoryView />
    </ProfileSubPageFrame>
  );
}

function CustomerQuestMainScreen({
  liveRefreshActive,
  questId,
}: {
  liveRefreshActive: boolean;
  questId?: string;
}) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { locale } = useLocale();
  const [activeTab, setActiveTab] = useState<QuestTabId>("how-to-win");
  // Focus-visible ring inside the product palette (carried over from the
  // shared-tabs a11y fix): RN Web otherwise paints the browser/OS accent.
  const [focusedTab, setFocusedTab] = useState<QuestTabId | null>(null);
  const { onRefresh: refreshQuest } = useQuestPullToRefresh();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  // Same content frame as homepage / navbar (1440 cap + responsive side gutters).
  const frameMetrics = getAccountShellFrameMetrics(width, {
    alignToNavbarShell: isDesktop,
    tabletFluid: true,
  });
  const contentWidth = Math.max(
    0,
    Math.min(width, frameMetrics.maxWidth) - frameMetrics.paddingHorizontal * 2,
  );
  const heroHeight = contentWidth / questMediaAspectRatio("hero");
  // Equal columns with a fixed 96px gutter (prod reference layout).
  const desktopSplitInner = Math.max(
    contentWidth - QUEST_DESKTOP_COLUMN_GAP,
    0,
  );
  const columnWidth = isDesktop
    ? (desktopSplitInner * QUEST_DESKTOP_RAIL_FLEX) /
      (QUEST_DESKTOP_PRIMARY_FLEX + QUEST_DESKTOP_RAIL_FLEX)
    : contentWidth;
  // Live quest window carries admin Banner / Sub banner URLs; fixtures stay as
  // fallbacks when the window is missing or a role has no upload yet.
  const { window: questWindow } = useQuestWindow({
    active: liveRefreshActive,
    questId,
  });
  const apiUrl = useMemo(() => getMobileEnv().apiUrl, []);
  const questMedia = useMemo(
    () =>
      resolveQuestMediaSources(
        questWindow,
        locale,
        {
          hero: questBannerImage,
          howToEarn: questHowToEarnImage,
          promo: questPromoImage,
        },
        apiUrl,
      ),
    [apiUrl, locale, questWindow],
  );

  /**
   * The how-to-earn card sizes to its own artwork, not to the 1216×930 slot
   * spec. It was the last surface still cropping to the registry box with
   * `resizeMode="cover"`, which silently trimmed any upload drawn taller —
   * the exact fault the promo card was already fixed for.
   *
   * The registry ratio stays as the pre-measurement fallback so the card holds
   * its designed shape instead of collapsing to zero and jumping.
   */
  const howToEarnRatio = useMeasuredImageRatio(questMedia.howToEarn);
  const howToEarnHeight = questMediaHeight(
    columnWidth,
    howToEarnRatio,
    questMediaAspectRatio("howToEarn"),
  );

  return (
    <AccountPageShell
      activeRouteId="quest"
      onRefresh={refreshQuest}
      tabletContentMode="fluid"
      title={tc("Quest")}
    >
      {/* 1. Quest banner — fills the page content width (homepage gutters). */}
      <Image
        alt={tc("GoGoQuest bonus banner")}
        resizeMode="contain"
        source={questMedia.hero}
        style={[styles.heroBanner, { height: heroHeight }]}
      />
      {/* Desktop already shows Tasks + Leaderboard in one two-column layout, so
          the mobile tab strip is redundant and hidden there. */}
      {isDesktop ? null : (
        <View accessibilityRole="tablist" style={styles.tabStrip}>
          {webQuestTabs.map((tab) => {
            const active = activeTab === tab.id;
            // The selected tab and Task keep their full label. Whatever width they
            // leave goes to the third tab, which is the only one allowed to clip.
            const keepsFullLabel = active || tab.id === QUEST_TASK_TAB_ID;
            const TabGlyph = questTabGlyphById[tab.id];
            return (
              <MotionPressable
                // Spoken in full even when the label is visually clipped.
                accessibilityLabel={tc(tab.label)}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                // accessibilityState alone leaves aria-selected unset on web, so a
                // screen reader cannot tell which tab is current. Verified null on
                // all three before adding this; same gap we hit with aria-checked.
                aria-selected={active}
                hoverLift={false}
                key={tab.id}
                onBlur={() =>
                  setFocusedTab((current) =>
                    current === tab.id ? null : current,
                  )
                }
                onFocus={() => setFocusedTab(tab.id)}
                onPress={() => {
                  haptics.impact();
                  setActiveTab(tab.id);
                }}
                pressScale={0.98}
                style={[
                  styles.tabButton,
                  keepsFullLabel
                    ? styles.tabSegmentKeepsLabel
                    : styles.tabSegmentAbsorbs,
                  active ? styles.tabButtonActive : null,
                  focusedTab === tab.id ? styles.tabButtonFocused : null,
                ]}
              >
                <TabGlyph
                  color={active ? questActiveTabTint(colors) : colors.muted}
                  size={QUEST_TAB_ICON_SIZE}
                />
                <Text
                  ellipsizeMode="tail"
                  maxFontSizeMultiplier={QUEST_TAB_MAX_FONT_SCALE}
                  numberOfLines={1}
                  style={[styles.tabText, active ? styles.tabTextActive : null]}
                >
                  {tc(tab.label)}
                </Text>
              </MotionPressable>
            );
          })}
        </View>
      )}
      {isDesktop ? (
        // 2. Equal columns @ 96px gap: sub banner + tasks | tips + leaderboard.
        <View style={[styles.questGrid, styles.questGridDesktop]}>
          <View style={[styles.questColumn, styles.questColumnPrimary]}>
            <Image
              alt={tc("GoGoQuest how to earn illustration")}
              // Once the height follows the artwork these are equivalent;
              // before the measurement lands, `contain` shows the whole
              // picture where `cover` would trim it to a shape it does
              // not have.
              resizeMode="contain"
              source={questMedia.howToEarn}
              style={[styles.howToEarnImage, { height: howToEarnHeight }]}
            />
            <QuestTaskPanel questId={questId} />
          </View>
          <View style={[styles.questColumn, styles.questColumnRail]}>
            <QuestLeaderboardPanel
              liveRefreshActive={liveRefreshActive}
              mediaColumnWidth={columnWidth}
              promoSource={questMedia.promo}
              questId={questId}
              scrollable
            />
          </View>
        </View>
      ) : (
        // Mobile: single-column tabs — How to score (sub) | Task | Leaderboard
        // (tips + My Rank + player list). Mirrors the desktop column split.
        <View style={styles.questGrid}>
          {activeTab === "how-to-win" ? (
            <View style={styles.questColumn}>
              <Image
                alt={tc("GoGoQuest how to earn illustration")}
                // Once the height follows the artwork these are equivalent;
                // before the measurement lands, `contain` shows the whole
                // picture where `cover` would trim it to a shape it does
                // not have.
                resizeMode="contain"
                source={questMedia.howToEarn}
                style={[styles.howToEarnImage, { height: howToEarnHeight }]}
              />
            </View>
          ) : null}
          {activeTab === "tasks" ? (
            <View style={styles.questColumn}>
              <QuestTaskPanel questId={questId} />
            </View>
          ) : null}
          {activeTab === "leaderboard" ? (
            <QuestLeaderboardPanel
              liveRefreshActive={liveRefreshActive}
              mediaColumnWidth={contentWidth}
              promoSource={questMedia.promo}
              questId={questId}
              scrollable
            />
          ) : null}
        </View>
      )}
      <SponsoredMissionsSection />
      <ExploreOtherShopsSection contentWidth={contentWidth} />
    </AccountPageShell>
  );
}

// The public catalog owns task identity and presentation. Authenticated progress is merged onto
// those definitions by quest_id + task_key, so a signed-in shopper sees the same rows with live
// progress instead of a second, potentially duplicated task list.
function QuestTaskPanel({ questId }: { questId?: string }) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const catalog = useQuestTaskCatalog(questId);
  const progress = useQuestTaskRows();
  const rows = mergeQuestTaskCatalogProgress(catalog.rows, progress.rows);
  const catalogReady = catalog.status === "ready";
  const surface: QuestTaskClickSurface =
    width >= mobileShellLayout.desktopBreakpoint
      ? "quest_tasks_desktop"
      : "quest_tasks";

  const requestIdentity = useQuestTaskImpressions(rows, catalogReady);
  useQuestStartedOnce(catalog.questId, "quest_tasks");

  // Quest days are enum-locked to Asia/Bangkok, so off UTC+7 the rollover is not
  // local midnight — PH (UTC+8) resets at 01:00. #1898 states the real local time
  // rather than refactoring the enum; null means the offset was unreadable, and we
  // render nothing instead of inventing a reset time.
  const dailyResetTime = formatQuestDailyResetTime(deviceUtcOffsetMinutes());

  // GoGoPass Quest moment (slice B4): a member's real bonus on each completed
  // task, and at most one prospect row under the completed award it describes.
  const renderTaskRows = (moment: GoGoPassQuestMoment) =>
    rows.map((task, index) => (
      <Fragment key={task.key}>
        <QuestTaskListRow
          gogopassBonusPoints={moment.bonusByKey.get(task.key)}
          index={index}
          requestIdentity={requestIdentity}
          surface={surface}
          task={task}
        />
        {moment.prospect?.taskKey === task.key ? (
          <GoGoPassQuestUpsellCard prospect={moment.prospect} />
        ) : null}
      </Fragment>
    ));

  return (
    <View style={styles.taskPanel}>
      <Text style={styles.taskTitle}>{tc("Let’s Get the Tasks Done!")}</Text>
      {dailyResetTime ? (
        <Text style={styles.taskResetNote}>
          {fillTemplate(tc(QUEST_DAILY_RESET_TEMPLATE), {
            time: dailyResetTime,
          })}
        </Text>
      ) : null}

      <QuestTaskResourceState
        kind="catalog"
        onRetry={catalog.retry}
        status={catalog.status}
      />
      {isGoGoPassUpsellBuildEnabled() ? (
        <GoGoPassQuestMoments rows={rows}>{renderTaskRows}</GoGoPassQuestMoments>
      ) : (
        renderTaskRows(EMPTY_GOGOPASS_QUEST_MOMENT)
      )}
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

function QuestTaskListRow({
  gogopassBonusPoints,
  task,
  index,
  requestIdentity,
  surface,
}: {
  /** The GoGoPass bonus the server awarded on this task, when proven. */
  gogopassBonusPoints?: number;
  task: QuestTaskRow;
  index: number;
  requestIdentity: MobileSessionIdentity | null;
  surface: QuestTaskClickSurface;
}) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();
  const loginState = useLoginState();
  const content = (
    <>
      <TaskLogo task={task} />
      <View style={styles.taskCopy}>
        <Text numberOfLines={2} style={styles.taskName}>
          {tc(task.title)}
        </Text>
        {task.progressLabel ? (
          // Two lines: a split referral task appends "half on sign-up, half
          // when they buy", which is the part worth reading and was the part
          // being clipped at one line.
          <Text numberOfLines={2} style={styles.taskProgress}>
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
        {gogopassBonusPoints ? (
          <GoGoPassQuestBonusLine points={gogopassBonusPoints} />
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
      <Link
        asChild
        href={task.href as never}
        onPress={() => {
          // Fire-and-forget: never await before navigation; never throw.
          void fireQuestTaskClicked(
            task,
            index,
            surface,
            loginState,
            requestIdentity,
          );
        }}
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

function QuestLeaderboardPanel({
  liveRefreshActive,
  mediaColumnWidth,
  // Admin Sub banner (or fixture fallback) resolved by the parent screen.
  promoSource = questPromoImage,
  questId,
  // Keep the header sticky and scroll the rank list (~20 participants, ~10 visible).
  scrollable = false,
}: {
  liveRefreshActive: boolean;
  mediaColumnWidth: number;
  promoSource?: ImageSourcePropType;
  questId?: string;
  scrollable?: boolean;
}) {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();
  // Real quest data from the shared /point/* API. In non-backend (design/preview) builds
  // these fall back to the designed fixtures; on a backend error the leaderboard shows an
  // honest empty state and My Rank shows zeros rather than fabricated numbers.
  const { window: questWindow } = useQuestWindow({ questId });
  const myRank = useMyQuestRank(questWindow, {
    active: liveRefreshActive,
    questId,
    scoring: questWindow?.scoring,
  });
  const scoring = questWindow?.scoring ?? myRank.scoring;
  const leaderboard = useQuestLeaderboard(questWindow, {
    active: liveRefreshActive,
    questId,
    scoring,
  });
  const leaderboardPeriod =
    questWindow != null
      ? `${questWindow.startPath}/${questWindow.endPath}`
      : null;
  // Wait until My Rank has settled so user_rank_band is not stuck on the loading "-".
  const rankSettled =
    myRank.status === "ready" ||
    myRank.status === "signed-out" ||
    myRank.status === "fixtures" ||
    myRank.status === "error";
  useLeaderboardViewedOnce(
    rankSettled ? leaderboardPeriod : null,
    myRank.data.rankValue ?? "-",
  );
  const rows = leaderboard.rows;
  const rankList =
    rows.length > 0 ? <QuestRankRows rows={rows} variant="compact" /> : null;
  /**
   * The sub banner sizes to its own artwork, not to the 484×320 slot spec.
   * Bundled fixtures resolve synchronously; a remote upload needs a round trip,
   * so until it answers (and if it never does) the registry ratio holds the
   * card at its designed shape rather than collapsing to nothing.
   */
  const promoRatio = useMeasuredImageRatio(promoSource);
  const promoHeight = questMediaHeight(
    mediaColumnWidth,
    promoRatio,
    questMediaAspectRatio("promo"),
  );
  const retryLiveScore = () => {
    void Promise.all([leaderboard.retry(), myRank.retry()]);
  };
  return (
    <View style={styles.leaderboardPanel}>
      <Link asChild href={HOME_TOP_BRANDS_HREF as never}>
        <MotionPressable
          accessibilityLabel={tc("Shop Top Brands")}
          accessibilityRole="link"
          pressScale={0.98}
        >
          <Image
            alt={tc("GoGoQuest leaderboard tips illustration")}
            // Once the height follows the artwork these are equivalent; before
            // the measurement lands, `contain` shows the whole picture where
            // `cover` would trim it to a shape it does not have.
            resizeMode="contain"
            source={promoSource}
            style={[styles.promoImage, { height: promoHeight }]}
          />
        </MotionPressable>
      </Link>
      <QuestScoringNotice scoring={scoring} />
      <QuestMyRankCard
        data={{ ...webQuestMyRank, ...myRank.data }}
        // The rows the target line is measured against. Same fetch the board below uses,
        // so the two can never disagree about who holds the place above.
        leaderboard={rows}
        status={myRank.status}
      />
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
              <Text numberOfLines={1} style={styles.historyLink}>
                {tc("History")}
              </Text>
            </MotionPressable>
          </Link>
        </View>
        <QuestLeaderboardFeedback
          hasRows={rows.length > 0}
          onRetry={retryLiveScore}
          refreshing={leaderboard.refreshing || myRank.refreshing}
          status={leaderboard.status}
          updateDelayed={leaderboard.updateDelayed || myRank.updateDelayed}
        />
        {rankList && scrollable ? (
          <ScrollView
            nestedScrollEnabled
            showsVerticalScrollIndicator
            style={styles.rankListScroll}
          >
            {rankList}
          </ScrollView>
        ) : rankList ? (
          rankList
        ) : null}
      </View>
    </View>
  );
}

// Web parity: the history leaderboard table lists only the top 10 ranks.
const QUEST_HISTORY_RANK_ROW_LIMIT = 10;

// "How shoppers rank" leaderboard: section + period picker + ranking table + my-rank.
//
// The SELECTED PERIOD IS AUTHORITATIVE. Each option carries the concrete window that
// /point/check-points and /point/my-quest-list are queried with. A period with no rows
// renders an explicit empty state — never another period's data, never fabricated ranks.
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
  const selectedIsCurrentRound = sameQuestWindow(
    selectedPeriod.window,
    roundWindow,
  );
  const currentScoring = selectedIsCurrentRound ? roundWindow?.scoring : null;
  const myRank = useMyQuestRank(selectedPeriod.window, {
    scoring: currentScoring,
  });
  const scoring = currentScoring ?? myRank.scoring;
  const leaderboard = useQuestLeaderboard(selectedPeriod.window, {
    scoring,
  });
  const [viewPlayer, setViewPlayer] =
    useState<QuestHistoryPlayerSummary | null>(null);

  // Mapper already privacy-shortens usernames; do not invent alternate ranks here.
  const rankRows: QuestRankDisplayRow[] = leaderboard.rows.slice(
    0,
    QUEST_HISTORY_RANK_ROW_LIMIT,
  );
  const myRankData = { ...webQuestMyRank, ...myRank.data };
  const retryLiveScore = () => {
    void Promise.all([leaderboard.retry(), myRank.retry()]);
  };

  /*
   * #1417 — the days-left badge is the one piece of "This quest round" that was
   * not already on screen twice, so it moves here with the section rather than
   * being deleted alongside it. Derived from this component's own round window,
   * so the badge cannot drift from the period the picker is showing.
   */
  const roundDaysLeft = roundWindow
    ? formatQuestDaysLeft(roundWindow.endPath, new Date())
    : null;

  return (
    <View style={styles.historySection}>
      <View style={styles.historyLeaderboardHeading}>
        <Text style={styles.historySectionTitle}>
          {tc("How shoppers rank")}
        </Text>
        {roundDaysLeft ? (
          <View style={styles.historyDaysLeftBadge}>
            <Text style={styles.historyDaysLeftText}>{tc(roundDaysLeft)}</Text>
          </View>
        ) : null}
      </View>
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
      {selectedIsCurrentRound ? <QuestScoringNotice scoring={scoring} /> : null}
      <QuestMyRankCard
        data={myRankData}
        // The FULL board, not `rankRows` — that is sliced to the top ten for the table, and
        // measuring against it would silently drop the target line for anyone in 12th.
        leaderboard={leaderboard.rows}
        status={myRank.status}
      />
      <View style={styles.leaderboardCard}>
        <QuestLeaderboardFeedback
          emptyMessage="No ranking recorded for this period."
          hasRows={rankRows.length > 0}
          onRetry={retryLiveScore}
          refreshing={leaderboard.refreshing || myRank.refreshing}
          status={leaderboard.status}
          updateDelayed={leaderboard.updateDelayed || myRank.updateDelayed}
        />
        {rankRows.length > 0 ? (
          <QuestRankRows
            onView={(index) =>
              setViewPlayer({
                name: truncateQuestName(rankRows[index].name),
                points: rankRows[index].points,
                rank: index + 1,
              })
            }
            rows={rankRows}
            variant="stacked"
          />
        ) : null}
      </View>
      <QuestPlayerSummaryDialog
        onClose={() => setViewPlayer(null)}
        player={viewPlayer}
      />
    </View>
  );
}

function QuestHistoryView() {
  const styles = useThemedStyles(createQuestScreenStyles);
  const tc = useCopy();
  const emptyNudge = useUiFlag(
    "quest-history-empty-state-v1",
    false,
    [false, true],
  );
  /*
   * #1417 — the round window, my-rank and their derived period/score/days-left
   * strings all belonged to the deleted "This quest round" section. Every one of
   * them is still on screen, but read from QuestHistoryLeaderboard's own window
   * so there is a single source for the round rather than two components
   * fetching it and formatting it independently.
   */
  const monthly = useMyQuestPointSumMonths();
  const monthlyRows = monthly.rows;
  const monthlyMax = Math.max(0, ...monthlyRows.map((row) => row.points));
  const showMonthlyBars =
    monthly.status === "ready" &&
    monthlyRows.some((row) => row.points > 0) &&
    monthlyMax > 0;
  // #1864 — the multiplexed one-liner became per-status shared route states
  // below: loading announces itself, an error is an error, signed-out asks for
  // a sign-in, and only a settled empty gets the honest empty copy.
  const emptyQuestAction = emptyNudge
    ? {
        href: "/quest",
        label: tc(webQuestHistory.emptyNudgeCta),
      }
    : undefined;

  return (
    /*
     * A fragment, not a wrapper View: the frame spaces ITS children by the locked 24,
     * so one View around both sections would swallow that gap and have to restate it.
     * This page used to do exactly that, at 32.
     */
    <>
      {/* #1345 — the green `historyHero` (kicker + title + intro + "Plan your
          next round" card with Quest/Brands CTAs) used to sit here. The copy was
          accurate but it turned a quick status screen into an instruction page
          and pushed "This quest round" — the thing users actually come for —
          well below the fold. Removed rather than shrunk: the quest hub already
          carries the explainer, so this was a second telling of it.

          The two CTAs it held are not lost: /quest is the bottom-nav Quest tab
          and /brand is reachable from home. */}

      {/* #1417 — "How shoppers rank" leads. The section above it used to be
          "This quest round", which restated the period and score the leaderboard
          already shows for its own round option; ranking is what members open
          this view for. */}
      <QuestHistoryLeaderboard />

      {/* Your points by month — GET /point/get-my-point-sum-all-month */}
      <View style={styles.historySection}>
        <Text style={styles.historySectionTitle}>
          {tc(webQuestHistory.monthlySection)}
        </Text>
        <Text style={styles.historySectionHint}>
          {tc(webQuestHistory.monthlySectionHint)}
        </Text>
        {showMonthlyBars ? (
          <View style={styles.historyMonthlyCard}>
            {monthlyRows.map((row) => (
              <View key={row.key} style={styles.historyMonthlyRow}>
                <Text numberOfLines={1} style={styles.historyMonthlyLabel}>
                  {row.label}
                </Text>
                <View style={styles.historyMonthlyBarTrack}>
                  <View
                    style={[
                      styles.historyMonthlyBarFill,
                      {
                        width: `${Math.round((row.points / monthlyMax) * 100)}%`,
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
        ) : monthly.status === "loading" ? (
          /* Loading/error lean on the variant's own catalog-backed copy: the old
             section-specific one-liners ("Loading your monthly points…", "We
             could not load your monthly points.") were assembled in a variable,
             which hid them from the tc()-coverage gate — they had no Thai and
             quietly rendered English to Thai members. The shared defaults are
             translated; restoring sharper section copy needs catalog keys first
             (flagged in #1864's handoff). */
          <CustomerRouteState
            embedded
            loadingPresentation="status"
            testID="quest-monthly-loading"
            variant="loading"
          />
        ) : monthly.status === "error" ? (
          <CustomerRouteState
            embedded
            testID="quest-monthly-error"
            variant="error"
          />
        ) : monthly.status === "signed-out" ? (
          <CustomerRouteState
            body={tc(webQuestHistory.signInHint)}
            embedded
            testID="quest-monthly-signed-out"
            variant="unauthenticated"
          />
        ) : (
          <CustomerRouteState
            action={emptyQuestAction}
            body={tc(
              emptyNudge
                ? webQuestHistory.emptyMonthlyNudge
                : webQuestHistory.emptyMonthly,
            )}
            embedded
            reason="zero"
            testID="quest-monthly-empty"
            variant="empty"
          />
        )}
      </View>

      {/* Bonuses — no closed-quest rewards endpoint yet; stay honest. */}
      <View style={styles.historySection}>
        <Text style={styles.historySectionTitle}>
          {tc(webQuestHistory.rewardsSection)}
        </Text>
        <Text style={styles.historySectionHint}>
          {tc(webQuestHistory.rewardsSectionHint)}
        </Text>
        <CustomerRouteState
          action={emptyQuestAction}
          body={tc(
            emptyNudge
              ? webQuestHistory.emptyRewardsNudge
              : webQuestHistory.emptyRewards,
          )}
          embedded
          reason="zero"
          testID="quest-rewards-empty"
          variant="empty"
        />
      </View>
    </>
  );
}
