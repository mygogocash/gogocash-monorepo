import { useRouter } from "expo-router";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming } from "react-native-reanimated";

import { GuideSection, GuideShopNowButton } from "@mobile/design/guide/GuideControls";
import { GuideGradientFill } from "@mobile/design/guide/GuideGradient";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE, GUIDE_ROUND, type GuideStop } from "@mobile/design/guide/guideTokens";
import { useAnimatedFraction } from "@mobile/design/guide/useCountUp";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { useScreenFocused } from "@mobile/navigation/useScreenFocused";
import { HOME_TOP_BRANDS_HREF } from "@mobile/screens/home/homeSectionFocus";
import { CircleUserRound, CoinVertical, Info, PlayCircle, SealCheck, Storefront, Trophy, type IconComponent } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";

import { QUEST_GUIDE_PRIZE_BANDS, groupNumber, questTimelineMood, questTimelinePulseMs } from "./questGuideModel";

const DOT = 14;
/** The line fills from the round's start to today once, as the tab opens. */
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
 * tab opens, the dot sends out a soft ring on the shell's status pulse, and a
 * glint runs along the filled part toward it. In the last days the dot turns a
 * warmer Gold and pulses faster; once the round is over everything rests.
 * Loops run on the UI thread, pause while Quest is not on screen, and never
 * run under Reduce Motion (the line then simply sits at today).
 */
function QuestRoundLine({ daysLeft, endLabel, progress }: { daysLeft: number; endLabel: string; progress: number }) {
  const tc = useCopy();
  const reducedMotion = useReducedMotion();
  const focused = useScreenFocused();
  const mood = questTimelineMood(daysLeft);
  const pulseMs = questTimelinePulseMs(mood);
  const live = !reducedMotion && focused && pulseMs !== null;
  const dotColor = mood === "urgent" ? GUIDE.gold : GUIDE.goldLight;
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
      style={{ backgroundColor: GUIDE.onBandTrack, borderRadius: GUIDE_ROUND, height: 6 }}
      testID="guide-quest-timeline"
    >
      <View style={[StyleSheet.absoluteFill, { borderRadius: GUIDE_ROUND, overflow: "hidden" }]}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: GUIDE.white, borderRadius: GUIDE_ROUND, overflow: "hidden" }, fillStyle]}>
          {live ? (
            <Animated.View style={[{ bottom: 0, left: 0, position: "absolute", top: 0, width: GLINT_WIDTH }, glintStyle]} testID="guide-quest-timeline-shimmer">
              <GuideGradientFill angle={90} stops={GLINT_STOPS} />
            </Animated.View>
          ) : null}
        </Animated.View>
      </View>
      {live ? <Animated.View style={[dot, { backgroundColor: dotColor, pointerEvents: "none" }, ringStyle]} testID="guide-quest-timeline-pulse" /> : null}
      <Animated.View style={[dot, { backgroundColor: dotColor, boxShadow: `0px 0px 0px 3px ${GUIDE.onBandRing}` }, dotStyle]} testID="guide-quest-timeline-dot" />
    </View>
  );
}

/** How tab, the band half: "ช้อป 1 บาท = 1 คะแนน" and the round line with today's dot. */
export function QuestHowBand({ daysLeft, endLabel, progress, startLabel }: { daysLeft: number; endLabel: string; progress: number; startLabel: string }) {
  const tc = useCopy();
  return (
    <View style={{ alignItems: "center", gap: 16, paddingVertical: 8 }}>
      <GText bold color={GUIDE.white} numberOfLines={1} size={28} style={{ textAlign: "center" }}>
        {tc("Shop 1 baht")}{" "}
        <GText bold color={GUIDE.goldLight} size={28}>
          {tc("= 1 point")}
        </GText>
      </GText>
      <View style={{ alignSelf: "stretch", gap: 8 }}>
        <QuestRoundLine daysLeft={daysLeft} endLabel={endLabel} progress={progress} />
        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <GText color={GUIDE.onBandWords} size={12}>
            {tc("Starts {date}", { date: startLabel })}
          </GText>
          <GText color={GUIDE.onBandWords} size={12}>
            {tc("Round ends {date}", { date: endLabel })}
          </GText>
        </View>
      </View>
    </View>
  );
}

type WayTag = { label: string; tone: "amber" | "grey" | "green" };
const TAG_COLORS = {
  amber: { bg: GUIDE.amberBg, words: GUIDE.amber },
  green: { bg: GUIDE.tint, words: GUIDE.green },
  grey: { bg: GUIDE.surface, words: GUIDE.ink2 },
} as const;

