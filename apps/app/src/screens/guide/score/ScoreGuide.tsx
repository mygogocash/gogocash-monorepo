import { useEffect } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GuideSegmented } from "@mobile/design/guide/GuideBlocks";
import { GuideButton, GuideRoundButton, GuideSection } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import type { RatingRowHref, RatingViewModel } from "@mobile/rating/mapRatingToViewModel";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { fillPointsAndTier, fillProgressLabel, fillTier } from "@mobile/rating/ratingCopy";
import { ArrowLeft, UserPlus } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { LinkRow } from "../profileInfo/ProfileInfoGuideParts";
import { GUIDE_NAV_CLEARANCE } from "../wallet/WalletGuide";
import { SCORE_GUIDE_COPY as COPY } from "./scoreGuideCopy";
import { ScoreConfetti, ScoreLevelUpBanner } from "./ScoreGuideCelebration";
import { ScoreEarnTab } from "./ScoreGuideEarn";
import { SCORE_SWEEP_MS, ScoreGauge } from "./ScoreGuideGauge";
import { ScoreLevelsTab } from "./ScoreGuideLevels";
import { TierDot } from "./ScoreGuideMedal";
import { ScorePerksTab } from "./ScoreGuidePerks";
import { type ScoreGuideTabState, useScoreGuideTab } from "./scoreGuideTab";
import { useScoreLevelUp } from "./useScoreLevelUp";

export type ScoreGuideProps = {
  /** Whose level this is, so reaching a new one is celebrated once per account on this device ("" = never). */
  accountId?: string;
  onBack: () => void;
  onGo: (href: RatingRowHref) => void;
  onInvite: () => void;
  /** Pull to refresh on the page's own scroll: re-reads the rating. */
  onRefresh?: () => void;
  onRetry: () => void;
  refreshing?: boolean;
  status: "idle" | "loading" | "error" | "ready";
  /** The tab, when the screen holds it across the desktop line; left out, the guide keeps its own. */
  tabState?: ScoreGuideTabState;
  view: RatingViewModel;
};

/**
 * The level and distance lines rising in as the meter lands, so the eye goes
 * meter → level → how far to the next. Reduce Motion shows them in place.
 */
function useEnterAfterSweep() {
  const reducedMotion = useReducedMotion();
  const t = useSharedValue(reducedMotion ? 1 : 0);
  useEffect(() => {
    if (reducedMotion) return;
    t.value = withDelay(SCORE_SWEEP_MS * 0.7, withTiming(1, timingConfig(motion.duration.emphasis)));
  }, [reducedMotion, t]);
  return useAnimatedStyle(() => ({ opacity: t.value, transform: [{ translateY: motion.distance.enterY * (1 - t.value) }] }));
}

/** The score frame: the meter, the level, and the distance line that used to sit over the big green button. */
function ScoreFrame({ accountId, live, view }: { accountId: string; live: boolean; view: RatingViewModel }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const enter = useEnterAfterSweep();
  // Only the member's real rating counts: "idle" draws the demo ladder (no session
  // yet, test data), and recording its Bronze would fake a level-up a moment later.
  const reached = useScoreLevelUp({ accountId, ready: live, tier: view.tier, tiers: view.tiers });
  const line = view.nextTier
    ? fillPointsAndTier(tc(view.boostTitle), { points: view.pointsToNext, tier: tc(view.nextTier) })
    : fillTier(tc(view.boostTitle), tc(view.tier));
  return (
    <View style={styles.frame} testID="score-guide-frame">
      {reached ? <ScoreLevelUpBanner tier={reached} words={fillTier(tc(COPY.levelUp), tc(reached))} /> : null}
      <ScoreGauge max={view.maxScore} outOf={fillProgressLabel(tc(COPY.outOf), { current: view.score, max: view.maxScore })} score={view.score} tiers={view.tiers} />
      <Animated.View style={[styles.level, enter]}>
        <TierDot name={view.tier} />
        <GText bold size={20}>
          {tc(view.tier)}
        </GText>
      </Animated.View>
      <Animated.View style={enter}>
        <GText bold color={g.greenText} size={14} style={styles.center}>
          {line}
        </GText>
      </Animated.View>
      {reached ? <ScoreConfetti /> : null}
    </View>
  );
}

