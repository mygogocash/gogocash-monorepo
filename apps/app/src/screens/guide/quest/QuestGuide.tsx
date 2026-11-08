import { useRouter } from "expo-router";
import { useState } from "react";
import { Share, View } from "react-native";

import { GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { useLoginState } from "@mobile/analytics/useLoginState";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { getMobileEnv } from "@mobile/config/env";
import { isDesignMixOn } from "@mobile/design/designMix";
import { GuideSegmented } from "@mobile/design/guide/GuideBlocks";
import { GuideFadeIn } from "@mobile/design/guide/GuideMotion";
import { GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";

import { webLineOfficialFab, webQuestMyRank } from "@mobile/design/webDesignParity";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { useBottomNavPressCount } from "@mobile/navigation/bottomNavPress";
import { useMyQuestRank, useQuestLeaderboard, useQuestWindow } from "@mobile/quest/questRankResource";
import { mergeQuestTaskCatalogProgress, useQuestTaskCatalog, useQuestTaskRows } from "@mobile/quest/questTaskResource";
import { fireQuestTaskClicked, useLeaderboardViewedOnce, useQuestStartedOnce, useQuestTaskImpressions } from "@mobile/quest/questTaskTelemetry";
import { HOME_TOP_BRANDS_HREF } from "@mobile/screens/home/homeSectionFocus";
import { CircleHelp, ClockCounterClockwise, Export } from "@mobile/theme/icons";
import { useGuide } from "@mobile/design/guide/useGuide";

import { walletLocale, walletShortDate } from "../wallet/walletGuideModel";
import { QUEST_GUIDE_TITLE, QuestBand, QuestRanksSheet, QuestSheet } from "./QuestGuideParts";
import { GUIDE_NAV_CLEARANCE } from "../wallet/WalletGuide";
import { QuestHowToEarnSheet } from "./QuestGuideHow";
import { QuestRankingBand, QuestRankingSheet, type QuestGuideMine } from "./QuestGuideRanking";
import { QuestTasksBand, QuestTasksSheet, useInviteLinkOrSignIn } from "./QuestGuideTasks";
import { QuestShareSheetLive } from "./QuestShareSheet";
import type { QuestShareMode } from "./questShareModel";
import { questCountKey, questDaysLeft, questDaysLeftLine, questGuidePrizes, questGuideSampleTasks, questGuideTaskFromRow, questRound, questRoundProgress, type QuestGuideTask } from "./questGuideModel";

/** Two tabs (founder decision, 8 Nov 2026, option A); How to earn points is a sheet the header's "?" opens. */
export type QuestGuideTab = "leaderboard" | "tasks";

/** Where the page opens, and where a bottom-bar Quest tap brings it back (founder, 8 Nov 2026). */
const QUEST_OPENING_TAB: QuestGuideTab = "leaderboard";

/** Days left, the round's name, then "?" (How to earn points), history and share on the band. */
function QuestHeader({ daysLeft, onHelp, onShare }: { daysLeft: number; onHelp(): void; onShare(): void }) {
  const g = useGuide();
  const tc = useCopy();
  const router = useRouter();
  const line = questDaysLeftLine(daysLeft);
  return (
    <View style={{ alignItems: "center", flexDirection: "row", justifyContent: "space-between" }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <GText color={g.onBandWords} size={12}>
          {tc(line.text, line.values)}
        </GText>
        <GText accessibilityRole="header" bold color={g.white} numberOfLines={1} size={22} testID="guide-quest-title">
          {QUEST_GUIDE_TITLE}
        </GText>
      </View>
      <View style={{ flexDirection: "row", gap: 8 }} testID="guide-quest-header-actions">
        <GuideRoundButton accessibilityLabel={tc("How to earn points")} icon={CircleHelp} onPress={onHelp} testID="guide-quest-help" tone="onBand" />
        <GuideRoundButton accessibilityLabel={tc("Round history")} icon={ClockCounterClockwise} onPress={() => router.push("/quest/history")} tone="onBand" />
        <GuideRoundButton
          accessibilityLabel={tc("Share")}
          icon={Export}
          onPress={onShare}
          tone="onBand"
        />
      </View>
    </View>
  );
}

/** The tasks list: live tasks from the quest (with their taps reported), or the drawing's tasks in the preview build. */
function QuestTasksLive({ onInviteShare, questId, sample }: { onInviteShare?: () => void; questId?: string; sample: boolean }) {
  const router = useRouter();
  const loginState = useLoginState();
  const catalog = useQuestTaskCatalog(questId);
  const progress = useQuestTaskRows();
  const rows = mergeQuestTaskCatalogProgress(catalog.rows, progress.rows);
  const requestIdentity = useQuestTaskImpressions(rows, !sample && catalog.status === "ready");
  useQuestStartedOnce(sample ? null : catalog.questId, "quest_tasks");
  const tasks = sample ? questGuideSampleTasks() : rows.map(questGuideTaskFromRow);
  const go = (task: QuestGuideTask) => {
    if (task.row) void fireQuestTaskClicked(task.row, rows.indexOf(task.row), "quest_tasks", loginState, requestIdentity);
    if (task.href) return router.push(task.href as never);
    if (task.action === "addFriend") return void openExternalUrl(webLineOfficialFab.href);
    if (task.action === "invite") return router.push("/referral");
    return router.push(HOME_TOP_BRANDS_HREF as never);
  };
  return <QuestTasksSheet onGo={go} onInviteShare={onInviteShare} sample={sample} tasks={tasks} />;
}

/** The Quest page from the design guide (drawings "Quest board", "Quest tasks", "Quest how-to"). */
export function QuestGuidePage({ liveRefreshActive, questId }: { liveRefreshActive: boolean; questId?: string }) {
  const g = useGuide();
  const tc = useCopy();
  const { locale } = useLocale();
  const sample = getMobileEnv().accountDataSource === "fixtures";
  const [tab, setTab] = useState<QuestGuideTab>(QUEST_OPENING_TAB);
  // The tab the page opens on is simply there; only a later switch fades its content in.
  const [switched, setSwitched] = useState(false);
  const pickTab = (next: QuestGuideTab) => {
    if (next !== tab) setSwitched(true);
    setTab(next);
  };
  // How to earn points, opened by the header's "?" over whichever tab is showing; closing leaves the tab as it was.
  const [howOpen, setHowOpen] = useState(false);
  /*
   * Founder, 8 Nov 2026: a tap on Quest in the bottom bar always lands on Leaderboard, even when this
   * scene stayed mounted on Tasks. Coming back from a page Quest opened (History, a shop) focuses the
   * scene just the same and keeps the tab, so the reset follows the bar's own press, never focus. It
   * is set while drawing, so the old tab never shows for a frame, and it lands like the opening tab:
   * no fade.
   */
  const barPresses = useBottomNavPressCount("quest");
  const [seenBarPresses, setSeenBarPresses] = useState(barPresses);
  if (barPresses !== seenBarPresses) {
    setSeenBarPresses(barPresses);
    if (tab !== QUEST_OPENING_TAB) {
      setTab(QUEST_OPENING_TAB);
      setSwitched(false);
    }
    // The bar's Quest press shows the page as it opens: Leaderboard, no How to earn points sheet over it.
    if (howOpen) setHowOpen(false);
  }
  const [allRanks, setAllRanks] = useState(false);
  /*
   * Share (header) and the invite card's Share link. With share options C and E
   * (design mix `guideShare`) both open the Quest share sheet, on the quest and
   * on the invite; otherwise the phone's sheet gets the invite link, as today.
   * Guests go to sign-in either way.
   */
  const withInviteLink = useInviteLinkOrSignIn();
  const [share, setShare] = useState<{ inviteUrl: string; mode: QuestShareMode } | null>(null);
  const openShare = (mode: QuestShareMode) =>
    withInviteLink((inviteUrl) => {
      if (isDesignMixOn("guideShare")) setShare({ inviteUrl, mode });
      else void Share.share({ message: inviteUrl }).catch(() => undefined);
    });
  // With no quest id the window is the board's and the rank's address, so they are told how its read went:
  // a failed read or no open quest is said on the board, never left as an endless load (PR #5850 review).
  const windowRead = useQuestWindow({ active: liveRefreshActive, questId });
  const { window } = windowRead;
  const myRank = useMyQuestRank(window, { active: liveRefreshActive, questId, scoring: window?.scoring, windowRead });
  const leaderboard = useQuestLeaderboard(window, { active: liveRefreshActive, questId, scoring: window?.scoring ?? myRank.scoring, windowRead });
  const mine: QuestGuideMine = { ...webQuestMyRank, ...myRank.data };
  const rankSettled = ["ready", "signed-out", "fixtures", "error", "no-quest"].includes(myRank.status);
  useLeaderboardViewedOnce(
    tab === "leaderboard" && rankSettled && window ? `${window.startPath}/${window.endPath}` : null,
    myRank.data.rankValue ?? "-",
  );
  // The quest's own prizes (what the payout pays); the drawing's sample only in the design preview.
  const prizes = questGuidePrizes(sample, window);
  const now = new Date();
  const round = questRound(window, now);
  const daysLeft = questDaysLeft(round, now);
  const loc = walletLocale(locale);
  // Figures that count up remember where they were per account and quest, so a tab switch does not recount them.
  const session = useMobileSessionSnapshot();
  const countKey = questCountKey(typeof session?._id === "string" && session._id ? session._id : null, questId ?? null);
  const tabs = [
    { label: tc("Leaderboard"), value: "leaderboard" as const },
    { label: tc("Tasks"), value: "tasks" as const },
  ];
  return (
    <View style={{ backgroundColor: g.page, paddingBottom: GUIDE_NAV_CLEARANCE }}>
      <QuestBand>
        <QuestHeader daysLeft={daysLeft} onHelp={() => setHowOpen(true)} onShare={() => openShare("quest")} />
        <GuideSegmented onChange={pickTab} options={tabs} tone="onBand" value={tab} />
        {/* The band's own 16 between its pieces, kept inside the fade. */}
        <GuideFadeIn animate={switched} gap={16} key={`band-${tab}`} testID="guide-quest-tab-band">
          {tab === "leaderboard" ? (
            <QuestRankingBand
              memoryKey={countKey}
              mine={mine}
              onRetry={() => void leaderboard.retry()}
              onSeeAll={() => setAllRanks(true)}
              prizes={prizes}
              rows={leaderboard.rows}
              status={leaderboard.status}
            />
          ) : null}
          {/* Until my rank settles the total is a placeholder 0; holding it keeps the first real total from popping "+N". */}
          {tab === "tasks" ? <QuestTasksBand memoryKey={countKey} points={rankSettled ? mine.pointsValue : null} /> : null}
        </GuideFadeIn>
      </QuestBand>
      <QuestSheet>
        {/* The sheet's own 32 between sections, kept inside the fade. */}
        <GuideFadeIn animate={switched} gap={32} key={`sheet-${tab}`} testID="guide-quest-tab-sheet">
          {tab === "leaderboard" ? <QuestRankingSheet prizes={prizes} /> : null}
          {tab === "tasks" ? <QuestTasksLive onInviteShare={() => openShare("invite")} questId={questId} sample={sample} /> : null}
        </GuideFadeIn>
      </QuestSheet>
      <QuestRanksSheet onClose={() => setAllRanks(false)} prizes={prizes} rows={leaderboard.rows} visible={allRanks} />
      <QuestHowToEarnSheet
        daysLeft={daysLeft}
        endLabel={walletShortDate(round.end.getTime(), loc)}
        onClose={() => setHowOpen(false)}
        prizes={prizes}
        progress={questRoundProgress(round, now)}
        startLabel={walletShortDate(round.start.getTime(), loc)}
        visible={howOpen}
      />
      <GuideSheetPresence>{share ? (
        <QuestShareSheetLive
          endLabel={walletShortDate(round.end.getTime(), loc)}
          initialMode={share.mode}
          inviteUrl={share.inviteUrl}
          onClose={() => setShare(null)}
          questId={questId ?? window?.questId ?? null}
          rankValue={myRank.status === "ready" || myRank.status === "fixtures" ? mine.rankValue : null}
          round={round}
          sample={sample}
        />
      ) : null}</GuideSheetPresence>
    </View>
  );
}

export { QuestGuideHistoryPage } from "./QuestGuideHistory";
