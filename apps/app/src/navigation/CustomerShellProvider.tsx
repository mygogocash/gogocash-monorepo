import type { CustomerShell } from "@gogocash/contracts";
import {
  createContext,
  useContext,
  useRef,
  useState,
  useSyncExternalStore,
  type PropsWithChildren,
} from "react";
import { Platform, useWindowDimensions } from "react-native";
import { getUiFlag } from "@mobile/analytics/uiFlags";
import {
  isMobileSessionSnapshotHydrated,
  readMobileSessionSnapshotCache,
  subscribeMobileSessionSnapshotCache,
} from "@mobile/auth/mobileSessionSnapshotCache";
import type { MobileSession } from "@mobile/auth/session";
import { getMobileEnv } from "@mobile/config/env";
import { getResponsiveHomeLayoutMetrics } from "@mobile/design/webDesignParity";
import { detectDeviceRegion } from "@mobile/i18n/detectDeviceRegion";
import { readStoredRegion } from "@mobile/i18n/regionStorage";
import { isSupportedRegion } from "@mobile/i18n/regionTypes";
import { fetchAppChrome } from "@mobile/navigation/appChrome";
import { resolveBottomNavMarket } from "@mobile/navigation/bottomNavMarketItems";
import { readOnboardingSeen } from "@mobile/onboarding/onboardingSeen";
import {
  createCustomerShellLaunchSource,
  resolveCustomerShellVariant,
  resolveShellLaunchHold,
  type CustomerShellLaunchDeps,
  type CustomerShellLaunchSource,
  type CustomerShellStore,
  type CustomerShellVariant,
} from "./customerShellVariant";

export const CustomerShellContext =
  createContext<CustomerShellVariant>("legacy");

async function resolveShellStore(): Promise<CustomerShellStore | null> {
  if (Platform.OS === "web") {
    try {
      return globalThis.localStorage ?? null;
    } catch {
      // Some embedded webviews throw on property access.
      return null;
    }
  }
  try {
    return (await import("@react-native-async-storage/async-storage")).default;
  } catch {
    return null;
  }
}

function readExperimentShell(): unknown {
  return getUiFlag("customer-shell-v2", "legacy", ["legacy", "v2"]);
}

/**
 * The market's customer.shell cell, through the same fetch (and last-good
 * cache) the bottom bar uses, so the tree's first chrome read is warm too.
 * Undefined when the chrome is unreachable and nothing was seen before.
 */
export async function fetchLaunchCustomerShell(
  market: string,
  fetchImpl: typeof fetch = fetch,
  apiUrl: string = getMobileEnv().apiUrl,
): Promise<CustomerShell | undefined> {
  return (await fetchAppChrome(apiUrl, fetchImpl, market))?.customer.shell;
}

/**
 * The session snapshot once the session store's first read has landed. On
 * native that read runs in AppProviders beside this one (it always writes,
 * even on error), so this settles within the launch.
 */
function hydratedSessionSnapshot(): Promise<MobileSession | null> {
  if (isMobileSessionSnapshotHydrated()) {
    return Promise.resolve(readMobileSessionSnapshotCache());
  }
  return new Promise((resolve) => {
    const unsubscribe = subscribeMobileSessionSnapshotCache(() => {
      if (!isMobileSessionSnapshotHydrated()) return;
      unsubscribe();
      resolve(readMobileSessionSnapshotCache());
    });
  });
}

/**
 * Whether this device launched before the shell store existed, from the
 * existing readers only (no new storage key): the onboarding seen flag, or a
 * cached session. True as soon as either says so; false once both say no.
 */
export function readLaunchReturningMarker(): Promise<boolean> {
  return new Promise((resolve) => {
    let pending = 2;
    const answer = (returning: boolean) => {
      if (returning) {
        resolve(true);
        return;
      }
      pending -= 1;
      if (pending === 0) resolve(false);
    };
    readOnboardingSeen().then(
      (seen) => answer(seen === true),
      () => answer(false),
    );
    hydratedSessionSnapshot().then(
      (session) => answer(session !== null),
      () => answer(false),
    );
  });
}

