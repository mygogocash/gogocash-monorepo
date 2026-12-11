import { useRouter } from "expo-router";

import { RewardedAdsSurface } from "@mobile/ads/RewardedAdsSurface";
import { rewardedAdPlatformClient } from "@mobile/ads/rewardedAdClient";
import { useRewardedAdsAllowance } from "@mobile/ads/useRewardedAdsAllowance";
import { isRewardedAdsEnabled } from "@mobile/config/featureFlags";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming } from "react-native-reanimated";

import { GuideSection, GuideShopNowButton } from "@mobile/design/guide/GuideControls";
import { GuideGradientFill } from "@mobile/design/guide/GuideGradient";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_BAND_STOPS, GUIDE_ON_BAND, GUIDE_ROUND, type GuidePalette, type GuideStop } from "@mobile/design/guide/guideTokens";
import { useAnimatedFraction } from "@mobile/design/guide/useCountUp";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import type { QuestPrize } from "@mobile/quest/questRankMapper";
import { useScreenFocused } from "@mobile/navigation/useScreenFocused";
import { HOME_TOP_BRANDS_HREF } from "@mobile/screens/home/homeSectionFocus";
import { CircleUserRound, CoinVertical, Info, PlayCircle, SealCheck, Storefront, Trophy, type IconComponent } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { radii, spacing } from "@mobile/theme/tokens";
import { useGuide } from "@mobile/design/guide/useGuide";

import { groupNumber, questPrizeBands, questPrizeTopRank, questTimelineMood, questTimelinePulseMs } from "./questGuideModel";

const DOT = 14;
/** The line fills from the round's start to today once, as the sheet opens. */
const LINE_FILL_MS = 900;
/** A soft Gold-light glint that runs along the filled part toward today's dot, then rests. */
const GLINT_WIDTH = 56;
const GLINT_REST_MS = 1400;
const GLINT_STOPS: readonly GuideStop[] = [
  [0, "rgba(255, 214, 102, 0)"],
  [0.5, "rgba(255, 214, 102, 0.85)"],
  [1, "rgba(255, 214, 102, 0)"],
];

/**
 * The round line: track, the part of the round gone by, and today's dot. It is
 * alive while the round runs (owner ask, 2026-10-18: "movement ... that time is
 * ending and continuing"): the filled part grows from the start to today as the
 * sheet opens, the dot sends out a soft ring on the shell's status pulse, and a
 * glint runs along the filled part toward it. In the last days the dot turns a
 * warmer Gold and pulses faster; once the round is over everything rests.
 * Loops run on the UI thread, pause while Quest is not on screen, and never
 * run under Reduce Motion (the line then simply sits at today).
 */
