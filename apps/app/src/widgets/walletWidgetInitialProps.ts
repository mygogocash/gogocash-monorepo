import type { WalletWidgetProps } from "./walletWidgetTypes";

/**
 * What the wallet widget shows before the app has written anything: the
 * English signed-out card in the default green style.
 *
 * WHY THIS FILE IS WRITTEN OUT BY HAND
 * ------------------------------------
 * `app.config.js` points `initialLayout` at the widget layouts so the widget
 * renders before the app is first opened. expo-widgets builds that registry at
 * native build time with its own Metro config
 * (`node_modules/expo-widgets/layout-registry.metro.config.js`), which resolves
 * relative imports only and turns every package or `@mobile/*` import into an
 * empty module. A palette imported from `@mobile/theme/colorPalettes` would be
 * `undefined` there and fail the native build. So this file imports nothing at
 * runtime, and `home-widget-snapshot.test.ts` pins it, value for value, to the
 * token-derived palette and the copy table.
 *
 * It holds no wallet data by construction: a fresh install, or a widget added
 * before the app has run, must never show money.
 */
export const WALLET_WIDGET_INITIAL_PROPS: WalletWidgetProps = {
  state: "signedOut",
  brandName: "GoGoCash",
  brandMark: "G",
  readyLabel: "",
  readyAmount: "",
  pendingLabel: "",
  pendingAmount: "",
  pendingLine: "",
  amountHiddenLabel: "",
  latestLabel: "",
  latestAmount: "",
  latestStatus: "",
  updatedLabel: "",
  signedOutMessage: "Sign in to see your cashback",
  openUrl: "gogocash://login",
  colors: {
    background: "#005D46",
    ink: "#FFFFFF",
    soft: "#D8F8EF",
    brandLabel: "#D8F8EF",
    mark: "#00CC99",
    markInk: "#FFFFFF",
    divider: "#2E7F69",
    strip: "#0B6E54",
  },
  colorsDark: null,
};
