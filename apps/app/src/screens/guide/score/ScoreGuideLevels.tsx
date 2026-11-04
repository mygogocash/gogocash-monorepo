import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { GuideSection } from "@mobile/design/guide/GuideControls";
import { GuideSheet, GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { ratingBenefitCopy } from "@mobile/rating/ratingBenefits";
import { RATING_TIER_RANGE_TEMPLATE, fillProgressLabel, fillRowPoints } from "@mobile/rating/ratingCopy";
import type { UserRatingTier } from "@mobile/rating/types";
import { Check, ChevronRight } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { SCORE_GUIDE_COPY as COPY } from "./scoreGuideCopy";
import { TierMedal } from "./ScoreGuideMedal";
import { scoreLadderFill, scoreSheetPerks, scoreTierIndex, scoreTierStatus, type ScoreTierStatus } from "./scoreGuideModel";

const CIRCLE = 52;

/** Tint tag: Green words on the pale mint. */
export function ScoreTag({ words }: { words: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={styles.tag}>
      <GText bold color={g.green} size={12}>
        {words}
      </GText>
    </View>
  );
}

/** "Your level" for the member's own, "41 more points" for any level above them, nothing for one behind. */
export function useStatusWords(): (status: ScoreTierStatus) => string | null {
  const tc = useCopy();
  return (status) => {
    if (status.kind === "current") return tc(COPY.yourLevel);
    if (status.kind === "passed") return null;
    return fillRowPoints(tc(COPY.morePoints), status.points);
  };
}

/** The level's pop-up: its medal and range, how far away, every perk there (the ones the member lacks marked New). */
function LevelSheet({
  current,
  index,
  onClose,
  onEarn,
  score,
  tiers,
}: {
  current: number;
  index: number;
  onClose: () => void;
  onEarn: () => void;
  score: number;
  tiers: readonly UserRatingTier[];
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const statusWords = useStatusWords();
  const tier = tiers[index];
  const words = statusWords(scoreTierStatus(tiers, index, score));
  return (
    <GuideSheet onClose={onClose} testID="score-guide-level-sheet" title={tc(tier.name)} visible>
      <View style={styles.sheetHero}>
        <View style={[styles.disc, styles.disc56]}>
          <TierMedal name={tier.name} size={28} />
        </View>
        <View style={styles.sheetHeroWords}>
          <GText color={g.ink2} size={14}>
            {fillProgressLabel(tc(RATING_TIER_RANGE_TEMPLATE), { current: tier.min_score, max: tier.max_score })}
          </GText>
          {words ? <ScoreTag words={words} /> : null}
        </View>
      </View>
      <View style={styles.perks}>
        <GText bold size={14}>
          {tc(COPY.perksHere)}
        </GText>
        {scoreSheetPerks(tiers, index, current).map((perk) => (
          <View key={perk.key} style={styles.perkRow}>
            <Check color={g.green} size={20} />
            <GText size={14} style={styles.grow}>
              {tc(ratingBenefitCopy(perk.key) ?? perk.key)}
            </GText>
            {perk.isNew ? <ScoreTag words={tc(COPY.isNew)} /> : null}
          </View>
        ))}
      </View>
      <MotionPressable hoverLift={false} accessibilityLabel={tc(COPY.howToEarn)} accessibilityRole="link" onPress={onEarn} style={styles.link}>
        <GText color={g.greenText} size={14}>
          {tc(COPY.howToEarn)}
        </GText>
        <ChevronRight color={g.greenText} size={16} />
      </MotionPressable>
    </GuideSheet>
  );
}

/**
 * Levels tab, "A with icon C" (owner, 2026-10-16): the levels as medals on one
 * step line, Green up to where the member is, their own circle ringed; a tap
 * opens that level's pop-up.
 */
export function ScoreLevelsTab({ onEarn, score, tier, tiers }: { onEarn: () => void; score: number; tier: string; tiers: readonly UserRatingTier[] }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const [open, setOpen] = useState<number | null>(null);
  const current = scoreTierIndex(tiers, tier);
  const fill = scoreLadderFill(tiers, score);
  const edge = tiers.length > 0 ? 50 / tiers.length : 0;
  return (
    <GuideSection title={tc(COPY.levels)}>
      <View style={styles.card} testID="score-guide-ladder">
        <View style={styles.ladder}>
          <View style={[styles.line, { left: `${edge}%`, right: `${edge}%` }]} />
          <View style={[styles.line, styles.lineFill, { left: `${edge}%`, width: `${(100 - 2 * edge) * fill}%` }]} />
          {tiers.map((level, index) => {
            const mine = index === current;
            const range = fillProgressLabel(tc(RATING_TIER_RANGE_TEMPLATE), { current: level.min_score, max: level.max_score });
            return (
              <MotionPressable
                hoverLift={false}
                accessibilityLabel={`${tc(level.name)} ${range}`}
                accessibilityRole="button"
                aria-current={mine ? "true" : undefined}
                key={level.name}
                onPress={() => setOpen(index)}
                style={styles.step}
              >
                <View style={[styles.circle, mine ? styles.circleMine : null]}>
                  <TierMedal name={level.name} size={32} />
                </View>
                <GText bold={mine} size={14}>
                  {tc(level.name)}
                </GText>
                <GText color={g.ink2} size={12}>
                  {String(level.min_score)}
                </GText>
              </MotionPressable>
            );
          })}
        </View>
        <GText color={g.ink3} size={12} style={styles.hint}>
          {tc(COPY.tapHint)}
        </GText>
      </View>
      <GuideSheetPresence>{open !== null && tiers[open] ? (
        <LevelSheet
          current={current}
          index={open}
          onClose={() => setOpen(null)}
          onEarn={() => {
            setOpen(null);
            onEarn();
          }}
          score={score}
          tiers={tiers}
        />
      ) : null}</GuideSheetPresence>
    </GuideSection>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    card: { borderColor: g.line, borderRadius: 16, borderWidth: 1, gap: 16, paddingBottom: 16, paddingHorizontal: 8, paddingTop: 20 },
    circle: {
      alignItems: "center",
      backgroundColor: g.card,
      borderColor: g.line,
      borderRadius: GUIDE_ROUND,
      borderWidth: 1,
      height: CIRCLE,
      justifyContent: "center",
      width: CIRCLE,
    },
    circleMine: { backgroundColor: g.tint, borderColor: g.green, borderWidth: 2 },
    disc: { alignItems: "center", backgroundColor: g.surface, borderRadius: GUIDE_ROUND, justifyContent: "center" },
    disc56: { height: 56, width: 56 },
    grow: { flex: 1, minWidth: 0 },
    hint: { textAlign: "center" },
    ladder: { flexDirection: "row" },
    line: { backgroundColor: g.line, borderRadius: GUIDE_ROUND, height: 4, position: "absolute", top: CIRCLE / 2 - 2 },
    lineFill: { backgroundColor: g.green, right: undefined },
    link: { alignItems: "center", alignSelf: "flex-start", flexDirection: "row", gap: 2 },
    perkRow: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 44 },
    perks: { gap: 4 },
    sheetHero: { alignItems: "center", flexDirection: "row", gap: 12 },
    sheetHeroWords: { alignItems: "flex-start", gap: 4 },
    step: { alignItems: "center", flex: 1, gap: 4, minWidth: 0 },
    tag: { alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, height: 22, justifyContent: "center", paddingHorizontal: 8 },
  });
