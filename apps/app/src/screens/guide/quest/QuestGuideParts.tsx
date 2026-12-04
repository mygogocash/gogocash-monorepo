import { useState, type ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { GuideGradientFill } from "@mobile/design/guide/GuideGradient";
import { guideGradientTopEdge } from "@mobile/design/guide/guideGradientEdge";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_BAND_STOPS, GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import type { QuestPrize } from "@mobile/quest/questRankMapper";
import { Medal } from "@mobile/theme/icons";
import { useGuide } from "@mobile/design/guide/useGuide";

import { groupNumber, questAvatarLetter, questPrizeForRank, type QuestRankDisplayRow } from "./questGuideModel";

/** The round's own name; the quest payload carries no title yet. */
export const QUEST_GUIDE_TITLE = "Shop & Get Bonus";

/**
 * Medal colours by place: gold, silver, bronze, then Green. The caller passes
 * its own palette, so this stays a plain function, not a hook.
 */
export function questMedalColor(g: GuidePalette, rank: number): string {
  if (rank === 1) return g.gold;
  if (rank === 2) return g.silver;
  if (rank === 3) return g.bronze;
  return g.green;
}

/** The band's gradient angle (GuideGradientFill's default). */
const BAND_ANGLE = 135;
/** How far the band's green runs up past its top; a pull never stretches this far. */
const BAND_OVERSCROLL = 1000;

/**
 * More band above the band, seen only when a pull drags the page down past its
 * top: pull to refresh then shows green under the white spinner, not a white
 * gap. It continues the band's own top edge, so no seam shows.
 */
function QuestBandOverscroll({ size }: { size: { height: number; width: number } | null }) {
  return (
    <View
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={{ bottom: "100%", height: BAND_OVERSCROLL, left: 0, pointerEvents: "none", position: "absolute", right: 0 }}
      testID="guide-quest-band-overscroll"
    >
      <GuideGradientFill angle={90} stops={guideGradientTopEdge(GUIDE_BAND_STOPS, BAND_ANGLE, size?.width ?? 0, size?.height ?? 0)} />
    </View>
  );
}

/** The green band at the top of every Quest page: 16 16 48 inside, 16 between. */
export function QuestBand({ children }: { children: ReactNode }) {
  // The band runs under the status bar; its content starts below it.
  const insets = useSafeAreaInsets();
  const [size, setSize] = useState<{ height: number; width: number } | null>(null);
  return (
    <View>
      <QuestBandOverscroll size={size} />
      <View
        onLayout={(event) => {
          const { height, width } = event.nativeEvent.layout;
          if (!size || size.height !== height || size.width !== width) setSize({ height, width });
        }}
        style={{ gap: 16, overflow: "hidden", paddingBottom: 48, paddingHorizontal: 16, paddingTop: insets.top + 16 }}
      >
        <GuideGradientFill angle={BAND_ANGLE} stops={GUIDE_BAND_STOPS} />
        {children}
      </View>
    </View>
  );
}

/** The white sheet that rides 24 up over the band: 24 top corners, 32 16 0 inside, 32 between sections. */
export function QuestSheet({ children }: { children: ReactNode }) {
  const g = useGuide();
  return (
    <View
      style={{
        backgroundColor: g.page,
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
  const g = useGuide();
  return (
    <View style={{ alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 40, justifyContent: "center", width: 40 }}>
      <GText bold color={g.greenText} size={16}>
        {questAvatarLetter(name)}
      </GText>
    </View>
  );
}

/**
 * A leaderboard row: place (a medal for 1–3 when `medals`), avatar, the
 * shortened name with the prize under it, points on the right.
 */
export function QuestRankRow({
  medals = false,
  prizes,
  rank,
  row,
}: {
  medals?: boolean;
  prizes: readonly QuestPrize[];
  rank: number;
  row: QuestRankDisplayRow;
}) {
  const g = useGuide();
  const tc = useCopy();
  const prize = questPrizeForRank(prizes, rank);
  return (
    <View style={{ alignItems: "center", flexDirection: "row", gap: 12, padding: 12 }}>
      <View style={{ alignItems: "center", width: 22 }}>
        {medals && rank <= 3 ? (
          <Medal color={questMedalColor(g, rank)} size={24} weight="fill" />
        ) : (
          <GText bold color={g.ink2} size={14} style={{ textAlign: "center", width: 22 }}>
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
          <GText bold color={g.greenText} size={12}>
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
  const g = useGuide();
  const tc = useCopy();
  const height = kind === "board" ? 41 : 45;
  return (
    <MotionPressable
      hoverLift={false}
      pressScale={motion.scale.subtlePress}
      accessibilityLabel={tc("See all ranks")}
      accessibilityRole="button"
      hitSlop={{ bottom: Math.max(0, (44 - height) / 2), top: Math.max(0, (44 - height) / 2) }}
      onPress={onPress}
      pressedTint={g.surface}
      style={{
        alignItems: "center",
        backgroundColor: "transparent",
        borderTopColor: g.line,
        borderTopWidth: 1,
        flexDirection: "row",
        gap: 8,
        height,
        justifyContent: "center",
        marginTop: kind === "board" ? 4 : 0,
      }}
    >
      <View style={{ alignItems: "center", backgroundColor: g.surface, borderRadius: GUIDE_ROUND, height: 24, justifyContent: "center", paddingHorizontal: 12 }}>
        <GText bold color={g.ink2} size={14}>
          ···
        </GText>
      </View>
      <GText bold color={g.greenText} size={14}>
        {tc("See all ranks")}
      </GText>
    </MotionPressable>
  );
}

/** Ranks 1–10 in a sheet, medals for the top three, a Line between rows. */
export function QuestRanksSheet({
  onClose,
  prizes,
  rows,
  visible,
}: {
  onClose: () => void;
  prizes: readonly QuestPrize[];
  rows: readonly QuestRankDisplayRow[];
  visible: boolean;
}) {
  const g = useGuide();
  const tc = useCopy();
  const top = rows.slice(0, 10);
  return (
    <GuideSheet onClose={onClose} title={tc("Ranks 1–10")} visible={visible}>
      <ScrollView style={{ maxHeight: 520 }} testID="guide-quest-ranks-sheet">
        {top.map((row, index) => (
          <View key={row.key} style={{ borderBottomColor: g.line, borderBottomWidth: index === top.length - 1 ? 0 : 1 }}>
            <QuestRankRow medals prizes={prizes} rank={index + 1} row={row} />
          </View>
        ))}
      </ScrollView>
    </GuideSheet>
  );
}

/** One prize medal's width on the board's prize row. */
export const QUEST_PRIZE_MEDAL_WIDTH = 72;

/** 64 Surface circle with a 32 medal, the prize and the place under it (prize row on the board). */
export function QuestPrizeMedal({ label, prize, rank }: { label: string; prize: number; rank: number }) {
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={{ alignItems: "center", flexShrink: 0, gap: 8, width: QUEST_PRIZE_MEDAL_WIDTH }}>
      <View style={{ alignItems: "center", backgroundColor: g.surface, borderRadius: GUIDE_ROUND, height: 64, justifyContent: "center", width: 64 }}>
        <Medal color={questMedalColor(g, rank)} size={32} weight="fill" />
      </View>
      {/* Both labels span the medal's width: shrink-wrapped, Android measured "700 baht" one line
          wide and drew it wider in bold, so "baht" wrapped out of view (device review, 2026-10-23). */}
      <GText bold size={12} style={{ alignSelf: "stretch", textAlign: "center" }}>
        {tc("{amount} baht", { amount: groupNumber(prize) })}
      </GText>
      <GText color={g.ink2} size={12} style={{ alignSelf: "stretch", textAlign: "center" }}>
        {tc("Rank {rank}", { rank: label })}
      </GText>
    </View>
  );
}
