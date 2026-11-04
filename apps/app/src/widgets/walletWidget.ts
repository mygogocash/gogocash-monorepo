import type { WalletWidgetLike } from "./widgetWriter";

/**
 * Platforms with no home-screen widget (web). Metro picks
 * `walletWidget.ios.tsx` or `walletWidget.android.tsx` on native; this file is
 * what every other platform, and the TypeScript checker, resolves.
 */
const walletWidget: WalletWidgetLike | null = null;

export default walletWidget;
