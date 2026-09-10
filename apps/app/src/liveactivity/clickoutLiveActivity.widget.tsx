import { HStack, Image, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import {
  activityBackgroundTint,
  cornerRadius,
  font,
  foregroundStyle,
  lineLimit,
  padding,
} from "@expo/ui/swift-ui/modifiers";
import { createLiveActivity, type LiveActivityEnvironment } from "expo-widgets";

import { LIVE_ACTIVITY_PALETTE as C } from "./clickoutLiveActivityPalette";
import type { ClickoutLiveActivityProps } from "./clickoutSession";

/**
 * The click-out session card, rendered by the WidgetKit extension.
 *
 * THIS FILE RUNS IN A DIFFERENT PROCESS AND A DIFFERENT RUNTIME.
 * The `'widget'` directive compiles the function to SwiftUI. There are no
 * hooks, no async, and the serializer DROPS module scope — so every displayed
 * value must arrive through `props`. That is why the app translates first
 * (`buildClickoutLiveActivityProps`) and hands over finished strings; the
 * widget can neither call `tc()` nor reach a catalog.
 *
 * Two upstream defects are designed around rather than worked around:
 *   - expo/expo#47166: `environment.colorScheme` is always "light" here, so it
 *     is never read. The palette is fixed and painted on our own ground.
 *   - expo/expo#47872: tapping the Dynamic Island opens the app but drops the
 *     deep link. No slot may instruct a tap, so nothing is promised and the
 *     degradation breaks no promise. The URL is attached by `start()`.
 *
 * There is deliberately no timer in any slot. `Text` does support
 * `timerInterval` / `dateStyle="timer"`, and a countdown would keep ticking
 * with the app dead — which is exactly the problem. Real attribution is 30
 * days; a ticking card that vanishes in hours reads as "cashback stopped".
 * The card states a completed fact and prints the real day count instead.
 */
const ClickoutLiveActivity = (
  props: ClickoutLiveActivityProps,
  _environment: LiveActivityEnvironment,
) => {
  "widget";

  const rateChip = (
    <Text
      modifiers={[
        font({ size: 13, weight: "semibold" }),
        foregroundStyle(C.onAccent),
        padding({ horizontal: 8, vertical: 4 }),
        cornerRadius(8),
      ]}
    >
      {props.rateLabel}
    </Text>
  );

  // Colour is never the only encoding (WCAG 1.4.1): the reached step carries a
  // check glyph, the pending ones a hollow marker, and all three keep their
  // translated word.
  const steps = (
    <HStack modifiers={[padding({ top: 4 })]}>
      <Text modifiers={[font({ size: 12 }), foregroundStyle(C.accent)]}>
        {`✓ ${props.stepPurchase}`}
      </Text>
      <Text modifiers={[font({ size: 12 }), foregroundStyle(C.mutedText)]}>
        {`  ·  ○ ${props.stepTracking}`}
      </Text>
      <Text modifiers={[font({ size: 12 }), foregroundStyle(C.mutedText)]}>
        {`  ·  ○ ${props.stepConfirm}`}
      </Text>
    </HStack>
  );

  return {
    banner: (
      <VStack
        modifiers={[padding({ all: 14 }), activityBackgroundTint(C.background)]}
      >
        <HStack>
          <Text
            modifiers={[
              font({ size: 15, weight: "semibold" }),
              foregroundStyle(C.text),
              lineLimit(1),
            ]}
          >
            {props.merchantName}
          </Text>
          <Spacer />
          {rateChip}
        </HStack>
        <Text
          modifiers={[
            font({ size: 14, weight: "semibold" }),
            foregroundStyle(C.text),
            lineLimit(2),
          ]}
        >
          {props.headline}
        </Text>
        <Text
          modifiers={[
            font({ size: 12 }),
            foregroundStyle(C.mutedText),
            lineLimit(3),
          ]}
        >
          {props.body}
        </Text>
        {steps}
      </VStack>
    ),

    // Compact Dynamic Island holds roughly four to seven glyphs. Any WORD it
    // could hold ("Tracking", "Live") is a misread waiting to happen, and any
    // clock is the misread. The rate is the one payload that stays true
    // forever, and it is omitted entirely when it will not fit.
    compactLeading: <Image systemName="tag.fill" color={C.accent} />,
    compactTrailing: (
      <Text modifiers={[font({ size: 12 }), foregroundStyle(C.text)]}>
        {props.rateLabel}
      </Text>
    ),
    minimal: <Image systemName="tag.fill" color={C.accent} />,

    expandedLeading: (
      <VStack modifiers={[padding({ all: 8 })]}>
        <Image systemName="tag.fill" color={C.accent} />
        <Text
          modifiers={[
            font({ size: 12 }),
            foregroundStyle(C.mutedText),
            lineLimit(1),
          ]}
        >
          {props.merchantName}
        </Text>
      </VStack>
    ),
    expandedTrailing: <VStack modifiers={[padding({ all: 8 })]}>{rateChip}</VStack>,
    expandedCenter: (
      <Text
        modifiers={[
          font({ size: 14, weight: "semibold" }),
          foregroundStyle(C.text),
          lineLimit(2),
        ]}
      >
        {props.headline}
      </Text>
    ),
    expandedBottom: (
      <VStack modifiers={[padding({ horizontal: 8, bottom: 8 })]}>
        <Text
          modifiers={[
            font({ size: 12 }),
            foregroundStyle(C.mutedText),
            lineLimit(3),
          ]}
        >
          {props.body}
        </Text>
        {steps}
      </VStack>
    ),
  };
};

export default createLiveActivity<ClickoutLiveActivityProps>(
  "ClickoutLiveActivity",
  ClickoutLiveActivity,
);
