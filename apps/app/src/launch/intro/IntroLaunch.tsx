import { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler, Platform, StyleSheet, View } from "react-native";
import Animated, {
  makeMutable,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useFrameCallback,
  type FrameInfo,
} from "react-native-reanimated";

import { BurstField } from "@mobile/launch/intro/BurstField";
import { DECORATIVE } from "@mobile/launch/intro/decorative";
import { GoCoin } from "@mobile/launch/intro/GoCoin";
import { Halo } from "@mobile/launch/intro/Halo";
import {
  createIntroDirector,
  type IntroDirector,
  type IntroRevealStyle,
} from "@mobile/launch/intro/introDirector";
import {
  cancelIntroValues,
  createIntroMotion,
  createIntroValues,
  resetChoreography,
  startRevealFade,
} from "@mobile/launch/intro/introMotion";
import { frameHealthVerdict } from "@mobile/launch/intro/introTimeline";
import { ZoomDisc } from "@mobile/launch/intro/ZoomDisc";
import {
  LAUNCH_HANDOFF_GROUND,
  type IntroLaunchComponent,
  type IntroLaunchProps,
} from "@mobile/launch/launchContract";
import {
  LaunchFooterText,
  LaunchTile,
  launchFrameStyles,
} from "@mobile/launch/LaunchFrame";
import { playHaptic } from "@mobile/lib/hapticMoment";

/*
 * Variant A, "Coin Drop" (splash brief §4): the first-run intro.
 *
 * Frame 0 is the static frame it replaces (white ground, the same 96 dp tile
 * and "By GoGo" footer from LaunchFrame). Then, on the UI thread: the tile
 * breathes in, squeezes into a gold GO coin, flips, bursts with every service
 * colour and one Light haptic, and the camera zooms through the coin into the
 * pale-mint wash that fades off the Welcome screen. The CTA underneath is
 * tappable at 1140 ms; the intro is done at 1340 ms.
 *
 * Who does what:
 * - introTimeline: the storyboard as data, the single source of truth;
 * - introMotion: the UI-thread schedules over shared values;
 * - introDirector: the JS decisions at beat boundaries (haptic, hold, zoom,
 *   reveal, skip, deadline, fallbacks);
 * - this file: the views, the frame-health guard, tap and back.
 *
 * The host (LaunchOverlay) owns the variant decision, analytics, the 2.2 s hard
 * cap, backgrounding and fatal-error dismissal, the consent blocker and the OTA
 * hold; it unmounts this component when `onDone` fires or its cap does.
 */

