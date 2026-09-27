import * as ExpoLinking from "expo-linking";

import { posthogAnalytics } from "@mobile/analytics/createPostHogClient";
import { getUiFlag } from "@mobile/analytics/uiFlags";
import type { LaunchRemoteFlag } from "@mobile/launch/launchContract";
import {
  peekPendingDeepLink,
  resolveDeepLinkReplayTarget,
} from "@mobile/navigation/pendingDeepLink";
import { readOnboardingSeen } from "@mobile/onboarding/onboardingSeen";

/*
 * The inputs the launch decision needs that are not already in AppProviders
 * (splash brief §2.2). Nothing here blocks launch: every read starts no later
 * than the overlay's first effect (the remote-flag read at AppProviders module
 * scope) and the overlay shows frame 0 — the native splash's own image — while
 * it waits, capped at 700 ms.
 */

// ── introStarted: a device key so the intro never replays ────────────────────

/**
 * Written when the intro STARTS, not when it ends, so an OTA reload or a crash
 * mid-intro relaunches into the minimal variant rather than replaying it.
 * Versioned like `gogocash.onboarding.seen.v1`: a redesign that should play
 * again bumps `.v1` instead of migrating anything.
 */
export const INTRO_STARTED_STORAGE_KEY = "gogocash.launch.introStarted.v1";

/** The subset of Storage/AsyncStorage this module needs, sync or async. */
export type LaunchSignalsStore = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
};

let storeOverride: LaunchSignalsStore | null = null;
/** Session latch: flipped before the write, so an unwritable store cannot replay the intro. */
let introStartedThisSession = false;
let onboardingSeenRead: Promise<boolean> | null = null;
let remoteFlagRead: Promise<LaunchRemoteFlag> | null = null;
/** What this session last wrote for `launch-v2` (null: nothing yet, or it failed). */
let persistedRemoteFlag: LaunchRemoteFlag | null = null;
let stopRemoteFlagSync: (() => void) | null = null;

export function setLaunchSignalsStoreForTests(
  store: LaunchSignalsStore | null,
): void {
  storeOverride = store;
}

/** Test hook: forget the session latch, the shared reads and the flag sync. */
export function resetLaunchSignalsForTests(): void {
  introStartedThisSession = false;
  onboardingSeenRead = null;
  remoteFlagRead = null;
  persistedRemoteFlag = null;
  stopRemoteFlagSync?.();
}

async function resolveStore(): Promise<LaunchSignalsStore | null> {
  if (storeOverride) return storeOverride;
  try {
    // Native only: the overlay is off on web, so there is no localStorage branch.
    return (await import("@react-native-async-storage/async-storage")).default;
  } catch {
    return null;
  }
}

export async function readIntroStarted(): Promise<boolean> {
  if (introStartedThisSession) return true;
  try {
    const store = await resolveStore();
    return (await store?.getItem(INTRO_STARTED_STORAGE_KEY)) === "1";
  } catch {
    // An unreadable store reads as "not started": one more intro is a far
    // better failure than a launch that cannot decide.
    return false;
  }
}

export async function markIntroStarted(): Promise<void> {
  introStartedThisSession = true;
  try {
    const store = await resolveStore();
    await store?.setItem(INTRO_STARTED_STORAGE_KEY, "1");
  } catch {
    // Non-fatal: the latch covers this session; worst case a later cold start
    // on this install plays the intro once more.
  }
}

// ── onboarding seen: the same device flag, read far earlier ─────────────────

/**
 * Start the onboarding-seen read on the overlay's first effect and share it.
 * Today that read only happens after `appReady`, inside `useOnboardingGate`;
 * a second AsyncStorage read there costs about 1 ms. `onboardingSeen.ts` is
 * imported, never edited — the Welcome team owns it.
 */
export function readOnboardingSeenEarly(): Promise<boolean> {
  onboardingSeenRead ??= readOnboardingSeen();
  return onboardingSeenRead;
}

// ── deep links: always the minimal launch (owner decision 10) ────────────────

const DEV_CLIENT_HOST = "expo-development-client";

/**
 * True when a launch URL points anywhere but a bare Home: a path, or a query
 * (a referral `?ref=` / `?referral_id=`, an auth callback). Expo Go and the dev
 * client's own launch URLs are not deep links.
 */
export function isDeepLinkLaunchUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?/i.exec(
    url.trim(),
  );
  if (!match) return false;
  const [, scheme, host, , search = ""] = match;
  if (/^exp(\+[a-z0-9.-]+)?$/i.test(scheme) || host === DEV_CLIENT_HOST) {
    return false;
  }
  if (search.length > 1) return true;
  return resolveDeepLinkReplayTarget(url) !== null;
}

