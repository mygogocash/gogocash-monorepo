import { HStack, Rectangle, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  accessibilityLabel,
  background,
  containerBackground,
  cornerRadius,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  minimumScaleFactor,
  padding,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";

import { WALLET_WIDGET_INITIAL_PROPS } from "./walletWidgetInitialProps";
import type { WalletWidgetProps } from "./walletWidgetTypes";

/**
 * GoGoCash Wallet, iOS home-screen widget: designs A1 (systemSmall), A2
 * (systemMedium) and the signed-out card, in styles S1 to S3.
 *
 * THIS FUNCTION RUNS IN THE WIDGET EXTENSION, NOT IN THE APP.
 * The `'widget'` directive serializes the function body alone. There are no
 * hooks, no async, no imports and no module scope at run time: every value,
 * including each translated string and colour, arrives through `props`
 * (built by `widgetSnapshot.ts`). Helpers and constants must live inside the
 * function. Components and modifiers resolve to the widget runtime's own
 * `@expo/ui/swift-ui` globals.
 *
 * Children are never `null`: each card is assembled as a whole tree, so an
 * absent "Latest" strip is a different tree rather than a hole in one.
 *
 * A balance shrinks to fit (`minimumScaleFactor`); it is never truncated.
 *
 * Fonts are the system font. The DM Sans and Anuphan files are registered for
 * the app target by expo-font; the expo-widgets 58.0.15 plugin does not copy
 * fonts into the extension, so `font({ family })` would silently fall back.
 *
 * Tap: `widgetURL` opens `props.openUrl` (`gogocash://wallet`, or
 * `gogocash://login` on the signed-out card), routed by Expo Router.
 *
 * Colour scheme: `auto` ships both palettes and this picks one from
 * `environment.colorScheme`. expo/expo#47166 reports that value is always
 * "light" inside Live Activities; whether home-screen widgets share the defect
 * is unverified, so "auto" must be checked on a device before it is offered.
 */
const GoGoCashWallet = (
  props: WalletWidgetProps,
  environment: WidgetEnvironment,
) => {
  "widget";

  const c =
    props.colorsDark && environment.colorScheme === "dark"
      ? props.colorsDark
      : props.colors;
  const medium = environment.widgetFamily === "systemMedium";
  const root = [
    containerBackground(c.background, "widget"),
    widgetURL(props.openUrl),
  ];
  // A masked amount is read as "Amount hidden", not as a row of bullets.
  const maskedA11y = props.amountHiddenLabel
    ? [accessibilityLabel(props.amountHiddenLabel)]
    : [];

  const mark = (
    <Text
      modifiers={[
        font({ size: 12, weight: "bold" }),
        foregroundStyle(c.markInk),
        frame({ width: 20, height: 20 }),
        background(c.mark),
        cornerRadius(6),
        // The written brand name beside it says the same thing.
        accessibilityHidden(true),
      ]}
    >
      {props.brandMark}
    </Text>
  );
  const brand = (
    <Text
      modifiers={[
        font({ size: 12, weight: "semibold" }),
        foregroundStyle(c.brandLabel),
        lineLimit(1),
      ]}
    >
      {props.brandName}
    </Text>
  );
  const header = medium ? (
    <HStack spacing={6}>
      {mark}
      {brand}
      <Spacer />
      <Text
        modifiers={[
          font({ size: 11 }),
          foregroundStyle(c.soft),
          lineLimit(1),
        ]}
      >
        {props.updatedLabel}
      </Text>
    </HStack>
  ) : (
    <HStack spacing={6}>
      {mark}
      {brand}
      <Spacer />
    </HStack>
  );

  if (props.state === "signedOut") {
    return (
      <VStack alignment="leading" spacing={0} modifiers={root}>
        {header}
        <Spacer />
        <Text
          modifiers={[
            font({ size: medium ? 17 : 15, weight: "semibold" }),
            foregroundStyle(c.ink),
            lineLimit(3),
          ]}
        >
          {props.signedOutMessage}
        </Text>
      </VStack>
    );
  }

  if (!medium) {
    // A1 · Wallet · Small
    return (
      <VStack alignment="leading" spacing={0} modifiers={root}>
        {header}
        <Spacer />
        <VStack alignment="leading" spacing={2}>
          <Text
            modifiers={[
              font({ size: 12 }),
              foregroundStyle(c.soft),
              lineLimit(1),
            ]}
          >
            {props.readyLabel}
          </Text>
          <Text
            modifiers={[
              font({ size: 26, weight: "bold" }),
              foregroundStyle(c.ink),
              lineLimit(1),
              minimumScaleFactor(0.5),
              ...maskedA11y,
            ]}
          >
            {props.readyAmount}
          </Text>
          <Text
            modifiers={[
              font({ size: 12 }),
              foregroundStyle(c.soft),
              lineLimit(1),
              minimumScaleFactor(0.7),
            ]}
          >
            {props.pendingLine}
          </Text>
        </VStack>
      </VStack>
    );
  }

  // A2 · Wallet · Medium
  const amounts = (
    <HStack alignment="bottom" spacing={16}>
      <VStack alignment="leading" spacing={2}>
        <Text
          modifiers={[font({ size: 12 }), foregroundStyle(c.soft), lineLimit(1)]}
        >
          {props.readyLabel}
        </Text>
        <Text
          modifiers={[
            font({ size: 30, weight: "bold" }),
            foregroundStyle(c.ink),
            lineLimit(1),
            minimumScaleFactor(0.5),
            ...maskedA11y,
          ]}
        >
          {props.readyAmount}
        </Text>
      </VStack>
      <Spacer />
      <Rectangle
        modifiers={[frame({ width: 1, height: 40 }), foregroundStyle(c.divider)]}
      />
      <VStack alignment="leading" spacing={2}>
        <Text
          modifiers={[font({ size: 12 }), foregroundStyle(c.soft), lineLimit(1)]}
        >
          {props.pendingLabel}
        </Text>
        <Text
          modifiers={[
            font({ size: 20, weight: "semibold" }),
            foregroundStyle(c.ink),
            lineLimit(1),
            minimumScaleFactor(0.5),
            ...maskedA11y,
          ]}
        >
          {props.pendingAmount}
        </Text>
      </VStack>
    </HStack>
  );

  if (!props.latestLabel) {
    return (
      <VStack alignment="leading" spacing={0} modifiers={root}>
        {header}
        <Spacer />
        {amounts}
      </VStack>
    );
  }

  return (
    <VStack alignment="leading" spacing={0} modifiers={root}>
      {header}
      <Spacer />
      {amounts}
      <Spacer />
      <HStack
        spacing={6}
        modifiers={[
          padding({ horizontal: 10, vertical: 7 }),
          background(c.strip),
          cornerRadius(12),
        ]}
      >
        <Text
          modifiers={[font({ size: 12 }), foregroundStyle(c.soft), lineLimit(1)]}
        >
          {props.latestLabel}
        </Text>
        <Spacer />
        <Text
          modifiers={[
            font({ size: 12, weight: "semibold" }),
            foregroundStyle(c.ink),
            lineLimit(1),
          ]}
        >
          {props.latestAmount}
        </Text>
        <Text
          modifiers={[font({ size: 12 }), foregroundStyle(c.soft), lineLimit(1)]}
        >
          {props.latestStatus}
        </Text>
      </HStack>
    </VStack>
  );
};

/**
 * `GoGoCashWallet` must match `widgets[].name` in app.config.js. The initial
 * props are the signed-out card, so a widget added before the app has run
 * never shows money.
 */
export default createWidget<WalletWidgetProps>(
  "GoGoCashWallet",
  GoGoCashWallet,
  WALLET_WIDGET_INITIAL_PROPS,
);
