import type { ClickoutLiveActivityProps } from "./clickoutSession";

/**
 * Loader seam between the app and the ActivityKit native leaf.
 *
 * Structural copy of `src/gototrack/promptLiveActivityBridge.ts`, for the same
 * reason: the default loader `require`s the native module LAZILY, so the node
 * vitest project never pulls `expo-widgets` (and through it `@expo/ui` and
 * expo-modules-core) into a plain Node graph, where it cannot load. Tests bind
 * a fake loader instead and exercise every branch here for real.
 *
 * EVERYTHING IN THIS FILE IS FIRE-AND-FORGET AND MUST NEVER THROW.
 * The single call site is `trackAffiliateLinkOpened`, which runs on the
 * affiliate click-out money path immediately after `openTrackedDestination`
 * succeeds. A rejected promise or a thrown error there would turn a cosmetic
 * Lock Screen card into a broken earning journey. Every entry point swallows
 * its own failures deliberately — that is not a silent-failure smell, it is the
 * required blast-radius containment, and the alternative (letting ActivityKit
 * errors surface on the money path) is strictly worse.
 */

/** The subset of `LiveActivity<T>` this bridge uses. */
export type ClickoutLiveActivityInstance = {
  end(
    dismissalPolicy?: "default" | "immediate" | { after: Date },
    props?: ClickoutLiveActivityProps,
    contentDate?: Date,
  ): Promise<void>;
  update(
    props: ClickoutLiveActivityProps,
    staleDate?: Date,
  ): Promise<void>;
};

/** The subset of `LiveActivityFactory<T>` this bridge uses. */
export type ClickoutLiveActivityFactoryLike = {
  start(
    props: ClickoutLiveActivityProps,
    url?: string,
  ): ClickoutLiveActivityInstance;
  getInstances(): ClickoutLiveActivityInstance[];
};

type ClickoutLiveActivityLoader = () => ClickoutLiveActivityFactoryLike | null;

let clickoutLoader: ClickoutLiveActivityLoader | null = null;

export function bindClickoutLiveActivityLoader(
  loader: ClickoutLiveActivityLoader,
): void {
  clickoutLoader = loader;
}

export function getClickoutLiveActivityLoader(): ClickoutLiveActivityLoader {
  return clickoutLoader ?? (() => null);
}

export function resetClickoutLiveActivityLoaderForTests(): void {
  clickoutLoader = null;
}

export function bindDefaultClickoutLiveActivityLoader(): void {
  if (clickoutLoader) {
    return;
  }

  bindClickoutLiveActivityLoader(() => {
    try {
      // Lazy require keeps expo-widgets out of the vitest node path.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require("./clickoutLiveActivityNative") as {
        clickoutLiveActivityFactory: ClickoutLiveActivityFactoryLike | null;
      };
      return mod.clickoutLiveActivityFactory;
    } catch {
      // Missing native module (Expo Go, web, an older binary) is an expected
      // absence, not an error. No card, no crash.
      return null;
    }
  });
}

function resolveFactory(): ClickoutLiveActivityFactoryLike | null {
  try {
    return getClickoutLiveActivityLoader()();
  } catch {
    return null;
  }
}

/**
 * End every live card, optionally showing a final frame first.
 *
 * Sweeps `getInstances()` rather than a remembered handle on purpose: iOS may
 * have killed the app while the customer was away, so the only trustworthy
 * source of what is on the Lock Screen is ActivityKit itself.
 */
export function endClickoutLiveActivities(
  finalProps?: ClickoutLiveActivityProps,
): void {
  const factory = resolveFactory();
  if (!factory) return;

  try {
    for (const instance of factory.getInstances()) {
      void Promise.resolve(instance.end("immediate", finalProps)).catch(
        () => undefined,
      );
    }
  } catch {
    // Never let a Lock Screen cleanup failure reach the money path.
  }
}

/**
 * Start the click-out card, replacing any card already on screen.
 *
 * Single-session invariant: two "Cashback link saved" cards naming different
 * merchants cannot be told apart, so the previous trip's card is always ended
 * before the new one starts.
 */
export function startClickoutLiveActivity(
  props: ClickoutLiveActivityProps,
  deepLinkUrl: string,
): void {
  const factory = resolveFactory();
  if (!factory) return;

  try {
    endClickoutLiveActivities();
    factory.start(props, deepLinkUrl);
  } catch {
    // A card that fails to start must not fail the click-out.
  }
}