/** One step of the timeline: 44 Tint circle, a dashed Line down to the next step, title + tag, one line under. */
function Way({ icon: Icon, line, tag, title }: { icon: IconComponent; line: string; tag: WayTag; title: string }) {
  const colors = TAG_COLORS[tag.tone];
  return (
    <View style={{ flexDirection: "row", gap: 12, paddingBottom: 20 }}>
      <View style={{ borderColor: GUIDE.line, borderLeftWidth: 2, borderStyle: "dashed", bottom: 0, left: 21, position: "absolute", top: 44 }} />
      <View style={{ alignItems: "center", backgroundColor: GUIDE.tint, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 44, justifyContent: "center", width: 44 }}>
        <Icon color={GUIDE.green} size={24} />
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
        <GText color={GUIDE.ink2} size={14}>
          {line}
        </GText>
      </View>
    </View>
  );
}

/** A line of the worked example: what, a quiet note, and the points at a fixed 40 on the right. */
function ExampleLine({ label, note, value }: { label: string; note: string; value: string }) {
  return (
    <View style={{ flexDirection: "row", gap: 8, justifyContent: "space-between", paddingVertical: 8 }}>
      <GText color={GUIDE.ink2} size={14} style={{ flexShrink: 1 }}>
        {label}
      </GText>
      <View style={{ flexDirection: "row", gap: 12 }}>
        <GText color={GUIDE.ink3} size={12}>
          {note}
        </GText>
        <GText bold size={14} style={{ textAlign: "right", width: 40 }}>
          {value}
        </GText>
      </View>
    </View>
  );
}

/** How tab, the sheet half (drawing "Quest how-to"). */
export function QuestHowSheet() {
  const tc = useCopy();
  const router = useRouter();
  const unlimited: WayTag = { label: tc("No limit"), tone: "green" };
  return (
    <>
      <GuideSection title={tc("4 ways to earn points")}>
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
          <Way icon={PlayCircle} line={tc("+10 points each time")} tag={unlimited} title={tc("Watch ads")} />
          <Way icon={CircleUserRound} line={tc("+50 points per friend")} tag={unlimited} title={tc("Invite friends")} />
          <View style={{ flexDirection: "row", gap: 12 }}>
            <View style={{ alignItems: "center", backgroundColor: GUIDE.amberBg, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 44, justifyContent: "center", width: 44 }}>
              <Trophy color={GUIDE.gold} size={24} weight="fill" />
            </View>
            <View style={{ flex: 1, gap: 2, paddingTop: 2 }}>
              <GText bold size={16}>
                {tc("Finish in the top 10 to win cash")}
              </GText>
              <GText color={GUIDE.ink2} size={14}>
                {tc("When the round ends")}
              </GText>
              <View style={{ backgroundColor: GUIDE.surface, borderRadius: 12, gap: 8, marginTop: 8, padding: 12 }}>
                {QUEST_GUIDE_PRIZE_BANDS.map((band) => (
                  <View key={band.label} style={{ flexDirection: "row", justifyContent: "space-between" }}>
                    <GText color={GUIDE.ink2} size={14}>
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
        </View>
      </GuideSection>
      <GuideSection title={tc("How points add up")}>
        <View style={{ borderColor: GUIDE.line, borderRadius: 16, borderWidth: 1, padding: 16 }}>
          <ExampleLine label={tc("{brand} order (approved)", { brand: "Shopee" })} note="฿500" value="500" />
          <ExampleLine label={tc("Shop {brand} for the first time", { brand: "Shopee" })} note={tc("Once")} value="+50" />
          <ExampleLine label={tc("Watch ads {count} times", { count: 3 })} note="3 × 10" value="+30" />
          <View style={{ borderTopColor: GUIDE.line, borderTopWidth: 1, flexDirection: "row", justifyContent: "space-between", marginTop: 4, paddingTop: 12 }}>
            <GText bold size={14}>
              {tc("Total")}
            </GText>
            <View style={{ alignItems: "center", flexDirection: "row", gap: 4 }}>
              <CoinVertical color={GUIDE.gold} size={20} weight="fill" />
              <GText bold color={GUIDE.greenText} size={16}>
                {tc("{points} points", { points: 580 })}
              </GText>
            </View>
          </View>
        </View>
      </GuideSection>
      <View style={{ backgroundColor: GUIDE.surface, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12 }}>
        <View style={{ alignItems: "center", flexDirection: "row", gap: 8 }}>
          <Info color={GUIDE.ink} size={16} />
          <GText bold size={14}>
            {tc("Good to know")}
          </GText>
        </View>
        <View style={{ marginTop: 4 }}>
          {[tc("Tasks reset at the start of each month"), tc("Shopping points arrive when the brand approves the order"), tc("Names on the leaderboard are shortened for privacy")].map(
            (note) => (
              <View key={note} style={{ flexDirection: "row", marginTop: 4 }}>
                <GText color={GUIDE.ink} size={16} style={{ paddingRight: 6, textAlign: "right", width: 20 }}>
                  •
                </GText>
                <GText color={GUIDE.ink2} size={14} style={{ flex: 1 }}>
                  {note}
                </GText>
              </View>
            ),
          )}
        </View>
      </View>
      <View style={{ marginTop: 16 }}>
        <GuideShopNowButton label={tc("Shop now")} onPress={() => router.push(HOME_TOP_BRANDS_HREF as never)} />
      </View>
    </>
  );
}
