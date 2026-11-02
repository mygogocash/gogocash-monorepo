/**
 * Test-harness stub: expo-status-bar 58.0.4 added build/ExpoStatusBar.js, which
 * imports from "expo", so the real package now loads the full Expo entry and its
 * Expo.fx side effects. ThemeProvider imports it, and vitest.render.setup.ts loads
 * ThemeProvider while its own imports still run, before it defines the __DEV__
 * global that Expo.fx reads at load. The node suite cannot load "expo" at all:
 * Node rejects its extensionless ESM imports (#5161).
 *
 * StatusBar renders nothing, as in the package's own web build
 * (build/StatusBar.web.js): the status bar is native chrome. Only StatusBar is
 * stubbed, not the web build's other exports, because app code only renders
 * <StatusBar style={...} /> (ThemeProvider, FlashSaleScreenV2).
 */
export function StatusBar(): null {
  return null;
}