function readLinkingUrl(): string | null {
  try {
    return ExpoLinking.getLinkingURL() ?? null;
  } catch {
    return null;
  }
}

/**
 * A deep link was captured before first render (the early-capture buffer, read
 * without consuming it), or the app was launched by one. Synchronous.
 */
export function readLaunchDeepLink(): boolean {
  return (
    peekPendingDeepLink() !== null || isDeepLinkLaunchUrl(readLinkingUrl())
  );
}

// ── remote kill switch ───────────────────────────────────────────────────────

/**
 * PostHog UI flag `launch-v2`: `off` removes the overlay, `minimal` kills the
 * intro but keeps the minimal launch, `on` (the default) changes nothing.
 *
 * The decision is taken in the overlay's first 700 ms, long before any PostHog
 * client exists: native consent is deny-all until SecureStore hydrates, so the
 * SDK read there always answered the default. Instead the live value is
 * persisted on the device whenever PostHog loads flags, and the next cold start
 * reads it back inside the decision window: a remote change applies from the
 * next launch. It still cannot stop the intro for a brand-new install (nothing
 * has been persisted yet), so the build flag stays the real gate for the intro.
 */
export const LAUNCH_REMOTE_FLAG_KEY = "launch-v2";
export const LAUNCH_REMOTE_FLAG_VARIANTS = ["off", "minimal", "on"] as const;
export const LAUNCH_REMOTE_FLAG_DEFAULT: LaunchRemoteFlag = "on";
/** Device copy of the last-seen `launch-v2` value. Versioned like the intro key. */
export const LAUNCH_REMOTE_FLAG_STORAGE_KEY = "gogocash.launch.remoteFlag.v1";

function parseLaunchRemoteFlag(value: unknown): LaunchRemoteFlag | null {
  return typeof value === "string" &&
    (LAUNCH_REMOTE_FLAG_VARIANTS as readonly string[]).includes(value)
    ? (value as LaunchRemoteFlag)
    : null;
}

/**
 * The last-seen value, from the device. Shared per cold start, so AppProviders
 * can start it at module scope and the overlay awaits the same read. Never
 * rejects: unreadable, empty or unknown all read as the default.
 */
export function readLaunchRemoteFlag(): Promise<LaunchRemoteFlag> {
  remoteFlagRead ??= (async () => {
    try {
      const store = await resolveStore();
      const stored = await store?.getItem(LAUNCH_REMOTE_FLAG_STORAGE_KEY);
      return parseLaunchRemoteFlag(stored) ?? LAUNCH_REMOTE_FLAG_DEFAULT;
    } catch {
      return LAUNCH_REMOTE_FLAG_DEFAULT;
    }
  })();
  return remoteFlagRead;
}

/** Flags just loaded: write the live value if it changed this session. */
function persistLiveLaunchRemoteFlag(): void {
  // Flags have loaded, so an unset or disabled flag is a real "on" and clears
  // an earlier kill switch.
  const value = getUiFlag<LaunchRemoteFlag>(
    LAUNCH_REMOTE_FLAG_KEY,
    LAUNCH_REMOTE_FLAG_DEFAULT,
    LAUNCH_REMOTE_FLAG_VARIANTS,
  );
  if (value === persistedRemoteFlag) return;
  persistedRemoteFlag = value;
  void (async () => {
    try {
      const store = await resolveStore();
      await store?.setItem(LAUNCH_REMOTE_FLAG_STORAGE_KEY, value);
    } catch {
      // Non-fatal: the next flags load tries again.
      if (persistedRemoteFlag === value) persistedRemoteFlag = null;
    }
  })();
}

/**
 * Persist `launch-v2` every time PostHog loads flags. Idempotent; call it once
 * at startup. The SDK facade keeps the subscription across client rebuilds
 * (consent granted later, withdrawn, granted again), so subscribing before any
 * client exists is the point.
 */
export function startLaunchRemoteFlagSync(): () => void {
  if (stopRemoteFlagSync) return stopRemoteFlagSync;
  let unsubscribe: () => void = () => {};
  try {
    unsubscribe = posthogAnalytics.onFeatureFlags(persistLiveLaunchRemoteFlag);
  } catch {
    // Analytics must never take the launch down; the last value stands.
  }
  const stop = () => {
    if (stopRemoteFlagSync !== stop) return;
    stopRemoteFlagSync = null;
    unsubscribe();
  };
  stopRemoteFlagSync = stop;
  return stop;
}
