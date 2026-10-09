import { useRouter } from "expo-router";
import { View } from "react-native";

import { GuideButton, GuideSection } from "@mobile/design/guide/GuideControls";
import { GuideLogoRow, useGuideTopBrands } from "@mobile/design/guide/GuideShops";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE, GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import type { QuestRankDisplayRow } from "@mobile/screens/customerQuest/QuestRankRows";
import { HOME_TOP_BRANDS_HREF } from "@mobile/screens/home/homeSectionFocus";
import { Crown, ShoppingCartSimple } from "@mobile/theme/icons";

import { QuestPrizeMedal, QuestRankRow, QuestSeeAllRow } from "./QuestGuideParts";
import { QUEST_GUIDE_PRIZE_BANDS, groupNumber, questAvatarLetter, questGap, questGuidePrize, readQuestNumber } from "./questGuideModel";

export type QuestGuideMine = { pointsValue: string; rankValue: string; spendingValue: string; specialTasksValue: string };

/** Leader in the middle: 88 white circle in a Gold-light ring, a tilted crown, name in Gold light. */
function QuestLeader({ row }: { row: QuestRankDisplayRow }) {
  const tc = useCopy();
  const prize = questGuidePrize(1);
  return (
    <View style={{ alignItems: "center", gap: 4, paddingBottom: 4, paddingTop: 8 }}>
      <View>
        <View
          style={{
            alignItems: "center",
            backgroundColor: GUIDE.white,
            borderRadius: GUIDE_ROUND,
            boxShadow: `0px 0px 0px 3px ${GUIDE.goldLight}`,
            height: 88,
            justifyContent: "center",
            width: 88,
          }}
        >
          <GText bold color={GUIDE.greenText} size={28}>
            {questAvatarLetter(row.name)}
          </GText>
        </View>
        <View style={{ position: "absolute", right: -6, top: -10, transform: [{ rotate: "18deg" }] }}>
          <Crown color={GUIDE.goldLight} size={28} weight="fill" />
        </View>
      </View>
      <GText color={GUIDE.onBandWordsSoft} size={12} style={{ marginTop: 8 }}>
        {tc("Leading now")}
      </GText>
      <GText bold color={GUIDE.goldLight} size={20}>
        {row.name}
      </GText>
      <GText color={GUIDE.white} size={14}>
        {tc("{points} points · prize {prize} baht", { points: row.points, prize: groupNumber(prize ?? 0) })}
      </GText>
    </View>
  );
}

/** My place: rank, my points against the leader's, a 12 bar, how far behind 1st I am and where my points came from. */
function QuestMyCard({ leader, mine }: { leader: QuestRankDisplayRow | undefined; mine: QuestGuideMine }) {
  const tc = useCopy();
  const rank = readQuestNumber(mine.rankValue);
  const myPoints = readQuestNumber(mine.pointsValue) ?? 0;
  const leaderPoints = readQuestNumber(leader?.points) ?? 0;
  const { fraction, gap } = questGap(myPoints, leaderPoints);
  return (
    <View style={{ backgroundColor: GUIDE.white, borderRadius: 16, gap: 8, padding: 16 }} testID="guide-quest-my-card">
      <View style={{ alignItems: "baseline", flexDirection: "row", justifyContent: "space-between" }}>
        <GText color={GUIDE.ink2} size={14}>
          {tc("My rank {rank}", { rank: rank ?? "—" })}
        </GText>
        <GText color={GUIDE.ink2} size={14}>
          <GText bold size={20}>
            {groupNumber(myPoints)}
          </GText>{" "}
          {tc("/ {points} points", { points: leader?.points ?? "—" })}
        </GText>
      </View>
      <View style={{ backgroundColor: GUIDE.line, borderRadius: GUIDE_ROUND, height: 12, overflow: "hidden" }}>
        <View style={{ backgroundColor: GUIDE.green, borderRadius: GUIDE_ROUND, height: "100%", width: `${Math.round(fraction * 100)}%` }} />
      </View>
      {leader ? (
        <GText color={GUIDE.ink2} size={12}>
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

/** Leaderboard tab, the band half (drawing "Quest board"). */
export function QuestRankingBand({ mine, onSeeAll, rows }: { mine: QuestGuideMine; onSeeAll: () => void; rows: readonly QuestRankDisplayRow[] }) {
  const tc = useCopy();
  const router = useRouter();
  const leader = rows[0];
  const next = rows.slice(1, 5);
  return (
    <>
      {leader ? <QuestLeader row={leader} /> : null}
      {next.length > 0 ? (
        <View style={{ backgroundColor: GUIDE.white, borderRadius: 20, padding: 8 }}>
          {next.map((row, index) => (
            <QuestRankRow key={row.key} rank={index + 2} row={row} />
          ))}
          <QuestSeeAllRow kind="board" onPress={onSeeAll} />
        </View>
      ) : null}
      <QuestMyCard leader={leader} mine={mine} />
      <GuideButton icon={ShoppingCartSimple} kind="bandBig" label={tc("Shop to earn more points")} onPress={() => router.push(HOME_TOP_BRANDS_HREF as never)} />
    </>
  );
}

/** Leaderboard tab, the sheet half: prizes by place, then shops to earn points in. */
export function QuestRankingSheet() {
  const tc = useCopy();
  const router = useRouter();
  const shops = useGuideTopBrands(10);
  return (
    <>
      <GuideSection title={tc("Prizes by rank")}>
        <View style={{ flexDirection: "row", gap: 8, marginRight: -16, overflow: "hidden" }}>
          {QUEST_GUIDE_PRIZE_BANDS.map((band, index) => (
            <QuestPrizeMedal key={band.label} label={band.label} prize={band.prize} rank={index + 1} />
          ))}
        </View>
      </GuideSection>
      {shops.length > 0 ? (
        <GuideSection action={{ label: tc("See all shops"), onPress: () => router.push(HOME_TOP_BRANDS_HREF as never) }} title={tc("Shop to earn points")}>
          <GuideLogoRow brands={shops} />
        </GuideSection>
      ) : null}
    </>
  );
}
