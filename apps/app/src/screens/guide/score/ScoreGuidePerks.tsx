import { StyleSheet, View } from "react-native";

import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { ratingBenefitCopy } from "@mobile/rating/ratingBenefits";
import { fillTier } from "@mobile/rating/ratingCopy";
import type { UserRatingTier } from "@mobile/rating/types";
import { Banknote, Coins, Crown, Headset, Lightning, Lock, Sparkles, Star, Tag, Trophy, type IconComponent } from "@mobile/theme/icons";

import { SCORE_GUIDE_COPY as COPY } from "./scoreGuideCopy";
import { ScoreTag, useStatusWords } from "./ScoreGuideLevels";
import { TierMedal } from "./ScoreGuideMedal";
import { scorePerksByTier, scoreTierStatus } from "./scoreGuideModel";

/** Perk key → its icon (all already in the app's icon set). */
const PERK_ICON: Readonly<Record<string, IconComponent>> = {
  all_quests: Trophy,
  cashback_every_purchase: Coins,
  early_access: Lightning,
  exclusive_offers: Tag,
  exclusive_quests: Sparkles,
  priority_support: Headset,
  standard_payout: Banknote,
  vip_support: Crown,
};

/**
 * Perks tab, B (owner, 2026-10-16; Qantas): a block per level — medal, name and
 * where the member stands — listing only what that level adds. The member's own
 * level and the ones behind are white; levels still ahead are grey.
 */
export function ScorePerksTab({ score, tiers }: { score: number; tiers: readonly UserRatingTier[] }) {
  const tc = useCopy();
  const statusWords = useStatusWords();
  return (
    <View style={styles.blocks}>
      {scorePerksByTier(tiers).map(({ added, tier }, index) => {
        const status = scoreTierStatus(tiers, index, score);
        const open = status.kind === "current" || status.kind === "passed";
        const words = statusWords(status);
        return (
          <View key={tier.name} style={styles.block} testID={`score-guide-perks-${tier.name}`}>
            <View style={styles.head}>
              <TierMedal name={tier.name} size={24} />
              <GText accessibilityRole="header" bold size={16} style={styles.grow}>
                {tc(tier.name)}
              </GText>
              {status.kind === "current" && words ? <ScoreTag words={words} /> : null}
              {status.kind === "next" && words ? (
                <GText color={GUIDE.ink2} size={12}>
                  {words}
                </GText>
              ) : null}
              {status.kind === "locked" ? <Lock color={GUIDE.ink3} size={16} /> : null}
            </View>
            {index > 0 ? (
              <GText color={GUIDE.ink3} size={12}>
                {fillTier(tc(COPY.everythingIn), tc(tiers[index - 1].name))}
              </GText>
            ) : null}
            <View style={open ? styles.listOpen : styles.listLocked}>
              {added.map((key, at) => {
                const Icon = PERK_ICON[key] ?? Star;
                return (
                  <View key={key} style={[styles.row, at === added.length - 1 ? null : styles.rowEdge]}>
                    <Icon color={open ? GUIDE.green : GUIDE.ink3} size={20} />
                    <GText color={open ? GUIDE.ink : GUIDE.ink2} size={14} style={styles.grow}>
                      {tc(ratingBenefitCopy(key) ?? key)}
                    </GText>
                  </View>
                );
              })}
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: 8 },
  blocks: { gap: 24 },
  grow: { flex: 1, minWidth: 0 },
  head: { alignItems: "center", flexDirection: "row", gap: 8 },
  listLocked: { backgroundColor: GUIDE.surface, borderRadius: 16, overflow: "hidden" },
  listOpen: { borderColor: GUIDE.line, borderRadius: 16, borderWidth: 1, overflow: "hidden" },
  row: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 48, paddingHorizontal: 16, paddingVertical: 4 },
  rowEdge: { borderBottomColor: GUIDE.line, borderBottomWidth: 1 },
});
