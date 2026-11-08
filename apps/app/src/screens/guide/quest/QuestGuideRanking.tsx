import { useRouter } from "expo-router";
import { useEffect } from "react";
import { ScrollView, View } from "react-native";

import { announcePolitely } from "@mobile/a11y/announce";
import { GuideAnimatedNumber, GuideProgressBar } from "@mobile/design/guide/GuideAnimatedNumber";
import { GuideButton, GuideSection } from "@mobile/design/guide/GuideControls";
import { GuideLogoRow, useGuideTopBrands } from "@mobile/design/guide/GuideShops";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ON_BAND, GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import type { QuestPrize } from "@mobile/quest/questRankMapper";
import type { QuestResourceStatus } from "@mobile/quest/questRankResource";
import { HOME_TOP_BRANDS_HREF } from "@mobile/screens/home/homeSectionFocus";
import { Crown, ShoppingCartSimple } from "@mobile/theme/icons";
import { useGuide } from "@mobile/design/guide/useGuide";

import { QUEST_PRIZE_MEDAL_WIDTH, QuestPrizeMedal, QuestRankRow, QuestSeeAllRow } from "./QuestGuideParts";
import {
  groupNumber,
  questAvatarLetter,
  questGap,
  questPrizeBands,
  questPrizeForRank,
  readQuestNumber,
  type QuestRankDisplayRow,
} from "./questGuideModel";

/** Between two prize medals. */
const PRIZE_GAP = 8;

export type QuestGuideMine = { pointsValue: string; rankValue: string; spendingValue: string; specialTasksValue: string };

/** Leader in the middle: 88 white circle in a Gold-light ring, a tilted crown, name in Gold light. */
function QuestLeader({ prizes, row }: { prizes: readonly QuestPrize[]; row: QuestRankDisplayRow }) {
  const g = useGuide();
  const tc = useCopy();
  const prize = questPrizeForRank(prizes, 1);
  return (
    <View style={{ alignItems: "center", gap: 4, paddingBottom: 4, paddingTop: 8 }}>
      <View>
        <View
          style={{
            alignItems: "center",
            // On the band: the day's white disc and deep green.
            backgroundColor: GUIDE_ON_BAND.white,
            borderRadius: GUIDE_ROUND,
            boxShadow: `0px 0px 0px 3px ${g.goldLight}`,
            height: 88,
            justifyContent: "center",
            width: 88,
          }}
        >
          <GText bold color={GUIDE_ON_BAND.greenText} size={28}>
            {questAvatarLetter(row.name)}
          </GText>
        </View>
        <View style={{ position: "absolute", right: -6, top: -10, transform: [{ rotate: "18deg" }] }}>
          <Crown color={g.goldLight} size={28} weight="fill" />
        </View>
      </View>
      <GText color={g.onBandWordsSoft} size={12} style={{ marginTop: 8 }}>
        {tc("Leading now")}
      </GText>
      <GText bold color={g.goldLight} size={20}>
        {row.name}
      </GText>
      <GText color={g.white} size={14}>
        {prize
          ? tc("{points} points · reward {prize} baht", { points: row.points, prize: groupNumber(prize) })
          : tc("{points} points", { points: row.points })}
      </GText>
    </View>
  );
}

/**
 * My place: rank, my points against the leader's, a 12 bar, how far behind 1st I am and where my points came from.
 * My points count to their new value and the bar eases with them (owner ask, 2026-10-18).
 */
function QuestMyCard({ leader, memoryKey, mine }: { leader: QuestRankDisplayRow | undefined; memoryKey: string; mine: QuestGuideMine }) {
  const g = useGuide();
  const tc = useCopy();
  const rank = readQuestNumber(mine.rankValue);
  const myPoints = readQuestNumber(mine.pointsValue) ?? 0;
  const leaderPoints = readQuestNumber(leader?.points) ?? 0;
  const { fraction, gap } = questGap(myPoints, leaderPoints);
  return (
    <View style={{ backgroundColor: g.card, borderRadius: 16, gap: 8, padding: 16 }} testID="guide-quest-my-card">
      <View style={{ alignItems: "baseline", flexDirection: "row", justifyContent: "space-between" }}>
        <GText color={g.ink2} size={14}>
          {tc("My rank {rank}", { rank: rank ?? "—" })}
        </GText>
        <GText color={g.ink2} size={14}>
          <GuideAnimatedNumber bold format={groupNumber} memoryKey={`${memoryKey}:points`} reward size={20} testID="guide-quest-my-points" value={myPoints} />{" "}
          {tc("/ {points} points", { points: leader?.points ?? "—" })}
        </GText>
      </View>
      <GuideProgressBar color={g.green} fraction={fraction} height={12} memoryKey={`${memoryKey}:bar`} testID="guide-quest-my-bar" track={g.line} />
      {leader ? (
        <GText color={g.ink2} size={12}>
          {tc("{gap} points behind 1st · shopping {shop} + tasks {tasks}", {
            gap: groupNumber(gap),
            shop: mine.spendingValue,
            tasks: mine.specialTasksValue,
          })}
        </GText>
      ) : null}
    </View>
  );
}