function QuestRoundLine({ daysLeft, endLabel, progress }: { daysLeft: number; endLabel: string; progress: number }) {
  const g = useGuide();
  const tc = useCopy();
  const reducedMotion = useReducedMotion();
  const focused = useScreenFocused();
  const mood = questTimelineMood(daysLeft);
  const pulseMs = questTimelinePulseMs(mood);
  const live = !reducedMotion && focused && pulseMs !== null;
  const dotColor = mood === "urgent" ? g.gold : g.goldLight;
  const width = useSharedValue(0);
  const filled = useAnimatedFraction(progress, { durationMs: LINE_FILL_MS });
  const pulse = useSharedValue(0);
  const glint = useSharedValue(0);

  useEffect(() => {
    if (!live || pulseMs === null) return;
    pulse.value = 0;
    glint.value = 0;
    pulse.value = withRepeat(withTiming(1, timingConfig(pulseMs)), -1, false);
    glint.value = withDelay(LINE_FILL_MS, withRepeat(withDelay(GLINT_REST_MS, withTiming(1, timingConfig(motion.duration.shimmer, "standard"))), -1, false));
    return () => {
      cancelAnimation(pulse);
      cancelAnimation(glint);
    };
  }, [glint, live, pulse, pulseMs]);

  // Until the track is measured the fill stays hidden (it would otherwise paint full for a frame).
  const fillStyle = useAnimatedStyle(() => ({
    opacity: width.value > 0 ? 1 : 0,
    transform: [{ translateX: (filled.value - 1) * width.value }],
  }));
  const dotStyle = useAnimatedStyle(() => ({ transform: [{ translateX: filled.value * width.value }] }));
  const ringStyle = useAnimatedStyle(() => ({
    opacity: 0.6 * (1 - pulse.value),
    transform: [{ translateX: filled.value * width.value }, { scale: 1 + 1.6 * pulse.value }],
  }));
  // The glint lives inside the fill (which sits shifted left by the part not yet gone by), so it
  // starts just before the fill's visible start and ends past today.
  const glintStyle = useAnimatedStyle(() => {
    const gone = filled.value * width.value;
    return { transform: [{ translateX: width.value - gone - GLINT_WIDTH + glint.value * (gone + GLINT_WIDTH) }] };
  });
  const dot = { borderRadius: GUIDE_ROUND, height: DOT, left: 0, marginLeft: -DOT / 2, marginTop: -DOT / 2, position: "absolute", top: "50%", width: DOT } as const;

  return (
    <View
      accessibilityLabel={tc("Round ends {date}", { date: endLabel })}
      accessibilityRole="progressbar"
      // RN's cross-platform aria-value* (0.71+); react-native-web drops accessibilityValue.
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={Math.round(progress * 100)}
      onLayout={(event) => {
        width.value = event.nativeEvent.layout.width;
      }}
      style={{ backgroundColor: g.onBandTrack, borderRadius: GUIDE_ROUND, height: 6 }}
      testID="guide-quest-timeline"
    >
      <View style={[StyleSheet.absoluteFill, { borderRadius: GUIDE_ROUND, overflow: "hidden" }]}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: GUIDE_ON_BAND.white, borderRadius: GUIDE_ROUND, overflow: "hidden" }, fillStyle]}>
          {live ? (
            <Animated.View style={[{ bottom: 0, left: 0, position: "absolute", top: 0, width: GLINT_WIDTH }, glintStyle]} testID="guide-quest-timeline-shimmer">
              <GuideGradientFill angle={90} stops={GLINT_STOPS} />
            </Animated.View>
          ) : null}
        </Animated.View>
      </View>
      {live ? <Animated.View style={[dot, { backgroundColor: dotColor, pointerEvents: "none" }, ringStyle]} testID="guide-quest-timeline-pulse" /> : null}
      <Animated.View style={[dot, { backgroundColor: dotColor, boxShadow: `0px 0px 0px 3px ${g.onBandRing}` }, dotStyle]} testID="guide-quest-timeline-dot" />
    </View>
  );
}

/** How to earn points, the band half: "1 บาท = 1 คะแนน" (owner, 2026-10-22) and the round line with today's dot. */
export function QuestHowBand({ daysLeft, endLabel, progress, startLabel }: { daysLeft: number; endLabel: string; progress: number; startLabel: string }) {
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={{ alignItems: "center", gap: 16, paddingVertical: 8 }}>
      <GText bold color={g.white} numberOfLines={1} size={28} style={{ textAlign: "center" }}>
        {tc("1 Baht")}{" "}
        <GText bold color={g.goldLight} size={28}>
          {tc("= 1 Point")}
        </GText>
      </GText>
      <View style={{ alignSelf: "stretch", gap: 8 }}>
        <QuestRoundLine daysLeft={daysLeft} endLabel={endLabel} progress={progress} />
        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <GText color={g.onBandWords} size={12}>
            {tc("Starts {date}", { date: startLabel })}
          </GText>
          <GText color={g.onBandWords} size={12}>
            {tc("Round ends {date}", { date: endLabel })}
          </GText>
        </View>
      </View>
    </View>
  );
}

type WayTag = { label: string; tone: "amber" | "grey" | "green" };
function tagColors(g: GuidePalette) {
  return {
    amber: { bg: g.amberBg, words: g.amber },
    green: { bg: g.tint, words: g.green },
    grey: { bg: g.surface, words: g.ink2 },
  } as const;
}

/** One step of the timeline: 44 Tint circle, a dashed Line down to the next step, title + tag, one line under. */
function Way({ icon: Icon, line, tag, title }: { icon: IconComponent; line: string; tag: WayTag; title: string }) {
  const g = useGuide();
  const colors = tagColors(g)[tag.tone];
  return (
    <View style={{ flexDirection: "row", gap: 12, paddingBottom: 20 }}>
      <View style={{ borderColor: g.line, borderLeftWidth: 2, borderStyle: "dashed", bottom: 0, left: 21, position: "absolute", top: 44 }} />
      <View style={{ alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 44, justifyContent: "center", width: 44 }}>
        <Icon color={g.green} size={24} />
      </View>
      <View style={{ flex: 1, gap: 2, paddingTop: 2 }}>
        <View style={{ alignItems: "center", flexDirection: "row", gap: 8, justifyContent: "space-between" }}>
          <GText bold size={16} style={{ flexShrink: 1 }}>
            {title}
          </GText>
          <View style={{ alignItems: "center", backgroundColor: colors.bg, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 22, justifyContent: "center", paddingHorizontal: 8 }}>
            <GText bold color={colors.words} size={12}>
              {tag.label}
            </GText>
          </View>
        </View>
        <GText color={g.ink2} size={14}>
          {line}
        </GText>
      </View>
    </View>
  );
}

