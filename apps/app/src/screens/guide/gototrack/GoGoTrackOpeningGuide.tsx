import { useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { LinkBreak, ShieldCheck, Store } from "@mobile/theme/icons";

import { GOTOTRACK_OPENING_COPY as COPY } from "./gototrackOpeningCopy";

export type GoGoTrackOpeningView =
  | { state: "opening" }
  | {
      state: "failed";
      busy: boolean;
      onRetry(): void;
      onBackToQuest(): void;
    };

/**
 * Shared "opening the shop" frame (drawing A for /go/{code}): 88 shop mark with
 * a green shield, title, body, three dots while opening; broken-link mark,
 * retry and underlined back-to-quest when it fails. Presentation only.
 */
export function GoGoTrackOpeningGuide({ view }: { view: GoGoTrackOpeningView }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const insets = useSafeAreaInsets();
  const tc = useCopy();

  return (
    <View
      style={[
        styles.root,
        { paddingBottom: insets.bottom + 40, paddingTop: insets.top + 48 },
      ]}
      testID="gototrack-opening-guide"
    >
      <View style={styles.column}>
        {view.state === "opening" ? (
          <>
            <ShopMarkWithShield />
            <GText
              accessibilityRole="header"
              bold
              size={22}
              style={styles.centre}
              testID="gototrack-opening-title"
            >
              {tc(COPY.openingTitle)}
            </GText>
            <GText color={g.ink2} size={14} style={[styles.centre, styles.body]}>
              {tc(COPY.openingBody)}
            </GText>
            <ThreeDots />
          </>
        ) : (
          <>
            <BrokenLinkMark />
            <GText
              accessibilityRole="header"
              bold
              size={22}
              style={styles.centre}
              testID="gototrack-opening-failed-title"
            >
              {tc(COPY.failedTitle)}
            </GText>
            <GuideButton
              label={tc(COPY.retry)}
              loading={view.busy}
              onPress={view.onRetry}
              style={styles.retry}
              testID="gototrack-opening-retry"
            />
            <MotionPressable
              accessibilityLabel={tc(COPY.backToQuest)}
              accessibilityRole="link"
              onPress={view.onBackToQuest}
              style={styles.backLink}
              testID="gototrack-opening-back"
            >
              <GText color={g.greenText} size={14} style={styles.underline}>
                {tc(COPY.backToQuest)}
              </GText>
            </MotionPressable>
          </>
        )}
      </View>
    </View>
  );
}

/** 88 shop picture with the green shield badge (drawing A opening art). */
function ShopMarkWithShield() {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={styles.shopWrap} testID="gototrack-opening-shop-mark">
      <View style={styles.shopDisc}>
        <Store color={g.greenText} size={40} />
      </View>
      <View style={styles.shield} testID="gototrack-opening-shield">
        <ShieldCheck color={g.white} size={16} weight="fill" />
      </View>
    </View>
  );
}

function BrokenLinkMark() {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={styles.brokenDisc} testID="gototrack-opening-broken-link">
      <LinkBreak color={g.ink2} size={40} />
    </View>
  );
}

/** Three soft pulses under the opening body. */
function ThreeDots() {
  const g = useGuide();
  const a = useRef(new Animated.Value(0)).current;
  const b = useRef(new Animated.Value(0)).current;
  const c = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const pulse = (value: Animated.Value, delay: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(delay),
          Animated.timing(value, {
            toValue: 1,
            duration: 360,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(value, {
            toValue: 0.35,
            duration: 360,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
        ]),
      );
    const loops = [pulse(a, 0), pulse(b, 140), pulse(c, 280)];
    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
  }, [a, b, c]);

  return (
    <View
      accessibilityLabel="…"
      style={stylesDots.row}
      testID="gototrack-opening-dots"
    >
      {[a, b, c].map((opacity, index) => (
        <Animated.View
          key={index}
          style={[stylesDots.dot, { backgroundColor: g.green, opacity }]}
        />
      ))}
    </View>
  );
}

const stylesDots = StyleSheet.create({
  row: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    marginTop: 28,
  },
  dot: {
    borderRadius: GUIDE_ROUND,
    height: 8,
    width: 8,
  },
});

function createStyles(g: GuidePalette) {
  return StyleSheet.create({
    root: {
      alignItems: "center",
      backgroundColor: g.page,
      flex: 1,
      justifyContent: "center",
      paddingHorizontal: 24,
    },
    column: {
      alignItems: "center",
      maxWidth: 360,
      width: "100%",
    },
    centre: {
      textAlign: "center",
    },
    body: {
      marginTop: 8,
    },
    shopWrap: {
      height: 88,
      marginBottom: 28,
      width: 88,
    },
    shopDisc: {
      alignItems: "center",
      backgroundColor: g.tint,
      borderRadius: 24,
      height: 88,
      justifyContent: "center",
      width: 88,
    },
    shield: {
      alignItems: "center",
      backgroundColor: g.button,
      borderColor: g.card,
      borderRadius: GUIDE_ROUND,
      borderWidth: 2,
      bottom: -2,
      height: 28,
      justifyContent: "center",
      position: "absolute",
      right: -2,
      width: 28,
    },
    brokenDisc: {
      alignItems: "center",
      backgroundColor: g.surface,
      borderRadius: 24,
      height: 88,
      justifyContent: "center",
      marginBottom: 28,
      width: 88,
    },
    retry: {
      marginTop: 28,
      width: "100%",
    },
    backLink: {
      marginTop: 16,
      paddingVertical: 8,
    },
    underline: {
      textDecorationLine: "underline",
    },
  });
}
