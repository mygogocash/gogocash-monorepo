import { isCustomerShell, type CustomerShell } from "@gogocash/contracts";

import type { MobileBottomNavItem } from "./bottomNavMarketItems";

export type CustomerShellVariant = "legacy" | "v2";
export function resolveCustomerShellVariant(
  value: unknown,
): CustomerShellVariant {
  return value === "v2" ? "v2" : "legacy";
}

/*
 * Launch shell source (Welcome & Get started D2, owner 2026-09-27).
 *
 * The market's app-chrome `customer.shell` cell decides first, because it
 * answers before analytics consent and PostHog cannot. A launch uses this
 * launch's chrome answer when it has arrived, else the answer this device saw
 * for the same market on an earlier launch, else the consented PostHog
 * experiment, else legacy. The answer is read once per launch; a change lands
 * on the next launch, never mid-journey.
 */

export type LaunchCustomerShellInputs = {
  /** `EXPO_PUBLIC_CUSTOMER_SHELL_PREVIEW=v2` in a dev build. */
  readonly previewV2: boolean;
  /** This launch's chrome answer for the launch market; null until it arrives. */
  readonly chromeShell: CustomerShell | null;
  /** The answer remembered for the launch market from an earlier launch. */
  readonly storedShell: CustomerShell | null;
  /**
   * PostHog `customer-shell-v2`. Called only when the market is not on v2, so
   * a member the market already placed on v2 never logs an experiment
   * exposure.
   */
  readonly readExperiment: () => unknown;
};

export function resolveLaunchCustomerShellVariant(
  inputs: LaunchCustomerShellInputs,
): CustomerShellVariant {
  if (inputs.previewV2) return "v2";
  const marketShell = inputs.chromeShell ?? inputs.storedShell;
  if (marketShell === "v2") return "v2";
  return resolveCustomerShellVariant(inputs.readExperiment());
}

export const CUSTOMER_SHELL_STORAGE_KEY = "gogocash.customerShell.v1";

/**
 * Upper bound on how long a launch with no remembered answer should wait for
 * the market's chrome before it settles on the fallback. Shorter than the
 * chrome fetch timeout (2.5 s) on purpose: a slow network must not hold the
 * splash for long.
 */
export const CUSTOMER_SHELL_LAUNCH_HOLD_MS = 1_500;

/** Stored as `{ "TH": "v2", ... }`. Anything unexpected reads as nothing remembered. */
export function parseStoredCustomerShells(
  raw: unknown,
): Record<string, CustomerShell> {
  if (typeof raw !== "string" || raw === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {};
  }
  const shells: Record<string, CustomerShell> = {};
  for (const [market, shell] of Object.entries(parsed)) {
    if (/^[A-Za-z]{2}$/.test(market) && isCustomerShell(shell)) {
      shells[market.toUpperCase()] = shell;
    }
  }
  return shells;
}

/** The subset of Storage/AsyncStorage the source needs, sync or async. */
export type CustomerShellStore = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
};

export type CustomerShellLaunchDeps = {
  /** The market's `customer.shell` from GET /app-chrome; undefined when unreachable. */
  readonly fetchShell: (market: string) => Promise<CustomerShell | undefined>;
  readonly store: () => Promise<CustomerShellStore | null>;
  /**
   * Whether this device shows it launched before, from markers that predate
   * the shell store (the onboarding seen flag, a cached session). The store
   * key is new, so without this every existing member's first launch after
   * the update would hold like a fresh install. Never delays the chrome ask.
   */
  readonly readReturningMarker: () => Promise<boolean>;
  /** The member's explicit region pick, if any (LocaleProvider's stored region). */
  readonly readRegionPick: () => Promise<string | null>;
  readonly detectRegion: () => string;
  readonly readSessionMarket: () => string | null | undefined;
  readonly resolveMarket: (
    sessionMarket: string | null | undefined,
    region: string,
  ) => string;
  readonly readExperiment: () => unknown;
  readonly setTimer: (callback: () => void, ms: number) => void;
};

