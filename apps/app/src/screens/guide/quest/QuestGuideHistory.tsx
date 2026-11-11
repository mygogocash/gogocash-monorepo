import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { SideScrollRow } from "@mobile/components/SideScrollRow";
import { getMobileEnv } from "@mobile/config/env";
import { GuideSelectedFill } from "@mobile/design/guide/GuideMotion";
import { GuideRoundButton, GuideSection } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ON_BAND, GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { webQuestMyRank } from "@mobile/design/webDesignParity";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { QUEST_HISTORY_ROUND_PERIOD_ID, questHistoryPeriodOptions } from "@mobile/quest/questHistoryPeriods";
import { useMyQuestPointSumMonths, useMyQuestRank, useQuestLeaderboard, useQuestWindow } from "@mobile/quest/questRankResource";
import { sameQuestWindow } from "@mobile/screens/customerQuest/questScreenModel";
import { ChevronLeft, CoinVertical } from "@mobile/theme/icons";
import { useGuide } from "@mobile/design/guide/useGuide";
import { goBackOr } from "@mobile/navigation/goBackOr";

import { walletLocale, walletMonthShort, walletShortDate, type WalletGuideLocale } from "../wallet/walletGuideModel";
import { QuestBand, QuestRankRow, QuestRanksSheet, QuestSeeAllRow, QuestSheet } from "./QuestGuideParts";
import { GUIDE_NAV_CLEARANCE } from "../wallet/WalletGuide";
import { groupNumber, questGuidePrizes, questMonthBars, questMonthChart, questRound, questShopShare, readQuestNumber } from "./questGuideModel";

/** Preview build only: the drawing's four months (the API returns none without a signed-in member). */
const SAMPLE_MONTH_POINTS = [640, 980, 1120, 1250] as const;

function fromPath(path: string | undefined): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(path ?? "");
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
}

function monthChip(path: string | undefined, loc: WalletGuideLocale): string {
  const start = fromPath(path);
  return start ? `${walletMonthShort(start.getMonth(), loc)} ${start.getFullYear()}` : "";
}

/** 36 chips on the band: the selected one white with Bold Green text words, the rest white 18%. */
function PeriodChips({ chips, onPick, picked }: { chips: ReadonlyArray<{ id: string; label: string }>; onPick: (id: string) => void; picked: string }) {
  const g = useGuide();
  return (
    <SideScrollRow gap={8}>
      {chips.map((chip) => {
        const on = chip.id === picked;
        return (
          <MotionPressable
            hoverLift={false}
            accessibilityLabel={chip.label}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            hitSlop={{ bottom: 4, top: 4 }}
            key={chip.id}
            onPress={() => {
              // Only a real change ticks: the period already on changes nothing.
              if (!on) playHaptic("segmentChange");
              onPick(chip.id);
            }}
            style={{ alignItems: "center", backgroundColor: g.onBandSoft, borderRadius: GUIDE_ROUND, height: 36, justifyContent: "center", paddingHorizontal: 16 }}
          >
            <GuideSelectedFill color={GUIDE_ON_BAND.white} radius={GUIDE_ROUND} selected={on} />
            <GText bold={on} color={on ? GUIDE_ON_BAND.greenText : g.white} size={14}>
              {chip.label}
            </GText>
          </MotionPressable>
        );
      })}
    </SideScrollRow>
  );
}