function StateBlock({ onRetry, status }: { onRetry: () => void; status: "loading" | "error" }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  if (status === "loading") {
    return (
      <View role="status" style={styles.state}>
        <GText color={g.ink2} size={14} style={styles.center}>
          {tc(COPY.loading)}
        </GText>
      </View>
    );
  }
  return (
    <View role="alert" style={styles.state}>
      <GText bold size={16} style={styles.center}>
        {tc(COPY.errorTitle)}
      </GText>
      <GText color={g.ink2} size={14} style={styles.center}>
        {tc(COPY.errorBody)}
      </GText>
      <GuideButton label={tc(COPY.retry)} onPress={onRetry} />
    </View>
  );
}

/**
 * My Rating Score, look B (owner, 2026-10-15/16): the section in the bar and the
 * page's name beneath, the score frame, three tabs (opening on Earn more points,
 * the tab the owner reviewed first), and the Personal Information "other pages" row.
 */
export function ScoreGuide({
  accountId = "",
  onBack,
  onGo,
  onInvite,
  onRefresh,
  onRetry,
  refreshing = false,
  status,
  tabState,
  view,
}: ScoreGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const ownTab = useScoreGuideTab();
  const { tab, setTab } = tabState ?? ownTab;
  // Loading and error never show the view model: it falls back to a demo score that is not the member's.
  const settled = status === "ready" || status === "idle";
  // The page draws edge to edge, so the bar clears the status bar itself.
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      contentContainerStyle={styles.scroll}
      refreshControl={onRefresh ? <RefreshControl onRefresh={onRefresh} progressViewOffset={insets.top} refreshing={refreshing} style={{ zIndex: 1 }} tintColor={g.greenText} /> : undefined}
      style={styles.screen}
      testID="score-guide-screen"
    >
      <View style={[styles.bar, { paddingTop: insets.top }]} testID="score-guide-bar">
        <GuideRoundButton accessibilityLabel={tc(COPY.back)} icon={ArrowLeft} onPress={onBack} />
        <GText bold size={16} style={styles.barWords}>
          {tc(COPY.section)}
        </GText>
        <View style={styles.side} />
      </View>
      <GText accessibilityRole="header" bold size={22} style={styles.title}>
        {tc(COPY.title)}
      </GText>
      {settled ? (
        <View style={styles.body}>
          <ScoreFrame accountId={accountId} live={status === "ready"} view={view} />
          <GuideSegmented
            onChange={setTab}
            options={[
              { label: tc(COPY.levels), value: "levels" },
              { label: tc(COPY.earn), value: "earn" },
              { label: tc(COPY.perks), value: "perks" },
            ]}
            value={tab}
          />
          {tab === "earn" ? <ScoreEarnTab onGo={onGo} view={view} /> : null}
          {tab === "levels" ? <ScoreLevelsTab onEarn={() => setTab("earn")} score={view.score} tier={view.tier} tiers={view.tiers} /> : null}
          {tab === "perks" ? <ScorePerksTab score={view.score} tiers={view.tiers} /> : null}
          <GuideSection title={tc(COPY.otherPages)}>
            <View style={styles.list}>
              <LinkRow icon={UserPlus} label={tc(COPY.invite)} onPress={onInvite} />
            </View>
          </GuideSection>
        </View>
      ) : (
        <StateBlock onRetry={onRetry} status={status} />
      )}
    </ScrollView>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    bar: { alignItems: "center", flexDirection: "row", gap: 8 },
    barWords: { flex: 1, textAlign: "center" },
    body: { gap: 24, marginTop: 16 },
    center: { textAlign: "center" },
    frame: { alignItems: "center", borderColor: g.line, borderRadius: 16, borderWidth: 1, gap: 2, paddingHorizontal: 16, paddingVertical: 20 },
    level: { alignItems: "center", flexDirection: "row", gap: 8, marginTop: 12 },
    list: { borderColor: g.line, borderRadius: 16, borderWidth: 1, overflow: "hidden" },
    screen: { backgroundColor: g.page, flex: 1 },
    scroll: { paddingBottom: GUIDE_NAV_CLEARANCE, paddingHorizontal: 16, paddingTop: 12 },
    side: { width: 44 },
    state: { gap: 12, marginTop: 32 },
    title: { marginTop: 8 },
  });