/** A line of the worked example: what, a quiet note, and the points at a fixed 40 on the right. */
function ExampleLine({ label, note, value }: { label: string; note: string; value: string }) {
  const g = useGuide();
  return (
    <View style={{ flexDirection: "row", gap: 8, justifyContent: "space-between", paddingVertical: 8 }}>
      <GText color={g.ink2} size={14} style={{ flexShrink: 1 }}>
        {label}
      </GText>
      <View style={{ flexDirection: "row", gap: 12 }}>
        <GText color={g.ink3} size={12}>
          {note}
        </GText>
        <GText bold size={14} style={{ textAlign: "right", width: 40 }}>
          {value}
        </GText>
      </View>
    </View>
  );
}

/**
 * Rewarded ads pay bonus points (bonus coins until 11 Dec 2026), which never
 * count toward the quest's points or rank (founder, 11 Nov 2026, option A;
 * AdMob does not allow ad rewards that turn into cash). So ads are their own
 * section, not a way to earn quest points, and only when an ad can run for
 * this member, with the server's numbers.
 */
function QuestHowAdsNote() {
  return (
    <RewardedAdsSurface client={rewardedAdPlatformClient} enabled={isRewardedAdsEnabled()}>
      <QuestHowAdsNoteLive />
    </RewardedAdsSurface>
  );
}

function QuestHowAdsNoteLive() {
  const tc = useCopy();
  const allowance = useRewardedAdsAllowance();
  if (!allowance) return null;
  return (
    <GuideSection title={tc("Bonus points")}>
      <Way
        icon={PlayCircle}
        line={
          allowance.pointsPerAd === 1
            ? tc("+1 bonus point each time. It doesn't count toward your rank.")
            : tc("+{points} bonus points each time. They don't count toward your rank.", { points: allowance.pointsPerAd })
        }
        tag={{ label: tc("Up to {count} a day", { count: allowance.dailyCap }), tone: "grey" }}
        title={tc("Watch ads")}
      />
    </GuideSection>
  );
}

/**
 * How to earn points, the white half (drawing "Quest how-to"). The cash line follows the quest's own prizes, and is
 * left out when it has none. `onLeave` runs before Shop now navigates, so the sheet holding this closes first.
 */
