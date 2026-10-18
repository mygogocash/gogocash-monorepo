import { Image, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import logoMarkImage from "../../../../assets/nav/logo.png";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { Clock3, MessageCircle, Sparkles } from "@mobile/theme/icons";
import { getServiceTone, SERVICE_ART_ACCENTS } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

/** Session keys: the welcome plays once per app session, however often the thread reopens. */
const ENTRANCE_KEYS = {
  art: "support-thread:welcome-art",
  copy: "support-thread:welcome-copy",
} as const;

const PLATE = 88;
const LOGO = 48;
const BADGE = 34;
const BADGE_RING = 3;

/*
 * The Gojek-pattern "How can we help?" welcome for a NEW support conversation
 * (empty thread, above the topic prompt and chips). Presentation only: every
 * input arrives as a prop and nothing is fetched here.
 *
 * - Art: the GoGoCash mark on the brand tint (the chat header's avatar, grown)
 *   with a chat badge in the shop hue and one gold sparkle. Decorative: hidden
 *   from assistive tech; the title carries the meaning.
 * - Copy: title 22/800 as a header, one truthful line (support is text-only and
 *   replies arrive in this thread; no response-time promise), and the support
 *   hours only when the thread has them. Nothing is truncated, so 200% text
 *   wraps instead of clipping.
 * - Motion: the art pops and the copy rises once per session
 *   (`useSessionEntrance`). Under Reduce Motion nothing animates and the block
 *   drops the animated styles, so it never waits on a frame to become visible.
 */
export function SupportWelcomeHeaderV2({
  hoursLabel,
  testID = "support-welcome",
}: {
  /** The thread's configured support hours label ("Mon–Fri 09:00–18:00"); omit when none. */
  readonly hoursLabel?: string | null;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  const surfaces = v2Surfaces(colors);
  const caption = v2StatusTone(colors, "neutral").fg;
  const badge = getServiceTone(colors, "shop");
  const reducedMotion = useReducedMotion();
  const art = useSessionEntrance(ENTRANCE_KEYS.art, 0, "pop");
  const copy = useSessionEntrance(ENTRANCE_KEYS.copy, 1, "rise");
  const hours = hoursLabel?.trim() ?? "";

  return (
    <View style={styles.root} testID={testID}>
      <Animated.View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.artBox, reducedMotion ? null : art.style]}
        testID={`${testID}-art`}
      >
        <View style={[styles.plate, { backgroundColor: colors.primarySoft }]}>
          <Image alt="" source={logoMarkImage} style={styles.logo} />
        </View>
        <View
          style={[
            styles.badge,
            { backgroundColor: badge.solid, borderColor: surfaces.page },
          ]}
          testID={`${testID}-badge`}
        >
          <MessageCircle color={badge.onSolid} size={18} weight="fill" />
        </View>
        <View style={styles.sparkle}>
          <Sparkles color={SERVICE_ART_ACCENTS.gold} size={18} weight="fill" />
        </View>
      </Animated.View>

      <Animated.View style={[styles.copy, reducedMotion ? null : copy.style]} testID={`${testID}-copy`}>
        <Text
          accessibilityRole="header"
          style={[styles.title, { color: surfaces.inkStrong }]}
          testID={`${testID}-title`}
        >
          {tc("How can we help?")}
        </Text>
        {/* Neutral status ink, not `muted`: it clears 4.5:1 on the page in both themes. */}
        <Text style={[styles.subtitle, { color: caption }]} testID={`${testID}-subtitle`}>
          {tc("Pick a topic or type your question. We reply right here.")}
        </Text>
        {hours ? (
          <View style={styles.hours} testID={`${testID}-hours`}>
            <View accessibilityElementsHidden aria-hidden importantForAccessibility="no-hide-descendants">
              <Clock3 color={caption} size={14} weight="bold" />
            </View>
            <Text style={[styles.hoursText, { color: caption }]}>
              {tc("Support hours: {hours}", { hours })}
            </Text>
          </View>
        ) : null}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    alignItems: "center",
    gap: v2Space.md,
    paddingBottom: v2Space.xs,
    paddingHorizontal: v2Space.gutter,
    paddingTop: v2Space.module,
  },
  artBox: {
    height: PLATE,
    pointerEvents: "none",
    width: PLATE,
  },
  plate: {
    alignItems: "center",
    borderRadius: PLATE / 2,
    height: PLATE,
    justifyContent: "center",
    width: PLATE,
  },
  logo: {
    borderRadius: 12,
    height: LOGO,
    width: LOGO,
  },
  badge: {
    alignItems: "center",
    borderRadius: BADGE / 2,
    borderWidth: BADGE_RING,
    bottom: -2,
    height: BADGE,
    justifyContent: "center",
    position: "absolute",
    right: -4,
    width: BADGE,
  },
  sparkle: {
    left: -2,
    position: "absolute",
    top: 2,
  },
  copy: {
    alignItems: "center",
    alignSelf: "stretch",
    gap: v2Space.xxs,
  },
  title: {
    fontSize: 22,
    fontWeight: "800",
    lineHeight: 30,
    textAlign: "center",
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    maxWidth: 320,
    textAlign: "center",
  },
  hours: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: v2Space.xxs,
    justifyContent: "center",
    marginTop: v2Space.xxs,
  },
  hoursText: {
    flexShrink: 1,
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
  },
});