export type CustomerShellLaunchSource = {
  /** Idempotent. Reads storage and asks the market's chrome. */
  start(): void;
  /**
   * True once the launch has an answer it can trust (this launch's chrome, or
   * a remembered answer for the market) or the hold budget has run out.
   */
  settled(): boolean;
  /**
   * Whether this device has launched before: it remembered a shell answer for
   * ANY market, or a pre-existing marker says so (`readReturningMarker`).
   * `null` until the device store has been read, `false` on a fresh install
   * (it can still flip to `true` when a late marker lands). Subscribers hear
   * when it changes.
   */
  remembered(): boolean | null;
  subscribe(listener: () => void): () => void;
  /** The shell for this launch. Call once, when the app is ready to paint. */
  resolve(input: { previewV2: boolean }): CustomerShellVariant;
};

export function createCustomerShellLaunchSource(
  deps: CustomerShellLaunchDeps,
): CustomerShellLaunchSource {
  let started = false;
  let holdElapsed = false;
  let stored: Record<string, CustomerShell> | null = null;
  let regionPick: string | null = null;
  let prefetchMarket: string | null = null;
  let storeRead: Promise<void> | null = null;
  const fresh = new Map<string, CustomerShell>();
  const asked = new Set<string>();
  const answered = new Set<string>();
  const listeners = new Set<() => void>();
  let settledNow = false;
  let rememberedNow: boolean | null = null;
  /** A pre-existing marker said this device launched before. */
  let returningMarker = false;

  const storedFor = (market: string): CustomerShell | null =>
    stored !== null && Object.prototype.hasOwnProperty.call(stored, market)
      ? (stored[market] ?? null)
      : null;

  const recompute = () => {
    const next =
      holdElapsed ||
      (stored !== null &&
        prefetchMarket !== null &&
        (answered.has(prefetchMarket) || storedFor(prefetchMarket) !== null));
    const nextRemembered =
      stored === null
        ? null
        : Object.keys(stored).length > 0 || returningMarker;
    if (next === settledNow && nextRemembered === rememberedNow) return;
    settledNow = next;
    rememberedNow = nextRemembered;
    for (const listener of listeners) listener();
  };

  const safeStore = async (): Promise<CustomerShellStore | null> => {
    try {
      return await deps.store();
    } catch {
      return null;
    }
  };

  // Answers written this launch, merged over what was read so a second
  // market's write never drops the first.
  const written: Record<string, CustomerShell> = {};
  const remember = async (market: string, shell: CustomerShell) => {
    await storeRead;
    written[market] = shell;
    try {
      const store = await safeStore();
      if (!store) return;
      await store.setItem(
        CUSTOMER_SHELL_STORAGE_KEY,
        JSON.stringify({ ...(stored ?? {}), ...written }),
      );
    } catch {
      // Non-fatal: the next launch asks the chrome again.
    }
  };

  const ask = (market: string) => {
    if (asked.has(market)) return;
    asked.add(market);
    void (async () => {
      let shell: CustomerShell | undefined;
      try {
        shell = await deps.fetchShell(market);
      } catch {
        shell = undefined;
      }
      if (shell !== undefined) {
        fresh.set(market, shell);
        void remember(market, shell);
      }
      answered.add(market);
      recompute();
    })();
  };

  const launchRegion = () => regionPick ?? deps.detectRegion();

  return {
    start() {
      if (started) return;
      started = true;
      deps.setTimer(() => {
        holdElapsed = true;
        recompute();
      }, CUSTOMER_SHELL_LAUNCH_HOLD_MS);
      storeRead = (async () => {
        const [raw, pick] = await Promise.all([
          (async () => {
            try {
              const store = await safeStore();
              return store ? await store.getItem(CUSTOMER_SHELL_STORAGE_KEY) : null;
            } catch {
              return null;
            }
          })(),
          (async () => {
            try {
              return await deps.readRegionPick();
            } catch {
              return null;
            }
          })(),
        ]);
        stored = parseStoredCustomerShells(raw);
        regionPick = typeof pick === "string" && pick.trim() ? pick : null;
      })();
      void storeRead.then(() => {
        prefetchMarket = deps.resolveMarket(deps.readSessionMarket(), launchRegion());
        recompute();
        ask(prefetchMarket);
      });
      // Alongside the store, never ahead of the chrome ask: a slow marker
      // only flips `remembered` late, it never delays the shell answer.
      void (async () => {
        try {
          returningMarker = (await deps.readReturningMarker()) === true;
        } catch {
          returningMarker = false;
        }
        if (!returningMarker) return;
        await storeRead;
        recompute();
      })();
    },
    settled: () => settledNow,
    remembered: () => rememberedNow,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    resolve({ previewV2 }) {
      const market = deps.resolveMarket(deps.readSessionMarket(), launchRegion());
      // A signed-in member's market can differ from the one prefetched; ask
      // for it too so the next launch remembers the right answer.
      ask(market);
      return resolveLaunchCustomerShellVariant({
        previewV2,
        chromeShell: fresh.get(market) ?? null,
        storedShell: storedFor(market),
        readExperiment: deps.readExperiment,
      });
    },
  };
}