function nowMs(): number {
  return typeof performance !== "undefined" &&
    typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export const IntroLaunch: IntroLaunchComponent = function IntroLaunch(
  props: IntroLaunchProps,
) {
  const { motion, destinationReady } = props;
  const [values] = useState(createIntroValues);
  // The first answer decides whether the choreography plays at all; a later
  // switch to reduced is handled by the director, never the other way round.
  const [initialMotion] = useState(motion);
  const [reveal, setReveal] = useState<IntroRevealStyle | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const directorRef = useRef<IntroDirector | null>(null);
  // UI-thread flags, created once per mount like the values.
  const [flags] = useState(() => ({
    guardArmed: makeMutable(motion === "full"),
    frameDeltas: makeMutable<number[]>([]),
    waiting: makeMutable(false),
  }));
  const { guardArmed, frameDeltas, waiting } = flags;

  // ── frame-health guard (brief §6.3), on the UI thread ────────────────────
  const onFrameVerdict = useCallback((verdict: "healthy" | "lite") => {
    directorRef.current?.frameVerdict(verdict);
  }, []);
  const frameGuard = useFrameCallback(
    useCallback(
      (frame: FrameInfo) => {
        "worklet";
        if (!guardArmed.value) return;
        if (frame.timeSincePreviousFrame !== null) {
          frameDeltas.value = [...frameDeltas.value, frame.timeSincePreviousFrame];
        }
        const verdict = frameHealthVerdict(
          frameDeltas.value,
          frame.timeSinceFirstFrame,
        );
        if (verdict === "pending") return;
        guardArmed.value = false;
        // Drop A3–A6 here, this frame, rather than a JS round trip later.
        if (verdict === "lite") resetChoreography(values);
        runOnJS(onFrameVerdict)(verdict);
      },
      [frameDeltas, guardArmed, onFrameVerdict, values],
    ),
    initialMotion === "full",
  );
  // Real Reanimated returns one handle per mount; do not make the director
  // depend on that identity.
  const frameGuardRef = useRef(frameGuard);
  frameGuardRef.current = frameGuard;

  // ── leave the hold the moment the destination paints ─────────────────────
  const onDestinationSignal = useCallback(() => {
    directorRef.current?.checkDestination();
  }, []);
  useAnimatedReaction(
    () => waiting.value && destinationReady.value,
    (ready, previous) => {
      if (ready && !previous) runOnJS(onDestinationSignal)();
    },
    [destinationReady],
  );

  // ── the director: one per mount ──────────────────────────────────────────
  useEffect(() => {
    const director = createIntroDirector({
      now: nowMs,
      revealDeadlineMs: latest.current.revealDeadlineMs,
      isDestinationReady: () => latest.current.destinationReady.value,
      motion: createIntroMotion(values, () => latest.current.windowDiagonal),
      haptic: () => playHaptic("launchIntro"),
      revealStart: (style) => {
        latest.current.onRevealStart();
        setReveal(style);
      },
      skip: (phase) => latest.current.onSkip(phase),
      done: (result) => latest.current.onDone(result),
      setWaiting: (value) => {
        waiting.value = value;
      },
      disarmFrameGuard: () => {
        guardArmed.value = false;
        frameGuardRef.current.setActive(false);
      },
    });
    directorRef.current = director;
    director.start(initialMotion);
    return () => {
      director.dispose();
      directorRef.current = null;
      cancelIntroValues(values);
    };
  }, [guardArmed, initialMotion, values, waiting]);

  useEffect(() => {
    directorRef.current?.setMotion(motion);
  }, [motion]);

  // A7: start the fade once the reveal render (host ground gone) has committed,
  // so the wash or crossfade never fades onto a white ground still underneath.
  useEffect(() => {
    if (!reveal) return;
    startRevealFade(values, reveal);
    directorRef.current?.revealPainted();
  }, [reveal, values]);

  // ── skip: tap anywhere, or Android back ──────────────────────────────────
  const onTouchStart = useCallback(() => {
    directorRef.current?.requestSkip();
  }, []);
  useEffect(() => {
    if (Platform.OS !== "android" || reveal !== null) return;
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => directorRef.current?.requestSkip() ?? false,
    );
    return () => subscription.remove();
  }, [reveal]);

  // ── views ────────────────────────────────────────────────────────────────
  // Each style captures only the values it reads, so each mapper only reruns
  // for its own inputs.
  const { ground, cast, wash, footer, tileInhale, tileSqueeze, tileOpacity } =
    values;
  const groundStyle = useAnimatedStyle(() => ({ opacity: ground.value }));
  const castStyle = useAnimatedStyle(() => ({ opacity: cast.value }));
  const washStyle = useAnimatedStyle(() => ({ opacity: wash.value }));
  const footerStyle = useAnimatedStyle(() => ({ opacity: footer.value }));
  const tileStyle = useAnimatedStyle(() => ({
    opacity: tileOpacity.value,
    transform: [{ scale: tileInhale.value * tileSqueeze.value }],
  }));

  return (
    <View
      {...DECORATIVE}
      // A real native view, so its touch handler survives view flattening.
      collapsable={false}
      onTouchStart={onTouchStart}
      style={[StyleSheet.absoluteFill, reveal ? styles.passThrough : styles.blocking]}
      testID="launch-intro"
    >
      <Animated.View
        style={[launchFrameStyles.ground, groundStyle]}
        testID="launch-intro-ground"
      />
      <Animated.View style={[StyleSheet.absoluteFill, castStyle]}>
        <View style={launchFrameStyles.stage}>
          <Halo bloom={values.haloBloom} dim={values.haloDim} squeeze={values.haloSqueeze} />
          <Animated.View
            style={[launchFrameStyles.footer, footerStyle]}
            testID="launch-footer"
          >
            <LaunchFooterText />
          </Animated.View>
          <Animated.View style={tileStyle}>
            <LaunchTile />
          </Animated.View>
          <ZoomDisc gold={values.discGold} opacity={values.discOpacity} scale={values.discScale} />
          <GoCoin
            flip={values.coinFlip}
            float={values.coinFloat}
            opacity={values.coinOpacity}
            scale={values.coinScale}
          />
          <BurstField
            opacity={values.sparkleOpacity}
            ringOpacity={values.ringOpacity}
            ringScale={values.ringScale}
            scale={values.sparkleScale}
            travel={values.sparkleTravel}
          />
        </View>
      </Animated.View>
      <Animated.View
        style={[StyleSheet.absoluteFill, styles.wash, washStyle]}
        testID="launch-intro-wash"
      />
    </View>
  );
};

const styles = StyleSheet.create({
  blocking: { pointerEvents: "auto" },
  passThrough: { pointerEvents: "none" },
  wash: { backgroundColor: LAUNCH_HANDOFF_GROUND },
});