/**
 * Where the leader stands when the board has no rows (founder report, 8 Nov 2026: a new month's empty
 * board drew nothing at all). A settled empty board says so; a board that did not load says that instead
 * and offers a retry, because an outage is not an empty month; with no quest open it says no quest is
 * running. While loading it claims nothing. The words are the older Quest page's (#1864) and the quest
 * list's, so Thai and Vietnamese already read them.
 */
function QuestBoardState({ onRetry, status }: { onRetry: () => void; status: QuestResourceStatus }) {
  const g = useGuide();
  const tc = useCopy();
  const failed = status === "error";
  const noQuest = status === "no-quest";
  const line = failed
    ? tc("We couldn’t load the live Quest ranking.")
    : noQuest
      ? tc("No quest is running right now")
      : status === "ready"
        ? tc("No points recorded in this Quest yet.")
        : null;
  /*
   * A live region that mounts together with its words is not read: iOS has no live regions in React
   * Native, and TalkBack often skips a first insert. So each new line is spoken politely as it appears
   * (PR #5850 review). On web that call does nothing, and the failure's role="alert" speaks on insert.
   */
  useEffect(() => {
    if (line) announcePolitely(line);
  }, [line]);
  if (!line) return null;
  return (
    <View
      accessibilityLiveRegion="polite"
      accessibilityRole={failed ? "alert" : undefined}
      // design-ok: guideTokens has no card corner, inset or gap (only GUIDE_ROUND 999 and the page edge), so this box copies its
      // neighbours on the band: the top list's 20 corner, My card's 16 inset, and 12 between its words and Try again.
      style={{ alignItems: "center", backgroundColor: g.card, borderRadius: 20, gap: 12, padding: 16 }}
      testID={failed ? "guide-quest-board-error" : noQuest ? "guide-quest-board-no-quest" : "guide-quest-board-empty"}
    >
      <GText color={g.ink2} size={14} style={{ textAlign: "center" }}>
        {line}
      </GText>
      {failed ? <GuideButton kind="outline" label={tc("Try again")} onPress={onRetry} style={{ alignSelf: "stretch" }} /> : null}
    </View>
  );
}

/** Leaderboard tab, the band half (drawing "Quest board"). `memoryKey` keeps my figures from recounting on a tab switch. */
export function QuestRankingBand({
  memoryKey,
  mine,
  onRetry,
  onSeeAll,
  prizes,
  rows,
  status,
}: {
  memoryKey: string;
  mine: QuestGuideMine;
  /** Asks for the board again after it failed to load. */
  onRetry: () => void;
  onSeeAll: () => void;
  prizes: readonly QuestPrize[];
  rows: readonly QuestRankDisplayRow[];
  /** The board's own state, so an empty board, a failed one and no open quest are told apart from one still loading. */
  status: QuestResourceStatus;
}) {
  const g = useGuide();
  const tc = useCopy();
  const router = useRouter();
  const leader = rows[0];
  const next = rows.slice(1, 5);
  return (
    <>
      {leader ? <QuestLeader prizes={prizes} row={leader} /> : <QuestBoardState onRetry={onRetry} status={status} />}
      {next.length > 0 ? (
        <View style={{ backgroundColor: g.card, borderRadius: 20, padding: 8 }}>
          {next.map((row, index) => (
            <QuestRankRow key={row.key} prizes={prizes} rank={index + 2} row={row} />
          ))}
          <QuestSeeAllRow kind="board" onPress={onSeeAll} />
        </View>
      ) : null}
      <QuestMyCard leader={leader} memoryKey={memoryKey} mine={mine} />
      <GuideButton icon={ShoppingCartSimple} kind="bandBig" label={tc("Shop to earn more points")} onPress={() => router.push(HOME_TOP_BRANDS_HREF as never)} />
    </>
  );
}

/** Leaderboard tab, the sheet half: the quest's prizes by place (none when it has none), then shops to earn points in. */
export function QuestRankingSheet({ prizes }: { prizes: readonly QuestPrize[] }) {
  const tc = useCopy();
  const router = useRouter();
  const shops = useGuideTopBrands(10);
  const bands = questPrizeBands(prizes);
  return (
    <>
      {bands.length > 0 ? (
        <GuideSection title={tc("Rewards by rank")}>
          {/*
           * Swipe for the rest (owner ask, 2026-10-18: the row was clipped at Rank 6–10).
           * Runs edge to edge under the sheet's 16 gutter and settles on a medal or the end.
           */}
          <ScrollView
            contentContainerStyle={{ gap: PRIZE_GAP, paddingHorizontal: 16 }}
            decelerationRate="fast"
            horizontal
            showsHorizontalScrollIndicator={false}
            snapToOffsets={bands.map((_, index) => index * (QUEST_PRIZE_MEDAL_WIDTH + PRIZE_GAP))}
            style={{ marginHorizontal: -16 }}
            testID="guide-quest-prize-row"
          >
            {bands.map((band, index) => (
              <QuestPrizeMedal key={band.label} label={band.label} prize={band.prize} rank={index + 1} />
            ))}
          </ScrollView>
        </GuideSection>
      ) : null}
      {shops.length > 0 ? (
        <GuideSection action={{ label: tc("See all shops"), onPress: () => router.push(HOME_TOP_BRANDS_HREF as never) }} title={tc("Shop to earn points")}>
          <GuideLogoRow brands={shops} />
        </GuideSection>
      ) : null}
    </>
  );
}