/**
 * Whether this launch holds the routed tree (and so the shell read) for the
 * market's shell answer. Owner call 2026-09-27: launch 1 on a fresh install
 * opens on the market's shell; the native splash never grows for a returning
 * member.
 *
 * - Web never holds: there is no splash to hide the wait behind, and desktop
 *   is always legacy.
 * - Settled (this launch's chrome answered, a remembered answer exists for
 *   the launch market, or CUSTOMER_SHELL_LAUNCH_HOLD_MS ran out) never holds.
 * - A returning launch never holds, with or without the Launch V2 overlay:
 *   a shell answer remembered (any market) or a pre-existing marker
 *   (onboarding seen, a cached session), so an existing member's first launch
 *   after this update is not a fresh install. The overlay covers members too
 *   (Sink In), and holding under it would still delay appReady. A returning
 *   launch picks up a changed shell on its next launch.
 * - Otherwise hold: a device that has never launched before (`null` = its
 *   store read is still in flight, a local read bounded by the same budget).
 *   Under the Launch V2 overlay the wait is invisible: the overlay only exits
 *   once a destination paints under it.
 */
export function resolveShellLaunchHold(input: {
  readonly platform: string;
  readonly settled: boolean;
  readonly remembered: boolean | null;
}): boolean {
  if (input.platform === "web") return false;
  if (input.settled) return false;
  return input.remembered !== true;
}

/*
 * Gojek pattern (owner calls 2026-09-27, 2026-09-28): Home / GoGoLink / Quest /
 * Message — GoGoLink right of Home (paste a link to earn). Message (was
 * Activity) opens the Message module, whose tabs are Messages | Promos |
 * Activity, so Promos left the bar. Profile is not a bar item: it opens from
 * the avatar at the top right of Home, and /profile stays a (tabs) route with
 * its own auth guard. The v2 icons have their own names so the legacy bar
 * keeps its Tag and Wallet glyphs.
 *
 * Message keeps `/wallet` as its identity (selection, re-tap, the auth guard
 * and every existing link), and lands on the Messages tab: `?tab=messages` is
 * the value the login round trip, pushes and the support thread already use.
 * A bare `/wallet` still opens the Activity tab (cashback history). The
 * landing carries `src=activity_tab` (a `CHAT_ENTRY_POINTS` value the login
 * round trip keeps), so `chat_hub_opened` credits the bar, not a deep link.
 *
 * Without Messages (chat flags off, as in production, or the market's slot or
 * both rows off) the tab is Activity again, with its receipt glyph, and lands
 * on a bare `/wallet`: nothing names a Messages tab that is not there.
 */
const HOME_ITEMS: readonly MobileBottomNavItem[] = [
  { label: "Home", href: "/", icon: "home" },
  { label: "GoGoLink", href: "/golink", icon: "golink" },
  { label: "Quest", href: "/quest", icon: "quest" },
];
const MESSAGE_ITEM: MobileBottomNavItem = {
  label: "Message",
  href: "/wallet",
  icon: "message",
  landingHref: "/wallet?tab=messages&src=activity_tab",
};
const ACTIVITY_ITEM: MobileBottomNavItem = {
  label: "Activity",
  href: "/wallet",
  icon: "activity",
};
const PRIMARY_ITEMS_WITH_MESSAGES = [...HOME_ITEMS, MESSAGE_ITEM];
const PRIMARY_ITEMS_WITHOUT_MESSAGES = [...HOME_ITEMS, ACTIVITY_ITEM];

/** `messages`: whether the Message module has its Messages tab (default on). */
export function resolveCustomerV2PrimaryItems({
  messages = true,
}: { readonly messages?: boolean } = {}): readonly MobileBottomNavItem[] {
  return messages ? PRIMARY_ITEMS_WITH_MESSAGES : PRIMARY_ITEMS_WITHOUT_MESSAGES;
}