/** My result for the picked period: place, points, where they came from, when it ends. */
function ResultCard({ endLabel, pointsValue, rankValue, spending, tasks }: { endLabel: string; pointsValue: string; rankValue: string; spending: number; tasks: number }) {
  const g = useGuide();
  const tc = useCopy();
  const rank = readQuestNumber(rankValue);
  const share = `${Math.round(questShopShare(spending, tasks) * 100)}%` as const;
  return (
    <View style={{ backgroundColor: g.card, borderRadius: 16, gap: 12, padding: 16 }}>
      <View style={{ alignItems: "flex-end", flexDirection: "row", justifyContent: "space-between" }}>
        <View>
          <GText color={g.ink2} size={12}>
            {tc("My rank")}
          </GText>
          <GText bold size={28}>
            {rank ?? "—"}
          </GText>
        </View>
        <View style={{ alignItems: "flex-end" }}>
          <GText color={g.ink2} size={12}>
            {tc("Points total")}
          </GText>
          <View style={{ alignItems: "center", flexDirection: "row", gap: 4 }}>
            <CoinVertical color={g.gold} size={24} weight="fill" />
            <GText bold size={20}>
              {pointsValue}
            </GText>
          </View>
        </View>
      </View>
      <View style={{ borderRadius: GUIDE_ROUND, flexDirection: "row", gap: 2, height: 10, overflow: "hidden" }}>
        <View style={{ backgroundColor: g.green, width: share }} />
        <View style={{ backgroundColor: g.goldLight, flex: 1 }} />
      </View>
      <View style={{ alignItems: "center", flexDirection: "row", justifyContent: "space-between" }}>
        <View style={{ flexDirection: "row", gap: 12 }}>
          {[
            { color: g.green, text: tc("Shopping {points}", { points: groupNumber(spending) }) },
            { color: g.goldLight, text: tc("Tasks {points}", { points: groupNumber(tasks) }) },
          ].map((item) => (
            <View key={item.color} style={{ alignItems: "center", flexDirection: "row", gap: 8 }}>
              <View style={{ backgroundColor: item.color, borderRadius: GUIDE_ROUND, height: 8, width: 8 }} />
              <GText color={g.ink2} size={12}>
                {item.text}
              </GText>
            </View>
          ))}
        </View>
        {endLabel ? (
          <GText color={g.ink3} size={12}>
            {tc("Round ends {date}", { date: endLabel })}
          </GText>
        ) : null}
      </View>
    </View>
  );
}

/** Points by month: 206 box as drawn (176 inside + padding + edge), 40 bars (Tint; this round Green), value over, month under. */
function MonthBars({ bars }: { bars: ReadonlyArray<{ current: boolean; height: number; key: string; label: string; points: number }> }) {
  const g = useGuide();
  return (
    <View style={{ alignItems: "flex-end", borderColor: g.line, borderRadius: 16, borderWidth: 1, flexDirection: "row", height: 206, paddingBottom: 12, paddingHorizontal: 12, paddingTop: 16 }}>
      {bars.map((bar) => (
        <View key={bar.key} style={{ alignItems: "center", flex: 1, gap: 8 }} testID="guide-quest-month-bar">
          <GText bold color={bar.current ? g.ink : g.ink2} size={12}>
            {groupNumber(bar.points)}
          </GText>
          <View style={{ backgroundColor: bar.current ? g.green : g.tint, borderRadius: 8, height: bar.height, width: 40 }} />
          <GText bold={bar.current} color={bar.current ? g.ink : g.ink2} size={12}>
            {bar.label}
          </GText>
        </View>
      ))}
    </View>
  );
}

