import type { WalletWidgetLike } from "./widgetWriter";

/**
 * The ONLY module that pulls the wallet widget (and with it `expo-widgets` and
 * `@expo/ui`) into the app graph.
 *
 * Reached only through the writer's lazy `require`, so neither package enters
 * the vitest node graph. Metro resolves `./walletWidget` per platform:
 * `walletWidget.ios.tsx` (SwiftUI), `walletWidget.android.tsx` (Jetpack
 * Compose / Glance), and `walletWidget.ts` (no widget) everywhere else. The
 * writer treats a throw here as "no native module", so a missing binary
 * degrades to no widget update rather than a crash.
 */
function loadWidget(): WalletWidgetLike | null {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require("./walletWidget") as {
    default: WalletWidgetLike | null;
  };
  return mod.default ?? null;
}

export const walletWidget: WalletWidgetLike | null = loadWidget();