function defaultLaunchDeps(): CustomerShellLaunchDeps {
  return {
    fetchShell: (market) => fetchLaunchCustomerShell(market),
    store: resolveShellStore,
    readReturningMarker: readLaunchReturningMarker,
    readRegionPick: async () => {
      const stored = await readStoredRegion();
      return isSupportedRegion(stored) ? stored : null;
    },
    detectRegion: detectDeviceRegion,
    readSessionMarket: () => {
      const market = readMobileSessionSnapshotCache()?.market;
      return typeof market === "string" ? market : undefined;
    },
    resolveMarket: resolveBottomNavMarket,
    // Consented experiments only: a no-op client before consent answers the
    // safe default, which is legacy.
    readExperiment: readExperimentShell,
    setTimer: (callback, ms) => {
      setTimeout(callback, ms);
    },
  };
}

let launchSource: CustomerShellLaunchSource | null = null;

/** One source per JS runtime, which is one app launch. */
function getLaunchSource(): CustomerShellLaunchSource {
  launchSource ??= createCustomerShellLaunchSource(defaultLaunchDeps());
  launchSource.start();
  return launchSource;
}

export function resetCustomerShellLaunchSourceForTests(
  source: CustomerShellLaunchSource | null = null,
): void {
  launchSource = source;
}

/** Read once per app launch, outside the keyed account tree. Late chrome or
 * flag loading, login, and consent changes take effect on the next launch,
 * never mid-journey.
 *
 * Order (Welcome & Get started D2): the market's app-chrome `customer.shell`
 * (this launch's answer, else the one remembered from the last launch), then
 * the consented PostHog `customer-shell-v2` experiment, then legacy.
 */
function readLaunchVariant(): CustomerShellVariant {
  const previewV2 =
    __DEV__ && process.env.EXPO_PUBLIC_CUSTOMER_SHELL_PREVIEW === "v2";
  try {
    return getLaunchSource().resolve({ previewV2 });
  } catch {
    // Today's behaviour, exactly: preview, else the consented experiment.
    return previewV2 ? "v2" : resolveCustomerShellVariant(readExperimentShell());
  }
}

/** Stands in for a source that failed to build: nothing to wait for. */
const NO_HOLD_SOURCE: Pick<
  CustomerShellLaunchSource,
  "settled" | "remembered" | "subscribe"
> = {
  settled: () => true,
  remembered: () => true,
  subscribe: () => () => undefined,
};

function launchSourceOrNoHold(): Pick<
  CustomerShellLaunchSource,
  "settled" | "remembered" | "subscribe"
> {
  try {
    return getLaunchSource();
  } catch {
    return NO_HOLD_SOURCE;
  }
}

/**
 * True while AppProviders should keep the routed tree (and so this
 * provider's one-per-launch shell read) waiting for the market's shell
 * answer: launch 1 on a fresh install only. Never longer than
 * CUSTOMER_SHELL_LAUNCH_HOLD_MS, and never for a returning launch, with or
 * without the Launch V2 overlay (`resolveShellLaunchHold`).
 *
 * Latched: once released it never holds again this launch, because holding
 * after `appReady` would unmount the routed tree.
 */
export function useCustomerShellLaunchHold(): boolean {
  const source = launchSourceOrNoHold();
  const settled = useSyncExternalStore(
    source.subscribe,
    source.settled,
    source.settled,
  );
  const remembered = useSyncExternalStore(
    source.subscribe,
    source.remembered,
    source.remembered,
  );
  const released = useRef(false);
  if (released.current) return false;
  const hold = resolveShellLaunchHold({
    platform: Platform.OS,
    settled,
    remembered,
  });
  if (!hold) released.current = true;
  return hold;
}

export function CustomerShellProvider({
  children,
  ready = true,
}: PropsWithChildren<{ ready?: boolean }>) {
  // Start the chrome read at the very first render, in parallel with fonts and
  // session hydration, so the answer is usually in before `ready`.
  useState(() => {
    try {
      getLaunchSource();
    } catch {
      // A broken source must never take the app down; readLaunchVariant falls back.
    }
    return null;
  });
  const [variant, setVariant] = useState<CustomerShellVariant | null>(() =>
    ready ? readLaunchVariant() : null,
  );
  // Resolve at the first ready render, before routes paint. This provider sits
  // outside both the auth bootstrap and the native consent/vendor subtree.
  if (ready && variant === null) setVariant(readLaunchVariant());
  return (
    <CustomerShellContext.Provider value={variant ?? "legacy"}>
      {children}
    </CustomerShellContext.Provider>
  );
}

export function useCustomerShellVariant(): CustomerShellVariant {
  const variant = useContext(CustomerShellContext);
  const { width } = useWindowDimensions();
  return getResponsiveHomeLayoutMetrics(width).isDesktop ? "legacy" : variant;
}
