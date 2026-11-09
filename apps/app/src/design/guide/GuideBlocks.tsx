import { useEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import Animated, { interpolateColor, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";

import { copyToClipboard } from "@mobile/lib/clipboard";
import { useCopy } from "@mobile/i18n/useCopy";
import { TextInput } from "@mobile/theme/AppText";
import { Check, ChevronDown, Copy, Eye, EyeSlash, Search, XCircle, type IconComponent } from "@mobile/theme/icons";
import { AMOUNT_HIDDEN_COPY, hiddenAmountA11y, maskAmountText, setAmountsHidden, useAmountsHidden } from "@mobile/wallet/hideAmounts";

import { GuideButton } from "./GuideControls";
import { GuideGradientFill } from "./GuideGradient";
import { GText, type GTextProps } from "./GuideText";
import { GuidePopIn } from "./GuideMotion";
import { guidePop } from "./guideSegmentedModel";
import { GUIDE_BAND_STOPS, GUIDE_ON_BAND, GUIDE_ROUND, GUIDE_SHADOW } from "./guideTokens";
import { useSlidingThumb } from "./useSlidingThumb";
import { useGuide } from "./useGuide";

/**
 * Page top · money (guide 5): Green tint band, the page's own header row, and
 * the money card hanging 96 into the white page below (Profile, Wallet).
 */
export function GuideTintTop({ card, header }: { card: ReactNode; header: ReactNode }) {
  const g = useGuide();
  // The band runs under the status bar; its header starts below it.
  const insets = useSafeAreaInsets();
  return (
    <View>
      <View style={{ backgroundColor: g.tint, gap: 20, paddingHorizontal: 16, paddingTop: insets.top + 16 }}>
        {header}
        <View style={{ marginBottom: -96 }}>{card}</View>
      </View>
      {/* #5923: only reserves the room the card hangs into. On the web this later
          sibling paints over the card's bottom 96 (the Withdraw button), so it
          must let taps through. */}
      <View style={{ height: 96, pointerEvents: "none" }} />
    </View>
  );
}

/**
 * Money card (guide 5): Band gradient, 20 corners, 20 padding, two faint rings; 16 label with the
 * eye after it, 28 money, a second figure and a button. The eye hides both figures; the button never
 * changes with it.
 */
export function GuideMoneyCard({
  action,
  amount,
  currency,
  label,
  subLabel,
  subValue,
}: {
  action?: { icon: IconComponent; label: string; onPress: () => void };
  amount: string;
  currency: string;
  label: string;
  subLabel: string;
  subValue: string;
}) {
  const g = useGuide();
  return (
    <View style={{ backgroundColor: GUIDE_BAND_STOPS[1][1], borderRadius: 20, gap: 32, overflow: "hidden", padding: 20 }} testID="guide-money-card">
      <GuideGradientFill stops={GUIDE_BAND_STOPS} />
      <View style={{ borderColor: "rgba(255, 255, 255, 0.18)", borderRadius: GUIDE_ROUND, borderWidth: 2, height: 180, position: "absolute", right: -40, top: -30, width: 180 }} />
      <View style={{ borderColor: "rgba(255, 255, 255, 0.12)", borderRadius: GUIDE_ROUND, borderWidth: 2, height: 220, position: "absolute", right: 30, top: 40, width: 220 }} />
      <View>
        {/* design-ok: guideTokens has no gap step; 8 between the label and its eye is the amount row's 8 just below (guide 5).
            zIndex 1: the eye's -6 margins hang its 44 box 6 into the amount row below, and on the
            web that later row would paint over the strip and take its taps (#5929 review R2-L1). */}
        <View style={{ alignItems: "center", flexDirection: "row", gap: 8, zIndex: 1 }}>
          <GText bold color={g.white} size={16} style={{ flexShrink: 1 }}>
            {label}
          </GText>
          <GuideMoneyEye />
        </View>
        <View style={{ alignItems: "baseline", flexDirection: "row", gap: 8 }}>
          <GuideMoneyText bold color={g.white} size={28} testID="guide-money-amount" value={amount} />
          <GText bold color={g.white} size={14}>
            {currency}
          </GText>
        </View>
      </View>
      <View style={{ alignItems: "flex-end", flexDirection: "row", justifyContent: "space-between" }}>
        <View>
          <GText color={g.onBandWords} size={14}>
            {subLabel}
          </GText>
          <GuideMoneyText bold color={g.white} size={16} testID="guide-money-sub-amount" value={subValue} />
        </View>
        {action ? <GuideButton icon={action.icon} kind="bandSmall" label={action.label} onPress={action.onPress} /> : null}
      </View>
    </View>
  );
}

/**
 * The eye after the money card's label (founder request 9 Nov 2026, option A):
 * a 32 circle in translucent white inside a transparent 44 box. The box is the
 * target on every platform (react-native-web drops hitSlop, so the web and the
 * LINE mini app would get only the drawn 32), and its -6 margins keep the row
 * laid out for the 32 circle. EyeSlash while amounts show (tap to hide), Eye
 * while they are hidden (tap to show). Its name alone tells the state, as
 * MaskedUserIdRow's eye: no pressed or checked state, so a screen reader never
 * hears "Show balance, pressed". One choice for every page that follows it,
 * kept on this device.
 */
function GuideMoneyEye() {
  const g = useGuide();
  const tc = useCopy();
  const hidden = useAmountsHidden();
  const Icon = hidden ? Eye : EyeSlash;
  return (
    <MotionPressable
      accessibilityLabel={tc(hidden ? "Show balance" : "Hide balance")}
      accessibilityRole="button"
      hoverLift={false}
      onPress={() => void setAmountsHidden(!hidden)}
      // design-ok: guideTokens has no inset step; -6 a side pulls the 44 touch box back to the 32 circle it draws (44 - 2 x 6).
      style={{ alignItems: "center", flexShrink: 0, height: 44, justifyContent: "center", margin: -6, width: 44 }}
      testID="guide-money-eye"
    >
      <View
        style={{ alignItems: "center", backgroundColor: g.onBandButton, borderRadius: GUIDE_ROUND, height: 32, justifyContent: "center", width: 32 }}
        testID="guide-money-eye-circle"
      >
        <Icon color={g.white} size={16} />
      </View>
    </MotionPressable>
  );
}

/**
 * A money figure that follows the money card's eye (wallet/hideAmounts): while
 * amounts are hidden it reads "฿*****" or "***** THB", the unit kept, and a
 * screen reader hears "Amount hidden", never the asterisks. A text with no
 * figure ("—" while it loads) shows as it is.
 */
export function GuideMoneyText({ value, ...text }: Omit<GTextProps, "children"> & { value: string }) {
  const tc = useCopy();
  const shown = useAmountsHidden() ? maskAmountText(value) : value;
  if (shown === value) return <GText {...text}>{value}</GText>;
  return (
    <GText {...text} {...hiddenAmountA11y(tc(AMOUNT_HIDDEN_COPY))}>
      {shown}
    </GText>
  );
}

const AnimatedGText = Animated.createAnimatedComponent(GText);

/**
 * A tab's words. The colour eases from idle to picked over the base duration,
 * in step with the pill, so a label never turns green on the band before the
 * pill reaches it. The weight flips at once: it sets the tab's width, and the
 * pill measures that. Reduce Motion sets the colour at once.
 */
function SegmentLabel({ band, label, on }: { band: boolean; label: string; on: boolean }) {
  const g = useGuide();
  const reducedMotion = useReducedMotion();
  const idle = band ? g.white : g.ink2;
  // On the band the pill stays white, so its word keeps the day's deep green.
  const picked = band ? GUIDE_ON_BAND.greenText : g.ink;
  const shown = useSharedValue(on ? 1 : 0);
  useEffect(() => {
    shown.value = reducedMotion ? (on ? 1 : 0) : withTiming(on ? 1 : 0, timingConfig(motion.duration.base, "out"));
  }, [on, reducedMotion, shown]);
  const colour = useAnimatedStyle(() => ({ color: interpolateColor(shown.value, [0, 1], [idle, picked]) }), [idle, picked]);
  return (
    <AnimatedGText
      // One line always; a long translation shrinks a little rather than wrap.
      adjustsFontSizeToFit
      bold={on}
      color={on ? picked : idle}
      minimumFontScale={0.8}
      numberOfLines={1}
      size={14}
      style={colour}
    >
      {label}
    </AnimatedGText>
  );
}

/**
 * Tabs (guide 4), 36 high, 14 words, 3 inside the track. On white: Surface
 * track, white selected tab with the Lift shadow. On the green band: white
 * 18% track, white selected tab with Bold Green text words, white words else.
 *
 * The white pill is one view that slides between tabs (owner ask, 2026-10-18:
 * "small animation ... with premium feel"): it springs to the picked tab's
 * measured box on the UI thread with the segment spring (arrives and stops,
 * no overshoot), the pressed tab's words dip, and a real switch ticks one
 * selection haptic. Until a tab is measured, the picked tab paints its own
 * fill, so the first frame is never blank. Reduce Motion places the pill.
 */
export function GuideSegmented<T extends string>({
  onChange,
  options,
  tone = "white",
  value,
}: {
  onChange: (value: T) => void;
  options: ReadonlyArray<{ label: string; value: T }>;
  tone?: "white" | "onBand";
  value: T;
}) {
  const g = useGuide();
  const band = tone === "onBand";
  const thumb = useSlidingThumb(value);

  return (
    <View
      accessibilityRole="tablist"
      style={{ backgroundColor: band ? g.onBandSoft : g.surface, borderRadius: GUIDE_ROUND, flexDirection: "row", padding: 3 }}
    >
      <Animated.View
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[
          { backgroundColor: band ? GUIDE_ON_BAND.white : g.raised, borderRadius: GUIDE_ROUND, bottom: 3, left: 0, pointerEvents: "none", position: "absolute", top: 3 },
          band ? null : GUIDE_SHADOW.lift,
          thumb.style,
        ]}
        testID="guide-segmented-thumb"
      />
      {options.map((option) => {
        const on = option.value === value;
        return (
          <SpringPressable
            accessibilityLabel={option.label}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            // RN Web does not turn accessibilityState into aria-selected (as GuideDock).
            aria-selected={on}
            contentStyle={{ alignItems: "center", height: "100%", justifyContent: "center", paddingHorizontal: 10 }}
            // 36 drawn + 4 above and below = a 44 touch (pick 1); no side slop, so a tap never lands on the next tab.
            hitSlop={{ bottom: 4, top: 4 }}
            key={option.value}
            onLayout={thumb.measure(option.value)}
            onPress={() => {
              // Only a real switch ticks: tapping the tab you are on changes nothing.
              if (!on) {
                playHaptic("segmentChange");
                thumb.slideTo(option.value);
              }
              onChange(option.value);
            }}
            style={[
              // Sized to its words first, then a share of the spare width: an
              // equal third clipped "How to earn points" onto a hidden second line.
              { borderRadius: GUIDE_ROUND, flexBasis: "auto", flexGrow: 1, flexShrink: 1, height: 36 },
              // The pill takes over once it knows where this tab is.
              on && !thumb.measured ? [{ backgroundColor: band ? GUIDE_ON_BAND.white : g.raised }, band ? null : GUIDE_SHADOW.lift] : null,
            ]}
          >
            <SegmentLabel band={band} label={option.label} on={on} />
          </SpringPressable>
        );
      })}
    </View>
  );
}

/** Search (guide 4 and 7): 44, Line edge, full round, 20 icon; typing shows Ink words and a clear button. */
export function GuideSearch({ onChange, placeholder, value }: { onChange: (value: string) => void; placeholder: string; value: string }) {
  const g = useGuide();
  const tc = useCopy();
  return (
    <View
      style={{ alignItems: "center", borderColor: g.line, borderRadius: GUIDE_ROUND, borderWidth: 1, flexDirection: "row", gap: 8, height: 44, paddingHorizontal: 16 }}
    >
      <Search color={g.ink3} size={20} />
      <TextInput
        accessibilityLabel={placeholder}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={g.ink3}
        style={{ color: g.ink, flex: 1, fontSize: 14, lineHeight: 20, minWidth: 0, outlineStyle: "none", paddingVertical: 0 } as never}
        value={value}
      />
      {value ? (
        <MotionPressable accessibilityLabel={tc("Clear search")} accessibilityRole="button" hitSlop={12} hoverLift={false} onPress={() => onChange("")}>
          <XCircle color={g.ink3} size={20} />
        </MotionPressable>
      ) : null}
    </View>
  );
}

/** Month pill (guide 4): 36, Line edge, 16 icon + 14 Bold words + 16 arrow. */
export function GuidePill({ icon: Icon, label, onPress, testID }: { icon: IconComponent; label: string; onPress: () => void; testID?: string }) {
  const g = useGuide();
  return (
    <View style={{ flexDirection: "row" }}>
      <MotionPressable
        accessibilityRole="button"
        hitSlop={{ bottom: 4, top: 4 }}
        hoverLift={false}
        onPress={onPress}
        pressedTint={g.surface}
        testID={testID}
        style={{
          alignItems: "center",
          backgroundColor: "transparent",
          borderColor: g.line,
          borderRadius: GUIDE_ROUND,
          borderWidth: 1,
          flexDirection: "row",
          gap: 8,
          height: 36,
          paddingHorizontal: 12,
        }}
      >
        <Icon color={g.ink} size={16} />
        <GText bold size={14}>
          {label}
        </GText>
        <ChevronDown color={g.ink2} size={16} />
      </MotionPressable>
    </View>
  );
}

/** "Copied" with a tick for 2 seconds after a copy (guide 7). */
export function useGuideCopiedFlag(): [boolean, () => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return [
    copied,
    () => {
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    },
  ];
}

/**
 * Copy pill (guide 7): Tint, 28 high, Copy 16 + 12 Bold Green text; after a tap "Copied" with a tick for 2 seconds.
 * A copy ticks once (valueCopied) and the check pops in (owner ask, 2026-10-18).
 */
export function GuideCopyPill({ value }: { value: string }) {
  const g = useGuide();
  const tc = useCopy();
  const reducedMotion = useReducedMotion();
  const [copied, flagCopied] = useGuideCopiedFlag();
  const Icon = copied ? Check : Copy;
  return (
    <MotionPressable
      accessibilityLabel={`${tc("Copy")} ${value}`}
      accessibilityRole="button"
      hitSlop={{ bottom: 8, top: 8 }}
      hoverLift={false}
      onPress={() => {
        void copyToClipboard(value).then((ok) => {
          if (!ok) return;
          playHaptic("valueCopied");
          flagCopied();
        });
      }}
      style={{ alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, flexDirection: "row", gap: 4, height: 28, paddingHorizontal: 12 }}
    >
      {/* Keyed by the state: the check mounts fresh, so it pops as it appears. */}
      <GuidePopIn from={0.6} key={copied ? "copied" : "copy"} pop={guidePop({ now: copied, reducedMotion, was: false })} testID="guide-copy-icon">
        <Icon color={g.green} size={16} />
      </GuidePopIn>
      <GText bold color={g.green} size={12}>
        {copied ? tc("Copied") : tc("Copy")}
      </GText>
    </MotionPressable>
  );
}
