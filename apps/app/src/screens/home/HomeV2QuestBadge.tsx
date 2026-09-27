import { useContext, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { NavigationContext } from "expo-router/react-navigation";
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { ServiceArt } from "@mobile/components/v2/serviceArt/ServiceArt";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import { useLiveQuests } from "@mobile/quest/questListResource";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { springConfig } from "@mobile/theme/reanimatedMotion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

/** Same height as the profile button beside it. */
const HEIGHT = 44;
const ART = 28;
/** A little wiggle every few seconds, a handful of times per app session. */
export const QUEST_BADGE_NUDGE_EVERY_MS = 5200;
export const QUEST_BADGE_NUDGES_PER_SESSION = 4;
let nudgesPlayed = 0;

/** Test hook: a fresh "session" for the nudge budget. */
export function resetQuestBadgeNudges(): void {
  nudgesPlayed = 0;
}

/** The live-quest count to show, or null (loading, error, none live). */
export function questBadgeCount(status: string, liveCount: number): number | null {
  return status === "ready" && liveCount > 0 ? liveCount : null;
}

/**
 * Home header GoGoQuest badge (owner request 2026-09-27: a small dopamine hit
 * beside the profile button). The trophy art wiggles and a sparkle twinkles a
 * few times per session — never while Home is unfocused, never under Reduce
 * Motion. The number is the real count of live quests (/point/quests-live);
 * with none live or while loading it is the trophy alone. Opens GoGoQuest.
 */
export function HomeV2QuestBadge() {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const { locale } = useLocale();
  const reducedMotion = useReducedMotion();
  const openLink = useOpenCustomerV2Link();
  const { cards, status } = useLiveQuests(locale);
  const count = questBadgeCount(status, cards.length);
  const quest = getServiceTone(colors, "quest");
  const { style: entrance } = useSessionEntrance("home:quest-badge", 0, "pop");

  const navigation = useContext(NavigationContext);
  const [focused, setFocused] = useState(() => navigation?.isFocused() ?? true);
  useEffect(() => {
    if (!navigation) return;
    const offFocus = navigation.addListener("focus", () => setFocused(true));
    const offBlur = navigation.addListener("blur", () => setFocused(false));
    return () => {
      offFocus();
      offBlur();
    };
  }, [navigation]);

  const tilt = useSharedValue(0);
  const sparkle = useSharedValue(0);
  useEffect(() => {
    if (reducedMotion || !focused || nudgesPlayed >= QUEST_BADGE_NUDGES_PER_SESSION) return;
    const nudge = () => {
      if (nudgesPlayed >= QUEST_BADGE_NUDGES_PER_SESSION) return;
      nudgesPlayed += 1;
      const quick = { duration: 90, reduceMotion: ReduceMotion.System };
      tilt.value = withSequence(
        withTiming(-14, quick),
        withTiming(12, quick),
        withTiming(-8, quick),
        withTiming(5, quick),
        withSpring(0, { ...springConfig("snappy"), reduceMotion: ReduceMotion.System }),
      );
      sparkle.value = withSequence(
        withDelay(120, withTiming(1, { duration: 180, reduceMotion: ReduceMotion.System })),
        withDelay(260, withTiming(0, { duration: 320, reduceMotion: ReduceMotion.System })),
      );
    };
    const first = setTimeout(nudge, 1200);
    const timer = setInterval(nudge, QUEST_BADGE_NUDGE_EVERY_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [focused, reducedMotion, sparkle, tilt]);

  const artStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${tilt.value}deg` }] }));
  const sparkleStyle = useAnimatedStyle(() => ({
    opacity: sparkle.value,
    transform: [{ scale: 0.4 + sparkle.value * 0.6 }],
  }));

  const label =
    count === null
      ? tc("GoGoQuest")
      : count === 1
        ? tc("GoGoQuest, 1 live quest")
        : tc("GoGoQuest, {count} live quests", { count });

  return (
    <SpringPressable
      accessibilityLabel={label}
      accessibilityRole="link"
      onPress={() => openLink("/quest")}
      pressScale={motion.scale.tilePress}
      testID="home-v2-quest-badge"
    >
      <Animated.View
        style={[
          styles.pill,
          count === null ? styles.iconOnly : styles.withCount,
          { backgroundColor: quest.tint, borderColor: surfaces.borderSubtle },
          entrance,
        ]}
      >
        <Animated.View style={artStyle}>
          <ServiceArt id="quest" size={ART} />
        </Animated.View>
        {count !== null ? (
          <Text numberOfLines={1} style={[styles.count, { color: surfaces.inkStrong }]}>
            {count}
          </Text>
        ) : null}
        <View
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          style={styles.sparkleBox}
        >
          <Animated.View style={sparkleStyle}>
            <Svg height={12} viewBox="0 0 12 12" width={12}>
              <Path
                d="M6 0 L7.2 4.8 L12 6 L7.2 7.2 L6 12 L4.8 7.2 L0 6 L4.8 4.8 Z"
                fill={quest.fg}
              />
            </Svg>
          </Animated.View>
        </View>
      </Animated.View>
    </SpringPressable>
  );
}

const styles = StyleSheet.create({
  pill: {
    height: HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: v2Space.xxs,
    borderRadius: v2Shape.pill,
    borderWidth: 1,
  },
  iconOnly: {
    width: HEIGHT,
  },
  withCount: {
    paddingLeft: v2Space.xs,
    paddingRight: v2Space.sm,
  },
  count: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  sparkleBox: {
    position: "absolute",
    top: 2,
    right: 4,
    pointerEvents: "none",
  },
});
