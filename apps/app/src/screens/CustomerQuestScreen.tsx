import { Link, useRouter } from "expo-router";
import {
  ChevronRight as ChevronRightIcon,
  CircleHelp as CircleHelpIcon,
  ClipboardText as ClipboardTextIcon,
  DeviceMobile as DeviceMobileIcon,
  MousePointerClick as MousePointerClickIcon,
  Plane as PlaneIcon,
  Sparkles as SparklesIcon,
  Storefront as StorefrontIcon,
  Trophy as TrophyIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import type { IconComponent } from "@mobile/theme/icons";
import { Fragment, useCallback, useMemo, useState } from "react";
import {
  Image,
  type ImageSourcePropType,
  Modal,
  ScrollView,
  StyleSheet,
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
import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { BrandLogoTile } from "@mobile/components/BrandLogoTile";
import { MotionPressable } from "@mobile/components/MotionPressable";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { QuestCoinIcon } from "@mobile/components/QuestCoinIcon";
import { Skeleton } from "@mobile/components/Skeleton";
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
import type {
  QuestResourceStatus,
  QuestScoring,
  QuestWindow,
} from "@mobile/quest/questRankResource";
import {
  resolveQuestRankProgress,
  type QuestLeaderboardRow,
} from "@mobile/quest/questRankMapper";
import { useQuestRouteRefreshActive } from "@mobile/quest/useQuestRouteRefreshActive";
import { useQuestPullToRefresh } from "@mobile/quest/useQuestPullToRefresh";
import type {
  QuestTaskResourceStatus,
  QuestTaskRow,
} from "@mobile/quest/questTaskResource";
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
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";

type QuestTabId = (typeof webQuestTabs)[number]["id"];

// Desktop quest: equal-width columns (sub+tasks | tips+leaderboard) with a 96px gap.
const QUEST_DESKTOP_PRIMARY_FLEX = 1;
const QUEST_DESKTOP_RAIL_FLEX = 1;
const QUEST_DESKTOP_COLUMN_GAP = 96;
// Scroll viewport shows ~10 rank rows; the list itself targets ~20 participants.
const QUEST_LEADERBOARD_SCROLL_VISIBLE_ROWS = 10;
const QUEST_LEADERBOARD_ROW_MIN_HEIGHT = 72;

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
 * Concentric corners: the track's radius is the segment's radius plus the track
 * padding, so both curves stay parallel instead of one reading tighter.
 */
const QUEST_TAB_TRACK_PADDING = 4;

/**
 * The selected tab and Task are deliberately unshrinkable, so at very large OS text
 * sizes they would push the third tab off-screen and out of reach. This app sets no
 * font-scaling policy anywhere, so the cap has to live here: 1.6x is the largest
 * multiplier that still fits "How to score!" + "Task" on a 320pt phone while leaving
 * the third tab wide enough to tap.
 */
const QUEST_TAB_MAX_FONT_SCALE = 1.6;

/**
 * Tint for the selected tab's label AND its icon. One function so the two cannot
 * drift — the icon takes it as a prop, the label through `tabTextActive`.
 *
 * Per-theme because primaryDark measures only 2.94:1 on the light card, under the
 * 4.5:1 that 12px text needs; accent takes light mode to 7.8:1 and dark was already
 * at 9.2:1.
 */
function questActiveTabTint(colors: ThemeColors): string {
  return pickThemed(colors, colors.accent, colors.primaryDark);
}

function sameQuestWindow(
  left: QuestWindow | null,
  right: QuestWindow | null,
): boolean {
  return Boolean(
    left &&
    right &&
    left.startPath === right.startPath &&
    left.endPath === right.endPath,
  );
}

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

function TaskPointsPill({ points }: { points: string }) {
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
function QuestMyRankCard({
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

function QuestScoringNotice({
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

function QuestLeaderboardFeedback({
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

// Web parity: the history leaderboard table lists only the top 10 ranks.
const QUEST_HISTORY_RANK_ROW_LIMIT = 10;

// What the "View" dialog shows: the already-rendered row values plus its rank.
type QuestHistoryPlayerSummary = {
  name: string;
  points: string;
  rank: number;
};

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
function QuestRankRows({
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

function createQuestScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    historySection: {
      gap: spacing.sm,
    },
    historySectionTitle: sectionHeaderStyle(colors),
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
    // #1417 — title and the round's days-left badge share a row now that this is
    // the leading section.
    historyLeaderboardHeading: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
      justifyContent: "space-between",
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
      fontSize: 13,
      fontWeight: "600",
    },
    historyScoreValue: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 34,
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
      fontSize: 15,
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
      fontSize: 15,
      fontWeight: "600",
      textAlign: "right",
      width: 64,
    },
    // #1864 — the bonuses card became the shared CustomerRouteState empty state.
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
      fontSize: 15,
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
      fontSize: 13,
      fontWeight: "700",
    },
    historyRewardDesc: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
    },
    historyRewardDate: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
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
      fontSize: 15,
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
      fontSize: 15,
      lineHeight: 20,
    },
    historyInsightStrip: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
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
      fontSize: 15,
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
    /**
     * Selected chip. Founder call 2026-08-14: a WHITE label.
     *
     * Superseded 2026-09-12: ONE brand green for every button. The chip briefly used a
     * per-theme split — `accent` on light where white reads 7.91:1, near-black on dark
     * where no green carries white — and the owner replaced it with the brand token in
     * both themes, so the chip matches every other button rather than being more readable
     * than them.
     *
     * THE COST: white on #00CC99 is 2.08:1, under the 4.5:1 bar for this 13pt semibold
     * label. Recorded as a measured fact in `quest-period-chip-contrast`.
     */
    historyChipActive: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    historyChipText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    historyChipTextActive: {
      color: colors.onPrimary,
    },
    historyPickerSelected: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
    },
    // #1864 — the empty/loading/error lines moved to the shared CustomerRouteState.
    heroBanner: {
      // Explicit height is required: RN Image otherwise takes the bitmap's
      // intrinsic height (the bundled banner is 675px tall). contain so an
      // admin upload that misses 1200x675 is not cover-cropped.
      backgroundColor: colors.card,
      borderRadius: radii.lg,
      overflow: "hidden",
      width: "100%",
    },
    // The segmented track (owner-approved 2026-08-06). The active fill is
    // 1.04:1 against the track in both themes, so the fill alone is invisible
    // and the mint label would be carrying the state by colour alone. No two
    // surfaces in the dark palette reach 3:1 against each other, so a
    // perceivable boundary has to come from a border.
    tabStrip: {
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: radii.sm + QUEST_TAB_TRACK_PADDING,
      borderWidth: 1,
      flexDirection: "row",
      gap: QUEST_TAB_TRACK_PADDING,
      padding: QUEST_TAB_TRACK_PADDING,
    },
    tabButton: {
      alignItems: "center",
      borderRadius: radii.sm,
      // Every segment carries the border so only its COLOUR changes on selection.
      // Adding the border on activation instead would move the label by 1px.
      borderColor: "transparent",
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.xs,
      justifyContent: "center",
      // The pressable IS the segment, so 44 has to live here rather than on the
      // track — the track's own padding is not tappable.
      minHeight: 44,
      // RN Web inherits the browser/OS accent for its default outline. Keep
      // focus inside the product palette through tabButtonFocused below.
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingHorizontal: spacing.sm,
    },
    tabButtonActive: {
      backgroundColor: colors.card,
      /**
       * The fill is 1.04:1 against the track in BOTH themes (#1A1F1D on #161B19,
       * #FFFFFF on #FAFAFA), so this border is what actually makes the selection
       * perceptible. Per-theme because one green cannot serve both: mint reaches
       * 8.4:1 on the dark track but only 2.0:1 on the near-white one, under the 3:1
       * a UI boundary needs. accentSoft gets light mode to 4.9:1.
       */
      borderColor: pickThemed(colors, colors.accentSoft, colors.primary),
    },
    // Keyboard focus ring, kept from the shared-tabs a11y fix.
    tabButtonFocused: {
      borderColor: colors.primary,
    },
    /**
     * The selected tab and Task.
     *
     * flexShrink 0 is the guarantee: it makes clipping these two impossible rather
     * than merely unlikely. flexGrow 1 is the balance — surplus space is split
     * evenly across all three segments instead of piling onto the one that can
     * absorb it, which otherwise left a 235pt tab holding an 87pt label.
     *
     * Growing does not reintroduce the equal-thirds bug it replaced: flexBasis
     * stays auto, so each segment starts at its own content width and only the
     * LEFTOVER is shared. Labels are the same weight in both states, so the content
     * widths — and therefore every segment's final width — do not change when the
     * selection moves. Task measures the same whichever tab is open.
     */
    tabSegmentKeepsLabel: {
      flexGrow: 1,
      flexShrink: 0,
    },
    /**
     * The remaining tab: grows on equal terms when there is room, and is the only
     * one that gives width back when there is not. minWidth 0 is required —
     * without it a flex child refuses to shrink below its own content, so the row
     * would grow wider than the track instead of the label truncating.
     */
    tabSegmentAbsorbs: {
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
    },
    // Normal weight — the fill + colour already mark the active tab
    // (design feedback 2026-07-10).
    tabText: {
      color: colors.muted,
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "400",
      textAlign: "center",
    },
    tabTextActive: {
      color: questActiveTabTint(colors),
    },
    questGrid: {
      gap: spacing.lg,
    },
    questGridDesktop: {
      flexDirection: "row",
      gap: QUEST_DESKTOP_COLUMN_GAP,
    },
    questColumn: {
      gap: spacing.md,
      minWidth: 0,
    },
    questColumnPrimary: {
      flexGrow: QUEST_DESKTOP_PRIMARY_FLEX,
      flexShrink: 1,
      flexBasis: 0,
    },
    questColumnRail: {
      flexGrow: QUEST_DESKTOP_RAIL_FLEX,
      flexShrink: 1,
      flexBasis: 0,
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
    questScoringNotice: {
      backgroundColor: pickThemed(colors, "#F1FFFC", colors.primarySoft),
      borderColor: colors.primary,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.xs,
      padding: spacing.md,
    },
    questScoringTitle: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "700",
    },
    questScoringBody: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: typography.captionLineHeight,
    },
    questResourceState: {
      alignItems: "center",
      gap: spacing.sm,
      paddingVertical: spacing.md,
    },
    questResourceMessage: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: typography.captionLineHeight,
      textAlign: "center",
    },
    questRetryButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    questRetryText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: "600",
    },
    questLeaderboardLoading: {
      gap: spacing.sm,
      paddingVertical: spacing.sm,
    },
    questLeaderboardLoadingRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.md,
      minHeight: QUEST_LEADERBOARD_ROW_MIN_HEIGHT,
    },
    // Task rows share the leaderboard rank-row size pattern (avatar/name/points).
    taskPanel: {
      gap: 0,
      paddingTop: spacing.md,
    },
    // Quest task list typography ladder (#1336). Header > task title > points
    // pill, enforced by a strict-ordering test — all three were flat 18pt, so
    // the repeated dark task rows out-shouted the single accent-coloured
    // header and the list read as having no hierarchy at all.
    taskTitle: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: "600",
      lineHeight: 28,
      marginBottom: spacing.sm,
    },
    // Sits under the task header at label size so the #1336 ladder
    // (header > task title > points pill) is untouched.
    taskResetNote: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.label,
      lineHeight: typography.labelLineHeight,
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
      borderRadius: radii.chip,
      minHeight: 44,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    taskRetryText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: "600",
    },
    taskRow: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: spacing.md,
      minHeight: 72,
      paddingVertical: spacing.md,
    },
    taskLogo: {
      alignItems: "center",
      borderRadius: radii.chip,
      height: 46,
      justifyContent: "center",
      overflow: "hidden",
      width: 46,
    },
    taskCopy: {
      flex: 1,
      gap: 2,
      minWidth: 0,
    },
    // Rung 2 of the #1336 ladder: below taskTitle, above taskPointsText.
    taskName: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: typography.labelWeight,
      lineHeight: 22,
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
    // Reward chip — secondary badge sized with the rank-row points scale.
    taskPointsPill: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, "#E8FBF5", colors.primarySoft),
      borderColor: pickThemed(
        colors,
        "rgba(16, 185, 129, 0.35)",
        colors.border,
      ),
      borderRadius: radii.chip,
      borderWidth: 1,
      flexDirection: "row",
      flexShrink: 0,
      gap: spacing.xs,
      justifyContent: "center",
      minHeight: 32,
      paddingHorizontal: spacing.md,
      paddingVertical: 6,
    },
    // Rung 3 of the #1336 ladder: the reward is an action label, not content —
    // it must never compete with the task title it belongs to.
    taskPointsText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "500",
      letterSpacing: 0.1,
      lineHeight: typography.captionLineHeight,
    },
    leaderboardCard: {
      gap: spacing.sm,
    },
    // Desktop/mobile leaderboard: ~10 rows visible, scroll through ~20+.
    rankListScroll: {
      maxHeight:
        QUEST_LEADERBOARD_SCROLL_VISIBLE_ROWS *
        QUEST_LEADERBOARD_ROW_MIN_HEIGHT,
    },
    /**
     * The fill is an svg wash painted behind the content (founder call 2026-08-14, option
     * B), so this carries NO backgroundColor — a flat colour here would cover the gradient.
     * `overflow: hidden` is what clips the wash to the rounded corners.
     */
    myRankCard: {
      borderColor: colors.primary,
      borderRadius: radii.xl,
      borderWidth: 1,
      overflow: "hidden",
    },
    myRankBody: {
      backgroundColor: "transparent",
      gap: spacing.sm,
      padding: spacing.md,
    },
    myRankTopRow: {
      alignItems: "flex-end",
      flexDirection: "row",
      justifyContent: "space-between",
    },
    myRankHeadlineBlock: {
      flexShrink: 1,
      minWidth: 0,
    },
    /** The position leads the card — the one number the eye should land on. */
    myRankHeadline: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 40,
      fontWeight: "700",
      lineHeight: 46,
    },
    myRankPointsBlock: {
      alignItems: "flex-end",
      flexShrink: 1,
      minWidth: 0,
    },
    myRankPointsRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 4,
    },
    myRankPointsValue: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: "700",
    },
    myRankTargetText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
    },
    myRankTargetStrong: {
      color: colors.primaryDark,
      fontWeight: "700",
    },
    myRankDivider: {
      backgroundColor: pickThemed(colors, "#DCF3EC", colors.border),
      height: 1,
      marginTop: spacing.xs,
    },
    myRankLegendRow: {
      flexDirection: "row",
      gap: spacing.md,
    },
    myRankLegend: {
      alignItems: "center",
      flexDirection: "row",
      flexShrink: 1,
      gap: 6,
      minWidth: 0,
    },
    myRankLegendDot: {
      borderRadius: 4,
      height: 8,
      width: 8,
    },
    myRankLegendDotSpending: {
      backgroundColor: colors.primary,
    },
    myRankLegendDotTasks: {
      backgroundColor: pickThemed(colors, "#CDEAE0", colors.fieldMuted),
    },
    myRankLegendText: {
      color: colors.muted,
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 13,
    },
    myRankLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      textAlign: "center",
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
      textDecorationLine: "underline",
    },
    rankRow: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      minHeight: 52,
      paddingVertical: spacing.xs,
    },
    /**
     * Design D (Quest History): two lines, so the name owns the full width and cannot be
     * truncated the way five-across could. Taller than the compact row on purpose — the
     * height buys a name that always reads.
     */
    rankRowStacked: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      minHeight: 64,
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingVertical: spacing.sm,
    },
    rankStackedBody: {
      flex: 1,
      gap: 4,
      minWidth: 0,
    },
    rankStackedMeta: {
      alignItems: "center",
      flexDirection: "row",
      gap: 6,
    },
    rankNameStacked: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
    /** The member's place, on EVERY row — see RankBadge. */
    rankBadge: {
      alignItems: "center",
      backgroundColor: colors.fieldMuted,
      borderRadius: radii.chip,
      height: 22,
      justifyContent: "center",
      minWidth: 22,
      paddingHorizontal: 4,
    },
    rankBadgePodium: {
      backgroundColor: colors.primarySoft,
    },
    rankBadgeText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "700",
    },
    rankBadgeTextPodium: {
      color: colors.primaryDark,
    },
    rankAvatarImage: {
      borderRadius: radii.chip,
      height: 34,
      width: 34,
    },
    rankName: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 17,
      minWidth: 0,
    },
    // Same footprint as the trophy image so rank 6+ points stay column-aligned.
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
      fontSize: 17,
      fontWeight: "700",
    },
    dialogClose: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    dialogPlayerName: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 20,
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
      fontSize: 13,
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
      fontSize: 15,
      fontWeight: "600",
    },
    dialogNoRewards: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 18,
    },
    rankPointRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 4,
    },
    rankPoint: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
  });
}