export function QuestHowSheet({ onLeave, prizes }: { onLeave?: () => void; prizes: readonly QuestPrize[] }) {
  const g = useGuide();
  const tc = useCopy();
  const router = useRouter();
  const bands = questPrizeBands(prizes);
  const unlimited: WayTag = { label: tc("No limit"), tone: "green" };
  return (
    <>
      <GuideSection title={tc("3 ways to earn points")}>
        <View>
          <Way
            icon={Storefront}
            line={tc("1 point per 1 baht, counted when the brand approves the order")}
            tag={{ label: tc("Every order"), tone: "grey" }}
            title={tc("Shop through GoGoCash")}
          />
          <Way
            icon={SealCheck}
            line={tc("Extra +50 points, once per brand")}
            tag={{ label: tc("Once"), tone: "amber" }}
            title={tc("Shop a listed brand for the first time")}
          />
          <Way icon={CircleUserRound} line={tc("+50 points per friend")} tag={unlimited} title={tc("Invite friends")} />
          {bands.length > 0 ? (
            <View style={{ flexDirection: "row", gap: 12 }}>
              <View style={{ alignItems: "center", backgroundColor: g.amberBg, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 44, justifyContent: "center", width: 44 }}>
                <Trophy color={g.gold} size={24} weight="fill" />
              </View>
              <View style={{ flex: 1, gap: 2, paddingTop: 2 }}>
                <GText bold size={16}>
                  {tc("Finish in the top {count} to win cash", { count: questPrizeTopRank(prizes) })}
                </GText>
                <GText color={g.ink2} size={14}>
                  {tc("When the round ends")}
                </GText>
                <View style={{ backgroundColor: g.surface, borderRadius: 12, gap: 8, marginTop: 8, padding: 12 }}>
                  {bands.map((band) => (
                    <View key={band.label} style={{ flexDirection: "row", justifyContent: "space-between" }}>
                      <GText color={g.ink2} size={14}>
                        {tc("Rank {rank}", { rank: band.label })}
                      </GText>
                      <GText bold size={14}>
                        {tc("{amount} baht", { amount: groupNumber(band.prize) })}
                      </GText>
                    </View>
                  ))}
                </View>
              </View>
            </View>
          ) : null}
        </View>
      </GuideSection>
      <QuestHowAdsNote />
      <GuideSection title={tc("How points add up")}>
        <View style={{ borderColor: g.line, borderRadius: 16, borderWidth: 1, padding: 16 }}>
          <ExampleLine label={tc("{brand} order (approved)", { brand: "Shopee" })} note="฿500" value="500" />
          <ExampleLine label={tc("Shop {brand} for the first time", { brand: "Shopee" })} note={tc("Once")} value="+50" />
          <View style={{ borderTopColor: g.line, borderTopWidth: 1, flexDirection: "row", justifyContent: "space-between", marginTop: 4, paddingTop: 12 }}>
            <GText bold size={14}>
              {tc("Total")}
            </GText>
            <View style={{ alignItems: "center", flexDirection: "row", gap: 4 }}>
              <CoinVertical color={g.gold} size={20} weight="fill" />
              <GText bold color={g.greenText} size={16}>
                {tc("{points} points", { points: 550 })}
              </GText>
            </View>
          </View>
        </View>
      </GuideSection>
      <View style={{ backgroundColor: g.surface, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12 }}>
        <View style={{ alignItems: "center", flexDirection: "row", gap: 8 }}>
          <Info color={g.ink} size={16} />
          <GText bold size={14}>
            {tc("Good to know")}
          </GText>
        </View>
        <View style={{ marginTop: 4 }}>
          {[tc("Tasks reset at the start of each month"), tc("Shopping points arrive when the brand approves the order"), tc("Names on the leaderboard are shortened for privacy")].map(
            (note) => (
              <View key={note} style={{ flexDirection: "row", marginTop: 4 }}>
                <GText color={g.ink} size={16} style={{ paddingRight: 6, textAlign: "right", width: 20 }}>
                  •
                </GText>
                <GText color={g.ink2} size={14} style={{ flex: 1 }}>
                  {note}
                </GText>
              </View>
            ),
          )}
        </View>
      </View>
      <View style={{ marginTop: 16 }}>
        <GuideShopNowButton
          haptic="navigate"
          label={tc("Shop now")}
          onPress={() => {
            onLeave?.();
            router.push(HOME_TOP_BRANDS_HREF as never);
          }}
        />
      </View>
    </>
  );
}

/** The sheet's top edge from the top of the screen, where the other tall guide sheets stand. */
const HOW_SHEET_TOP = 120;

/**
 * "How to earn points" in a sheet (founder decision, 8 Nov 2026, option A): the "?" beside History opens it over
 * whichever tab is showing, and closing it leaves that tab as it was. The band half keeps its green on a card at the
 * top (its words are drawn for the band), then the white half. A tall GuideSheet scrolls its body, as this is long.
 */
export function QuestHowToEarnSheet({
  daysLeft,
  endLabel,
  onClose,
  prizes,
  progress,
  startLabel,
  visible,
}: {
  daysLeft: number;
  endLabel: string;
  onClose: () => void;
  prizes: readonly QuestPrize[];
  progress: number;
  startLabel: string;
  visible: boolean;
}) {
  const tc = useCopy();
  return (
    <GuideSheet fromTop={HOW_SHEET_TOP} onClose={onClose} testID="guide-quest-how-sheet" title={tc("How to earn points")} visible={visible}>
      {/* The page's own 32 between sections, as the tab had. */}
      <View style={{ gap: spacing.xl }} testID="guide-quest-how-body">
        <View style={{ borderRadius: radii.md, overflow: "hidden", padding: spacing.md }} testID="guide-quest-how-band">
          <GuideGradientFill stops={GUIDE_BAND_STOPS} />
          <QuestHowBand daysLeft={daysLeft} endLabel={endLabel} progress={progress} startLabel={startLabel} />
        </View>
        <QuestHowSheet onLeave={onClose} prizes={prizes} />
      </View>
    </GuideSheet>
  );
}
