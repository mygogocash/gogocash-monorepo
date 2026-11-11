import { type ReactNode, useEffect } from "react";
import { ActivityIndicator, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { buttonHaptic, type ButtonHapticProps } from "@mobile/lib/buttonHaptic";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { ChevronRight, ShoppingCartSimple, type IconComponent } from "@mobile/theme/icons";

import { GuideGradientFill } from "./GuideGradient";
import { GuideSelectedFill } from "./GuideMotion";
import { GText } from "./GuideText";
import { guideButtonIcon, guideButtonWords, GUIDE_ON_BAND, GUIDE_ROUND, GUIDE_SHADOW, GUIDE_SHOP_BUTTON_STOPS } from "./guideTokens";
import { useGuide } from "./useGuide";

/** Smaller visible controls keep a 44 touch area (pick 1): the slop makes up the difference. */
function touchSlop(height: number) {
  const extra = Math.max(0, (44 - height) / 2);
  return { bottom: extra, left: 8, right: 8, top: extra };
}

export type GuideButtonKind = "main" | "outline" | "bandBig" | "bandSmall";

/**
 * Buttons (guide 4 and 7): main = white words on Green text, 52, full width;
 * outline = white + Line edge, 52; band = white pills on the green band (52 big
 * with the Button shadow, 40 small). Pressed, not ready and working states.
 *
 * Haptic: `main` is the primary button, so a tap plays `primaryPress` unless
 * the caller says otherwise (`lib/buttonHaptic`); outline and band are silent.
 */
export function GuideButton({
  accessibilityLabel,
  count,
  disabled = false,
  icon: Icon,
  kind = "main",
  label,
  loading = false,
  onPress,
  style,
  testID,
  ...hapticProps
}: ButtonHapticProps & {
  accessibilityLabel?: string;
  /** Outline kind: the quiet "(8 รายการ)" after the words. */
  count?: string;
  disabled?: boolean;
  icon?: IconComponent;
  kind?: GuideButtonKind;
  label: string;
  loading?: boolean;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const g = useGuide();
  const blocked = disabled || loading;
  const haptic = buttonHaptic(hapticProps, kind === "main" ? "primary" : "secondary");
  const height = kind === "bandSmall" ? 40 : 52;
  // Band buttons: words beside an icon take its green (owner, 2026-10-15); with no icon they stay
  // the link green, readable on white (the Withdraw coupon Apply sits on a white card).
  const bandWords = Icon ? GUIDE_ON_BAND.green : GUIDE_ON_BAND.greenText;
  return (
    <MotionPressable
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="button"
      accessibilityState={{ busy: loading, disabled: blocked }}
      disabled={blocked}
      hitSlop={touchSlop(height)}
      hoverLift={false}
      onPress={() => {
        if (haptic) playHaptic(haptic);
        onPress();
      }}
      // The pressed colour fades in under the words (founder option B, 2026-10-23).
      pressedTint={kind === "main" ? (disabled ? undefined : g.greenPressed) : kind === "outline" ? g.surface : GUIDE_ON_BAND.surface}
      style={[
        {
          alignItems: "center",
          borderRadius: GUIDE_ROUND,
          flexDirection: "row",
          gap: 8,
          height,
          justifyContent: "center",
        },
        kind === "main" && { backgroundColor: disabled ? g.surface : g.button },
        kind === "outline" && {
          backgroundColor: g.card,
          borderColor: g.line,
          borderWidth: 1,
        },
        // Band buttons are white pills by day and night (the band does not change).
        (kind === "bandBig" || kind === "bandSmall") && { backgroundColor: GUIDE_ON_BAND.white },
        kind === "bandBig" && GUIDE_SHADOW.button,
        kind === "bandSmall" && { flexShrink: 0, paddingHorizontal: 16 },
        style,
      ]}
      testID={testID}
    >
      {loading ? (
        <ActivityIndicator color={kind === "main" ? g.white : kind === "outline" ? g.ink : bandWords} size="small" testID={testID ? `${testID}-spinner` : undefined} />
      ) : (
        <>
          {Icon && kind === "main" ? (
            <View style={disabled ? undefined : guideButtonIcon()} testID={testID ? `${testID}-icon` : undefined}>
              <Icon color={g.white} size={20} />
            </View>
          ) : Icon ? (
            // An icon and its words are always one colour (owner, 2026-10-15).
            <Icon color={kind === "outline" ? g.ink : bandWords} size={20} />
          ) : null}
          <GText
            bold
            color={kind === "main" ? (disabled ? g.ink3 : g.white) : kind === "outline" ? g.ink : bandWords}
            size={kind === "outline" || kind === "bandSmall" ? 14 : 16}
            style={kind === "main" && !disabled ? guideButtonWords() : undefined}
          >
            {label}
          </GText>
          {count ? (
            <GText color={g.ink2} size={14}>
              {count}
            </GText>
          ) : null}
          {kind === "outline" ? <ChevronRight color={g.ink2} size={16} /> : null}
        </>
      )}
    </MotionPressable>
  );
}

/** Round button (guide 4 and 7): a 44 circle; Surface, white on pictures and the tint band, or white 20% on the green band. */
export function GuideRoundButton({
  accessibilityLabel,
  icon: Icon,
  iconSize = 20,
  onPress,
  testID,
  tone = "surface",
}: {
  accessibilityLabel: string;
  icon: IconComponent;
  iconSize?: 20 | 24;
  onPress: () => void;
  testID?: string;
  tone?: "surface" | "white" | "onBand";
}) {
  const g = useGuide();
  return (
    <MotionPressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      hoverLift={false}
      onPress={onPress}
      pressedTint={tone === "onBand" ? undefined : tone === "white" ? g.surface : g.line}
      style={{
        alignItems: "center",
        backgroundColor: tone === "onBand" ? g.onBandButton : tone === "white" ? g.card : g.surface,
        borderRadius: GUIDE_ROUND,
        flexShrink: 0,
        height: 44,
        justifyContent: "center",
        width: 44,
      }}
      testID={testID}
    >
      <Icon color={tone === "onBand" ? g.white : g.ink} size={iconSize} />
    </MotionPressable>
  );
}

/** Section (guide 6): 16 Bold title, optional text link with an arrow, 12 to the content. */
export function GuideSection({
  action,
  children,
  testID,
  title,
}: {
  action?: { label: string; onPress: () => void };
  children: ReactNode;
  testID?: string;
  title: string;
}) {
  return (
    <View style={{ gap: 12 }} testID={testID}>
      <View style={{ alignItems: "center", flexDirection: "row", justifyContent: "space-between", minHeight: 24 }}>
        <GText accessibilityRole="header" bold size={16}>
          {title}
        </GText>
        {action ? <GuideTextLink label={action.label} onPress={action.onPress} /> : null}
      </View>
      {children}
    </View>
  );
}

/** Text link (guide 4, pick 2): 14 Regular Green text with an arrow after it — never plain words. */
export function GuideTextLink({ label, onPress }: { label: string; onPress: () => void }) {
  const g = useGuide();
  return (
    <MotionPressable
      accessibilityRole="link"
      hitSlop={touchSlop(20)}
      hoverLift={false}
      onPress={onPress}
      style={{ alignItems: "center", flexDirection: "row", gap: 2 }}
    >
      <GText color={g.greenText} size={14}>
        {label}
      </GText>
      <ChevronRight color={g.greenText} size={16} />
    </MotionPressable>
  );
}

/** Icon circle (guide 6): 40 Surface with a 20 Ink 2 icon. */
export function GuideIconDisc({ icon: Icon, size = 40 }: { icon: IconComponent; size?: 40 | 56 }) {
  const g = useGuide();
  return (
    <View
      style={{
        alignItems: "center",
        backgroundColor: g.surface,
        borderRadius: GUIDE_ROUND,
        flexShrink: 0,
        height: size,
        justifyContent: "center",
        width: size,
      }}
    >
      <Icon color={g.ink2} size={size / 2} />
    </View>
  );
}

/**
 * Menu row (guide 6): 52, a 24 icon in its words' colour (owner, 2026-10-15),
 * 16 Regular Ink words, an Ink 3 end mark (arrow 16, or 20 for "opens
 * outside"), Line between rows. An optional Tint badge ("เบต้า") sits before
 * the end mark; the danger tone (Log Out) is red with no end mark.
 */
export function GuideMenuRow({
  accessibilityLabel,
  badge,
  end: End = ChevronRight,
  endSize = 16,
  icon: Icon,
  label,
  labelTestID,
  last = false,
  onPress,
  tone = "default",
}: {
  accessibilityLabel?: string;
  badge?: string;
  end?: IconComponent | null;
  endSize?: 16 | 20;
  icon: IconComponent;
  label: string;
  labelTestID?: string;
  last?: boolean;
  onPress: () => void;
  tone?: "default" | "danger";
}) {
  const g = useGuide();
  const danger = tone === "danger";
  // Icon and words always share one colour (owner, 2026-10-15).
  const ink = danger ? g.red : g.ink;
  return (
    <MotionPressable
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="button"
      hoverLift={false}
      onPress={onPress}
      pressScale={motion.scale.subtlePress}
      pressedTint={g.surface}
      style={{
        alignItems: "center",
        backgroundColor: "transparent",
        borderBottomColor: g.line,
        borderBottomWidth: last ? 0 : 1,
        flexDirection: "row",
        gap: 12,
        minHeight: 52,
        paddingHorizontal: 4,
      }}
    >
      <Icon color={ink} size={24} />
      <GText color={ink} size={16} style={{ flex: 1, minWidth: 0 }} testID={labelTestID}>
        {label}
      </GText>
      {badge || (End && !danger) ? (
        <View style={{ alignItems: "center", flexDirection: "row", flexShrink: 0, gap: 8 }}>
          {badge ? (
            <View style={{ alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, height: 22, justifyContent: "center", paddingHorizontal: 8 }}>
              <GText bold color={g.green} size={12}>
                {badge}
              </GText>
            </View>
          ) : null}
          {End && !danger ? <End color={g.ink3} size={endSize} /> : null}
        </View>
      ) : null}
    </MotionPressable>
  );
}

/** Empty state (guide 6): 64 Surface circle with a 28 icon, 16 Bold title, 14 Ink 2 line. */
export function GuideEmptyState({ icon: Icon, line, title }: { icon: IconComponent; line: string; title: string }) {
  const g = useGuide();
  return (
    <View style={{ alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 32 }}>
      <View
        style={{ alignItems: "center", backgroundColor: g.surface, borderRadius: GUIDE_ROUND, height: 64, justifyContent: "center", width: 64 }}
      >
        <Icon color={g.ink2} size={28} />
      </View>
      <GText bold size={16} style={{ textAlign: "center" }}>
        {title}
      </GText>
      <GText color={g.ink2} size={14} style={{ textAlign: "center" }}>
        {line}
      </GText>
    </View>
  );
}

/**
 * ช้อปเลย (pick 6): the owner's own gradient look, 52 full width, 24 cart, 14 Bold white words.
 * A primary button: a tap plays `primaryPress` unless the caller says otherwise (`lib/buttonHaptic`).
 */
export function GuideShopNowButton({
  label,
  onPress,
  testID,
  ...hapticProps
}: ButtonHapticProps & { label: string; onPress: () => void; testID?: string }) {
  const g = useGuide();
  const haptic = buttonHaptic(hapticProps, "primary");
  return (
    <MotionPressable
      accessibilityLabel={label}
      accessibilityRole="link"
      hoverLift={false}
      onPress={() => {
        if (haptic) playHaptic(haptic);
        onPress();
      }}
      style={[
        { alignItems: "center", borderRadius: GUIDE_ROUND, flexDirection: "row", gap: 4, height: 52, justifyContent: "center", overflow: "hidden" },
        GUIDE_SHADOW.button,
      ]}
      testID={testID}
    >
      <GuideGradientFill stops={GUIDE_SHOP_BUTTON_STOPS} />
      {/* A View keeps the icon above the gradient (web paints positioned layers over plain ones). */}
      <View>
        <ShoppingCartSimple color={g.white} size={24} />
      </View>
      <GText bold color={g.white} size={14}>
        {label}
      </GText>
    </MotionPressable>
  );
}

/** How far the knob travels: 51 track − 27 knob − 2 on each side. */
const SWITCH_TRAVEL = 20;

/**
 * A 51×31 switch: on Green with the knob right, off Line strong; the knob 27
 * white. Drawing only: the row around it is the control (role "switch"). The
 * knob slides and the green fades in over the base duration (founder option B,
 * 2026-10-23); Reduce Motion moves it at once.
 */
export function GuideSwitch({ on, testID }: { on: boolean; testID?: string }) {
  const g = useGuide();
  const reducedMotion = useReducedMotion();
  const knob = useSharedValue(on ? SWITCH_TRAVEL : 0);
  useEffect(() => {
    const target = on ? SWITCH_TRAVEL : 0;
    knob.value = reducedMotion ? target : withTiming(target, timingConfig(motion.duration.base, "out"));
  }, [knob, on, reducedMotion]);
  const knobStyle = useAnimatedStyle(() => ({ transform: [{ translateX: knob.value }] }));
  return (
    <View style={{ backgroundColor: g.lineStrong, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 31, width: 51 }}>
      <GuideSelectedFill color={g.green} radius={GUIDE_ROUND} selected={on} testID={testID ? `${testID}-on` : undefined} />
      <Animated.View
        style={[
          { backgroundColor: g.white, borderRadius: GUIDE_ROUND, boxShadow: "0px 1px 3px rgba(16, 24, 20, 0.2)", height: 27, left: 2, position: "absolute", top: 2, width: 27 },
          knobStyle,
        ]}
        testID={testID ? `${testID}-knob` : undefined}
      />
    </View>
  );
}
