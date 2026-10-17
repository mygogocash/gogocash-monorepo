import type { ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { GuideGradientFill } from "@mobile/design/guide/GuideGradient";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE, GUIDE_BAND_STOPS, GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { Medal } from "@mobile/theme/icons";

import { groupNumber, questAvatarLetter, questGuidePrize, type QuestRankDisplayRow } from "./questGuideModel";

/**
 * Room under the last row for the floating bottom bar (drawing: 112). gogocash-v2
 * keeps it in screens/guide/wallet/WalletGuide.tsx, the Wallet page this group
 * does not port, so the same value lives here.
 */
export const GUIDE_NAV_CLEARANCE = 112;

/** The round's own name; the quest payload carries no title yet. */
export const QUEST_GUIDE_TITLE = "Shop & Get Bonus";

/** Medal colours by place: gold, silver, bronze, then Green. */
export function questMedalColor(rank: number): string {
  if (rank === 1) return GUIDE.gold;
  if (rank === 2) return GUIDE.silver;
  if (rank === 3) return GUIDE.bronze;
  return GUIDE.green;
}

/** The green band at the top of every Quest page: 16 16 48 inside, 16 between. */
export function QuestBand({ children }: { children: ReactNode }) {
  return (
    <View style={{ gap: 16, overflow: "hidden", paddingBottom: 48, paddingHorizontal: 16, paddingTop: 16 }}>
      <GuideGradientFill stops={GUIDE_BAND_STOPS} />
      {children}
    </View>
  );
}

/** The white sheet that rides 24 up over the band: 24 top corners, 32 16 0 inside, 32 between sections. */
export function QuestSheet({ children }: { children: ReactNode }) {
  return (
    <View
      style={{
        backgroundColor: GUIDE.white,
        borderTopLeftRadius: 24,
        borderTopRightRadius: 24,
        gap: 32,
        marginTop: -24,
        paddingHorizontal: 16,
        paddingTop: 32,
      }}
    >
      {children}
    </View>
  );
}

/** 40 Tint circle with the name's first letter, 16 Bold Green text. */
function QuestAvatar({ name }: { name: string }) {
  return (
    <View style={{ alignItems: "center", backgroundColor: GUIDE.tint, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 40, justifyContent: "center", width: 40 }}>
      <GText bold color={GUIDE.greenText} size={16}>
        {questAvatarLetter(name)}
      </GText>
    </View>
  );
}

/**
 * A leaderboard row: place (a medal for 1–3 when `medals`), avatar, the
 * shortened name with the prize under it, points on the right.
 */
export function QuestRankRow({ medals = false, rank, row }: { medals?: boolean; rank: number; row: QuestRankDisplayRow }) {
  const tc = useCopy();
  const prize = questGuidePrize(rank);
  return (
    <View style={{ alignItems: "center", flexDirection: "row", gap: 12, padding: 12 }}>
      <View style={{ alignItems: "center", width: 22 }}>
        {medals && rank <= 3 ? (
          <Medal color={questMedalColor(rank)} size={24} weight="fill" />
        ) : (
          <GText bold color={GUIDE.ink2} size={14} style={{ textAlign: "center", width: 22 }}>
            {rank}
          </GText>
        )}
      </View>
      <QuestAvatar name={row.name} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <GText bold numberOfLines={1} size={14}>
          {row.name}
        </GText>
        {prize ? (
          <GText bold color={GUIDE.greenText} size={12}>
            {tc("{amount} baht", { amount: groupNumber(prize) })}
          </GText>
        ) : null}
      </View>
      <GText bold size={16}>
        {row.points}
      </GText>
    </View>
  );
}

/** "··· ดูอันดับทั้งหมด" under a rank list, as drawn: 41 on the board (4 above), 45 on history; touch area 44+. */
export function QuestSeeAllRow({ kind, onPress }: { kind: "board" | "history"; onPress: () => void }) {
  const tc = useCopy();
  const height = kind === "board" ? 41 : 45;
  return (
    <Pressable
      accessibilityLabel={tc("See all ranks")}
      accessibilityRole="button"
      hitSlop={{ bottom: Math.max(0, (44 - height) / 2), top: Math.max(0, (44 - height) / 2) }}
      onPress={onPress}
      style={({ pressed }) => ({
        alignItems: "center",
        backgroundColor: pressed ? GUIDE.surface : "transparent",
        borderTopColor: GUIDE.line,
        borderTopWidth: 1,
        flexDirection: "row",
        gap: 8,
        height,
        justifyContent: "center",
        marginTop: kind === "board" ? 4 : 0,
      })}
    >
      <View style={{ alignItems: "center", backgroundColor: GUIDE.surface, borderRadius: GUIDE_ROUND, height: 24, justifyContent: "center", paddingHorizontal: 12 }}>
        <GText bold color={GUIDE.ink2} size={14}>
          ···
        </GText>
      </View>
      <GText bold color={GUIDE.greenText} size={14}>
        {tc("See all ranks")}
      </GText>
    </Pressable>
  );
}

/** Ranks 1–10 in a sheet, medals for the top three, a Line between rows. */
export function QuestRanksSheet({ onClose, rows, visible }: { onClose: () => void; rows: readonly QuestRankDisplayRow[]; visible: boolean }) {
  const tc = useCopy();
  const top = rows.slice(0, 10);
  return (
    <GuideSheet onClose={onClose} title={tc("Ranks 1–10")} visible={visible}>
      <ScrollView style={{ maxHeight: 520 }} testID="guide-quest-ranks-sheet">
        {top.map((row, index) => (
          <View key={row.key} style={{ borderBottomColor: GUIDE.line, borderBottomWidth: index === top.length - 1 ? 0 : 1 }}>
            <QuestRankRow medals rank={index + 1} row={row} />
          </View>
        ))}
      </ScrollView>
    </GuideSheet>
  );
}

/** 64 Surface circle with a 32 medal, the prize and the place under it (prize row on the board). */
export function QuestPrizeMedal({ label, prize, rank }: { label: string; prize: number; rank: number }) {
  const tc = useCopy();
  return (
    <View style={{ alignItems: "center", flexShrink: 0, gap: 8, width: 72 }}>
      <View style={{ alignItems: "center", backgroundColor: GUIDE.surface, borderRadius: GUIDE_ROUND, height: 64, justifyContent: "center", width: 64 }}>
        <Medal color={questMedalColor(rank)} size={32} weight="fill" />
      </View>
      <GText bold size={12} style={{ textAlign: "center" }}>
        {tc("{amount} baht", { amount: groupNumber(prize) })}
      </GText>
      <GText color={GUIDE.ink2} size={12} style={{ textAlign: "center" }}>
        {tc("Rank {rank}", { rank: label })}
      </GText>
    </View>
  );
}
