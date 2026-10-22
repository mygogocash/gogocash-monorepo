import {
  isMobileSessionSnapshotHydrated,
  readMobileSessionSnapshotCache,
  subscribeMobileSessionSnapshotCache,
} from "@mobile/auth/mobileSessionSnapshotCache";
import {
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
  type MobileSession,
} from "@mobile/auth/session";

import { WALLET_WIDGET_INITIAL_PROPS } from "./walletWidgetInitialProps";
import type { WalletWidgetProps } from "./walletWidgetTypes";

/**
 * The only path from the app to the GoGoCash Wallet home-screen widget.
 *
 * Structural copy of `liveactivity/clickoutLiveActivityBridge.ts`: the default
 * loader `require`s the native module LAZILY, so the node vitest project never
 * pulls `expo-widgets` (and through it `@expo/ui` and expo-modules-core) into a
 * plain Node graph. Tests bind a fake loader and exercise every branch here.
 *
 * OWNERSHIP RULE
 * --------------
 * A widget sits on the home screen, outside the app's sign-in. So the writer
 * tracks whose wallet is on it:
 *   - sign-out, or a switch to another account, resets every widget to the
 *     signed-out card at once, before any data for the next account exists;
 *   - a wallet write is accepted only for the account signed in right now, so
 *     a fetch that resolves after a sign-out can never put the old member's
 *     money back.
 * The owner is held in memory only. It never enters the props.
 *
 * Everything here swallows its own failures. A widget that cannot be updated
 * (no native module in Expo Go or on web, a binary without the widget, an
 * unavailable app group) must not surface as an error anywhere in the app.
 */

/** The subset of expo-widgets' `Widget<WalletWidgetProps>` the writer uses. */
export type WalletWidgetLike = {
  updateSnapshot(props: WalletWidgetProps): void;
};

type WalletWidgetLoader = () => WalletWidgetLike | null;

/** Owner for a signed-in session whose account cannot be told apart. */
const UNSCOPED_SESSION_OWNER = "signed-in";

let loader: WalletWidgetLoader | null = null;
/**
 * Whose wallet may be on the widget: an owner key, `null` while signed out, or
 * `undefined` before the session has been read in this process.
 */
let owner: string | null | undefined;
/** The props last delivered, serialized, so identical pushes are skipped. */
let lastDelivered: string | null = null;
let signedOutCard: WalletWidgetProps = WALLET_WIDGET_INITIAL_PROPS;

export function bindWalletWidgetLoader(next: WalletWidgetLoader): void {
  loader = next;
}

export function bindDefaultWalletWidgetLoader(): void {
  if (loader) return;
  bindWalletWidgetLoader(() => {
    try {
      // Lazy require keeps expo-widgets out of the vitest node path.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require("./walletWidgetNative") as {
        walletWidget: WalletWidgetLike | null;
      };
      return mod.walletWidget;
    } catch {
      // Missing native module (Expo Go, web, an older binary) is an expected
      // absence, not an error.
      return null;
    }
  });
}

export function resetWalletWidgetWriterForTests(): void {
  loader = null;
  owner = undefined;
  lastDelivered = null;
  signedOutCard = WALLET_WIDGET_INITIAL_PROPS;
}

function resolveWidget(): WalletWidgetLike | null {
  try {
    return loader ? loader() : null;
  } catch {
    return null;
  }
}

/** Deliver props unless they are what the widget already has. */
function deliver(props: WalletWidgetProps): boolean {
  const serialized = JSON.stringify(props);
  if (serialized === lastDelivered) return false;
  const widget = resolveWidget();
  if (!widget) return false;
  try {
    widget.updateSnapshot(props);
    lastDelivered = serialized;
    return true;
  } catch {
    // Not recorded as delivered, so the next attempt retries.
    return false;
  }
}

/**
 * The owner key for a session: its account scope, or `null` when signed out.
 * A session with a token but no derivable account still counts as signed in.
 */
export function resolveWalletWidgetOwner(
  session: MobileSession | null | undefined,
): string | null {
  if (!resolveMobileSessionIdentity(session)) return null;
  return resolveMobileSessionAccountScope(session) ?? UNSCOPED_SESSION_OWNER;
}

/**
 * Tell the writer who is signed in now.
 *
 *   undefined -> null    cold start signed out: reset, clearing anything a
 *                        previous run (or a crash mid sign-out) left behind
 *   undefined -> account cold start signed in: keep the card until live figures
 *   A -> null            sign-out: reset now
 *   A -> B               account switch: reset now
 *   null -> account      sign-in: the card is already the signed-out one
 */
export function observeWalletWidgetOwner(next: string | null): void {
  if (owner === next) return;
  const previous = owner;
  owner = next;
  if (next === null || (previous !== undefined && previous !== null)) {
    deliver(signedOutCard);
  }
}

/**
 * Replace the signed-out card with the translated one. Re-pushed at once when
 * nobody is signed in, so a language change reaches the home screen.
 */
export function setWalletWidgetSignedOutCard(props: WalletWidgetProps): void {
  signedOutCard = props;
  if (owner === null) deliver(signedOutCard);
}

/**
 * Write wallet props for `forOwner`. Refused (returns false) unless that is
 * the account signed in right now; also false when nothing needed delivering.
 */
export function writeWalletWidgetSnapshot(
  forOwner: string,
  props: WalletWidgetProps,
): boolean {
  if (typeof owner !== "string" || forOwner !== owner) return false;
  return deliver(props);
}

/**
 * Follow the session snapshot cache, which every session write and clear
 * reaches (see `useMobileSessionSnapshot`). Reacting here, rather than on a
 * React render, resets the widget as soon as the session store reports the
 * change. Returns the unsubscribe function.
 */
export function startWalletWidgetSessionSync(): () => void {
  const sync = () => {
    // Before the first native read "no session" may only mean "not read yet".
    if (!isMobileSessionSnapshotHydrated()) return;
    observeWalletWidgetOwner(
      resolveWalletWidgetOwner(readMobileSessionSnapshotCache()),
    );
  };
  sync();
  return subscribeMobileSessionSnapshotCache(sync);
}
