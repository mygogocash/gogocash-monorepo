import { Box, Column, Row, Spacer, Text } from "@expo/ui/jetpack-compose";
import {
  background,
  cornerRadius,
  fillMaxSize,
  paddingAll,
  size,
  width,
} from "@expo/ui/jetpack-compose/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";

import { WALLET_WIDGET_INITIAL_PROPS } from "./walletWidgetInitialProps";
import type { WalletWidgetProps } from "./walletWidgetTypes";

/**
 * GoGoCash Wallet, Android home-screen widget: design N1 (2×2) and the
 * signed-out card, in styles S1 to S3. Same `createWidget` name and props as
 * `walletWidget.ios.tsx`; Metro picks this file on Android.
 *
 * THIS FUNCTION RUNS IN THE WIDGET'S OWN JS RUNTIME, NOT IN THE APP.
 * The `'widget'` directive serializes the function body alone: no hooks, no
 * async, no imports, no module scope. Every value arrives through `props`.
 *
 * expo-widgets 58.0.15 renders Android widgets with Glance and supports only a
 * subset of Jetpack Compose (see
 * node_modules/expo-widgets/android/src/main/java/expo/modules/widgets/ExpoWidgetEmittableTree.kt):
 *   - Modifiers: padding, size, width, height, fillMax*, wrapContent*,
 *     background and cornerRadius (Android 12+). Everything else is ignored,
 *     including `weight`, so "space between" is built from two full-size
 *     columns stacked in a Box, one aligned top and one aligned bottom.
 *   - Font weight is bold (700 and up) or normal; 500 and 600 render normal.
 *     Fonts are the system font.
 *   - NO TAP ACTION. Only Button types get a click action, and it is a
 *     broadcast back to the widget provider (WidgetInteractionAction.kt), not
 *     an activity launch. There is no deep-link or open-app action, so tapping
 *     this widget does nothing in 58.0.15. `props.openUrl` is carried for
 *     parity and unused here.
 *   - `environment` provides only `colorScheme`, which is what "auto" needs.
 *
 * The amount wraps to a second line rather than truncating: Glance has no
 * shrink-to-fit, and a cut-off balance would misstate money.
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

  const header = (
    <Row verticalAlignment="center">
      <Box
        contentAlignment="center"
        modifiers={[size(20, 20), background(c.mark), cornerRadius(6)]}
      >
        <Text color={c.markInk} style={{ fontSize: 12, fontWeight: "bold" }}>
          {props.brandMark}
        </Text>
      </Box>
      <Spacer modifiers={[width(6)]} />
      <Text color={c.brandLabel} maxLines={1} style={{ fontSize: 12 }}>
        {props.brandName}
      </Text>
    </Row>
  );

  const bottom =
    props.state === "signedOut" ? (
      <Text
        color={c.ink}
        maxLines={3}
        style={{ fontSize: 15, fontWeight: "bold" }}
      >
        {props.signedOutMessage}
      </Text>
    ) : (
      <Column>
        <Text color={c.soft} maxLines={1} style={{ fontSize: 12 }}>
          {props.readyLabel}
        </Text>
        <Text
          color={c.ink}
          maxLines={2}
          style={{ fontSize: 24, fontWeight: "bold" }}
        >
          {props.readyAmount}
        </Text>
        <Text color={c.soft} maxLines={2} style={{ fontSize: 12 }}>
          {props.pendingLine}
        </Text>
      </Column>
    );

  return (
    <Box
      modifiers={[
        fillMaxSize(),
        background(c.background),
        cornerRadius(28),
        paddingAll(18),
      ]}
    >
      <Column modifiers={[fillMaxSize()]} verticalArrangement="top">
        {header}
      </Column>
      <Column modifiers={[fillMaxSize()]} verticalArrangement="bottom">
        {bottom}
      </Column>
    </Box>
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
