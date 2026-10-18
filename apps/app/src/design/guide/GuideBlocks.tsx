import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import Animated, { interpolateColor, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";

import { copyToClipboard } from "@mobile/lib/clipboard";
import { useCopy } from "@mobile/i18n/useCopy";
import { TextInput } from "@mobile/theme/AppText";
import { Check, ChevronDown, Copy, Search, XCircle, type IconComponent } from "@mobile/theme/icons";

import { GuideButton } from "./GuideControls";
import { GuideGradientFill } from "./GuideGradient";
import { GText } from "./GuideText";
import { GuidePopIn } from "./GuideMotion";
import { guidePop } from "./guideSegmentedModel";
import { GUIDE, GUIDE_BAND_STOPS, GUIDE_ROUND, GUIDE_SHADOW } from "./guideTokens";
import { useSlidingThumb } from "./useSlidingThumb";

/**
 * Page top · money (guide 5): Green tint band, the page's own header row, and
 * the money card hanging 96 into the white page below (Profile, Wallet).
 */
export function GuideTintTop({ card, header }: { card: ReactNode; header: ReactNode }) {
  // The band runs under the status bar; its header starts below it.
  const insets = useSafeAreaInsets();
  return (
    <View>
      <View style={{ backgroundColor: GUIDE.tint, gap: 20, paddingHorizontal: 16, paddingTop: insets.top + 16 }}>
        {header}
        <View style={{ marginBottom: -96 }}>{card}</View>
      </View>
      <View style={{ height: 96 }} />
    </View>
  );
}

/** Money card (guide 5): Band gradient, 20 corners, 20 padding, two faint rings; 16 label, 28 money, a second figure and a button. */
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
  return (
    <View style={{ backgroundColor: GUIDE_BAND_STOPS[1][1], borderRadius: 20, gap: 32, overflow: "hidden", padding: 20 }} testID="guide-money-card">
      <GuideGradientFill stops={GUIDE_BAND_STOPS} />
      <View style={{ borderColor: "rgba(255, 255, 255, 0.18)", borderRadius: GUIDE_ROUND, borderWidth: 2, height: 180, position: "absolute", right: -40, top: -30, width: 180 }} />
      <View style={{ borderColor: "rgba(255, 255, 255, 0.12)", borderRadius: GUIDE_ROUND, borderWidth: 2, height: 220, position: "absolute", right: 30, top: 40, width: 220 }} />
      <View>
        <GText bold color={GUIDE.white} size={16}>
          {label}
        </GText>
        <View style={{ alignItems: "baseline", flexDirection: "row", gap: 8 }}>
          <GText bold color={GUIDE.white} size={28} testID="guide-money-amount">
            {amount}
          </GText>
          <GText bold color={GUIDE.white} size={14}>
            {currency}
          </GText>
        </View>
      </View>
      <View style={{ alignItems: "flex-end", flexDirection: "row", justifyContent: "space-between" }}>
        <View>
          <GText color={GUIDE.onBandWords} size={14}>
            {subLabel}
          </GText>
          <GText bold color={GUIDE.white} size={16}>
            {subValue}
          </GText>
        </View>
        {action ? <GuideButton icon={action.icon} kind="bandSmall" label={action.label} onPress={action.onPress} /> : null}
      </View>
    </View>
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
  const reducedMotion = useReducedMotion();
  const idle = band ? GUIDE.white : GUIDE.ink2;
  const picked = band ? GUIDE.greenText : GUIDE.ink;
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
  const band = tone === "onBand";
  const thumb = useSlidingThumb(value);

  return (
    <View
      accessibilityRole="tablist"
      style={{ backgroundColor: band ? GUIDE.onBandSoft : GUIDE.surface, borderRadius: GUIDE_ROUND, flexDirection: "row", padding: 3 }}
    >
      <Animated.View
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[
          { backgroundColor: GUIDE.white, borderRadius: GUIDE_ROUND, bottom: 3, left: 0, pointerEvents: "none", position: "absolute", top: 3 },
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
              on && !thumb.measured ? [{ backgroundColor: GUIDE.white }, band ? null : GUIDE_SHADOW.lift] : null,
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
  const tc = useCopy();
  return (
    <View
      style={{ alignItems: "center", borderColor: GUIDE.line, borderRadius: GUIDE_ROUND, borderWidth: 1, flexDirection: "row", gap: 8, height: 44, paddingHorizontal: 16 }}
    >
      <Search color={GUIDE.ink3} size={20} />
      <TextInput
        accessibilityLabel={placeholder}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={GUIDE.ink3}
        style={{ color: GUIDE.ink, flex: 1, fontSize: 14, lineHeight: 20, minWidth: 0, outlineStyle: "none", paddingVertical: 0 } as never}
        value={value}
      />
      {value ? (
        <Pressable accessibilityLabel={tc("Clear search")} accessibilityRole="button" hitSlop={12} onPress={() => onChange("")}>
          <XCircle color={GUIDE.ink3} size={20} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** Month pill (guide 4): 36, Line edge, 16 icon + 14 Bold words + 16 arrow. */
export function GuidePill({ icon: Icon, label, onPress }: { icon: IconComponent; label: string; onPress: () => void }) {
  return (
    <View style={{ flexDirection: "row" }}>
      <Pressable
        accessibilityRole="button"
        hitSlop={{ bottom: 4, top: 4 }}
        onPress={onPress}
        style={({ pressed }) => ({
          alignItems: "center",
          backgroundColor: pressed ? GUIDE.surface : "transparent",
          borderColor: GUIDE.line,
          borderRadius: GUIDE_ROUND,
          borderWidth: 1,
          flexDirection: "row",
          gap: 8,
          height: 36,
          paddingHorizontal: 12,
        })}
      >
        <Icon color={GUIDE.ink} size={16} />
        <GText bold size={14}>
          {label}
        </GText>
        <ChevronDown color={GUIDE.ink2} size={16} />
      </Pressable>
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
  const tc = useCopy();
  const reducedMotion = useReducedMotion();
  const [copied, flagCopied] = useGuideCopiedFlag();
  const Icon = copied ? Check : Copy;
  return (
    <Pressable
      accessibilityLabel={`${tc("Copy")} ${value}`}
      accessibilityRole="button"
      hitSlop={{ bottom: 8, top: 8 }}
      onPress={() => {
        void copyToClipboard(value).then((ok) => {
          if (!ok) return;
          playHaptic("valueCopied");
          flagCopied();
        });
      }}
      style={{ alignItems: "center", backgroundColor: GUIDE.tint, borderRadius: GUIDE_ROUND, flexDirection: "row", gap: 4, height: 28, paddingHorizontal: 12 }}
    >
      {/* Keyed by the state: the check mounts fresh, so it pops as it appears. */}
      <GuidePopIn from={0.6} key={copied ? "copied" : "copy"} pop={guidePop({ now: copied, reducedMotion, was: false })} testID="guide-copy-icon">
        <Icon color={GUIDE.green} size={16} />
      </GuidePopIn>
      <GText bold color={GUIDE.green} size={12}>
        {copied ? tc("Copied") : tc("Copy")}
      </GText>
    </Pressable>
  );
}