/** Quest history from the design guide (drawing "Quest history"). */
export function QuestGuideHistoryPage() {
  const g = useGuide();
  const tc = useCopy();
  const router = useRouter();
  const { locale } = useLocale();
  const loc = walletLocale(locale);
  const sample = getMobileEnv().accountDataSource === "fixtures";
  // This round's window is the round chip's address; its read's own state keeps that chip from loading for ever.
  const roundRead = useQuestWindow();
  const roundWindow = roundRead.window;
  const periods = useMemo(() => questHistoryPeriodOptions(roundWindow, new Date()), [roundWindow]);
  const [pickedId, setPickedId] = useState<string>(QUEST_HISTORY_ROUND_PERIOD_ID);
  const [allRanks, setAllRanks] = useState(false);
  const picked = periods.find((period) => period.id === pickedId) ?? periods[0];
  const isRound = picked.id === QUEST_HISTORY_ROUND_PERIOD_ID;
  const currentScoring = sameQuestWindow(picked.window, roundWindow) ? roundWindow?.scoring : null;
  const myRank = useMyQuestRank(picked.window, { scoring: currentScoring, windowRead: roundRead });
  const leaderboard = useQuestLeaderboard(picked.window, { scoring: currentScoring ?? myRank.scoring, windowRead: roundRead });
  const sums = useMyQuestPointSumMonths();
  const mine = { ...webQuestMyRank, ...myRank.data };
  // This round's own prizes; a past month's window carries none, so its ranks show no invented prize.
  const prizes = questGuidePrizes(sample, isRound ? roundWindow : picked.window);
  const chips = periods.map((period) => ({
    id: period.id,
    label: period.id === QUEST_HISTORY_ROUND_PERIOD_ID ? tc("This round") : monthChip(period.window?.startPath, loc),
  }));
  const end = isRound ? questRound(roundWindow, new Date()).end : fromPath(picked.window?.endPath);
  const now = new Date();
  const monthBars = sample
    ? questMonthBars(SAMPLE_MONTH_POINTS).map((bar, index) => ({
        ...bar,
        key: `sample:${index}`,
        month: (now.getMonth() - (SAMPLE_MONTH_POINTS.length - 1 - index) + 12) % 12,
      }))
    : questMonthChart(sums.rows, roundWindow?.startPath ?? null);
  const bars = monthBars.map((bar) => ({
    ...bar,
    label: bar.current ? tc("This round") : walletMonthShort(bar.month, loc),
  }));
  const goBack = () => goBackOr(router, "/quest");
  return (
    <View style={{ backgroundColor: g.page, paddingBottom: GUIDE_NAV_CLEARANCE }}>
      <QuestBand>
        <View style={{ alignItems: "center", flexDirection: "row", gap: 12 }}>
          <GuideRoundButton accessibilityLabel={tc("Back")} icon={ChevronLeft} onPress={goBack} tone="onBand" />
          <GText accessibilityRole="header" bold color={g.white} size={22}>
            {tc("GoGoQuest history")}
          </GText>
        </View>
        <PeriodChips chips={chips} onPick={setPickedId} picked={picked.id} />
        <ResultCard
          endLabel={end ? walletShortDate(end.getTime(), loc) : ""}
          pointsValue={mine.pointsValue}
          rankValue={mine.rankValue}
          spending={readQuestNumber(mine.spendingValue) ?? 0}
          tasks={readQuestNumber(mine.specialTasksValue) ?? 0}
        />
      </QuestBand>
      <QuestSheet>
        {leaderboard.rows.length > 0 ? (
          <GuideSection title={isRound ? tc("This round's ranks") : tc("Ranks · {month}", { month: chips.find((chip) => chip.id === picked.id)?.label ?? "" })}>
            <View style={{ borderColor: g.line, borderRadius: 20, borderWidth: 1, paddingHorizontal: 4, paddingTop: 4 }}>
              {leaderboard.rows.slice(0, 5).map((row, index, shown) => (
                <View key={row.key} style={{ borderBottomColor: g.line, borderBottomWidth: index === shown.length - 1 ? 0 : 1 }}>
                  <QuestRankRow medals prizes={prizes} rank={index + 1} row={row} />
                </View>
              ))}
              <QuestSeeAllRow kind="history" onPress={() => setAllRanks(true)} />
            </View>
            <GText color={g.ink3} size={12} style={{ marginTop: 8 }}>
              {tc("Names are shortened for privacy")}
            </GText>
          </GuideSection>
        ) : null}
        {bars.length > 0 ? (
          <GuideSection title={tc("Points by month")}>
            <MonthBars bars={bars} />
          </GuideSection>
        ) : null}
      </QuestSheet>
      <QuestRanksSheet onClose={() => setAllRanks(false)} prizes={prizes} rows={leaderboard.rows} visible={allRanks} />
    </View>
  );
}
