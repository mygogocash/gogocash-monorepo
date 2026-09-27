import type { HiddenLiveFeatureState } from "@gogocash/contracts";

/**
 * First-launch onboarding: shown once per device, then never again.
 *
 * Seen-ness lives on the DEVICE, not the account — the same call the owner
 * made for the GoGoSpend intro on 2026-08-30 (`spendIntro.ts`). A member who
 * changes phone or clears the app meets the intro a second time; that is the
 * accepted trade for not building an account-level flag, and it is the right
 * default for a surface aimed at people who do not have an account yet.
 *
 * Versioned key: a redesign that should re-introduce itself bumps `.v1`
 * instead of migrating anything.
 */
export const ONBOARDING_SEEN_STORAGE_KEY = "gogocash.onboarding.seen.v1";

/**
 * PostHog UI flag — now a pure KILL SWITCH, not the launch control.
 *
 * Which markets see the intro is a superadmin decision in the admin panel
 * (Markets → App menu → First-launch onboarding), stored as the
 * `feature.onboarding` chrome slot and defaulting to Off. This flag exists on
 * top of it to stop the surface everywhere at once without a deploy or a
 * per-market sweep, and to hold an experiment arm later.
 *
 * Hence the default is "on": a device whose flags have not loaded must not be
 * blocked from an intro its market has switched on. The gate still reads it
 * ONCE, synchronously, when Home mounts (`getUiFlag` in `useOnboardingGate`),
 * so a flag that resolves later never changes the verdict mid-session.
 */
export const ONBOARDING_FLAG_KEY = "onboarding-v1";
export const ONBOARDING_FLAG_VARIANTS = ["off", "on"] as const;
export type OnboardingFlag = (typeof ONBOARDING_FLAG_VARIANTS)[number];
export const ONBOARDING_FLAG_DEFAULT: OnboardingFlag = "on";

/**
 * Every line the onboarding surface can render, so the i18n pin can assert none
 * of them falls back to English for a Thai or Vietnamese member.
 *
 * Re-exported from `onboardingCards` rather than hand-listed: slice 1 kept a
 * literal array beside a two-string placeholder and it would have drifted the
 * moment the cards landed.
 */
export { ONBOARDING_COPY } from "@mobile/onboarding/onboardingCopy";

/** The subset of Storage/AsyncStorage this module needs, sync or async. */
export type OnboardingSeenStore = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
};

let storeOverride: OnboardingSeenStore | null = null;

/**
 * Session latch. `markOnboardingSeen` flips it synchronously, before the store
 * write, so the Home that mounts after the intro reads "seen" even when the
 * device store is unavailable or the write fails. Without it an unwritable
 * store bounces Home → intro → Home forever: Home remounts on
 * `router.replace("/")` and re-reads the store. `pendingReferral.ts` keeps its
 * `pending` value the same way.
 */
let seenThisSession = false;

/**
 * The suite runs on node, where there is no `localStorage` and `Platform.OS`
 * is not "web" — so the store is injectable, the same seam `spendIntro` and
 * `pendingReferral` use for the same reason.
 */
export function setOnboardingSeenStoreForTests(
  store: OnboardingSeenStore | null,
): void {
  storeOverride = store;
  seenThisSession = false;
}

function webStore(): OnboardingSeenStore | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Some embedded webviews throw on property access rather than returning null.
    return null;
  }
}

async function resolveStore(): Promise<OnboardingSeenStore | null> {
  if (storeOverride) return storeOverride;
  const web = webStore();
  if (web) return web;
  try {
    return (await import("@react-native-async-storage/async-storage")).default;
  } catch {
    return null;
  }
}

/** `true` only when this device has already finished or skipped the intro. */
export async function readOnboardingSeen(): Promise<boolean> {
  if (seenThisSession) return true;
  try {
    const store = await resolveStore();
    return (await store?.getItem(ONBOARDING_SEEN_STORAGE_KEY)) === "1";
  } catch {
    /*
     * Private browsing and blocked site data both throw on access. Showing the
     * intro one extra time is a far better failure than a home screen that
     * will not render, so an unreadable store reads as "not seen".
     */
    return false;
  }
}

export async function markOnboardingSeen(): Promise<void> {
  seenThisSession = true;
  try {
    const store = await resolveStore();
    await store?.setItem(ONBOARDING_SEEN_STORAGE_KEY, "1");
  } catch {
    // Non-fatal: the member sees the intro again on the next launch.
  }
}

export type OnboardingDecisionInput = {
  /** `Platform.OS`. Web never onboards — first web visits are SEO and shared links. */
  platform: string;
  /** `null` while the device flag is still being read. */
  seen: boolean | null;
  flag: OnboardingFlag;
  /** Current pathname; only a launch INTO Home is a candidate. */
  pathname: string;
  /**
   * `referral_id` (or the short-link `ref`) from the launch URL — an invite
   * launch bypasses the tour; the friend came for the invite.
   */
  referralId: string | undefined;
  /**
   * Whether a usable session exists; `null` until the session store has been
   * read. The tour is for people who do not have an account yet — a member
   * relaunching after the update that ships it must not meet "Welcome".
   */
  signedIn: boolean | null;
  /**
   * Whether this market's admin toggle is on (`feature.onboarding` = "live");
   * `null` until app-chrome has answered for the market. Together with the
   * `flag` rule above this reproduces `resolveMarketLiveFeature`: the kill
   * switch and the per-market opinion must BOTH allow it.
   */
  marketEnabled: boolean | null;
};

/**
 * Pure so the gate hook has nothing to test but wiring, and so every rule is a
 * one-line table row in `onboarding-seen.test.ts`.
 *
 * Returns `null` while `seen` or `signedIn` is unresolved: the caller must hold
 * (render a neutral loading state) rather than guess either way — guessing
 * "pass" flashes Home under a first-time user, guessing "show" flashes the
 * intro at a returning one. The cheap, synchronous rules come first so nobody
 * waits on a store read the flag has already made irrelevant.
 */
export function shouldShowOnboarding(
  input: OnboardingDecisionInput,
): boolean | null {
  if (input.platform === "web") return false;
  if (input.flag !== "on") return false;
  if (input.referralId) return false;
  if (!isHomePath(input.pathname)) return false;
  if (input.signedIn) return false;
  // A resolved "off" needs no further waiting — most launches land here.
  if (input.marketEnabled === false) return false;
  if (
    input.signedIn === null ||
    input.marketEnabled === null ||
    input.seen === null
  ) {
    return null;
  }
  return input.seen === false;
}

function isHomePath(pathname: string): boolean {
  const trimmed = pathname.trim();
  return trimmed === "" || trimmed === "/" || trimmed === "/index";
}

/**
 * Which intro a shown onboarding is.
 *
 * - `welcome_v2`: Welcome 2.0 (Welcome & Get started brief §4.1), when the
 *   market's `feature.welcome_v2` chrome slot is live.
 * - `story_v2`: today's v2 story intro (Next, Skip), in the v2 shell.
 * - `legacy`: today's original intro.
 *
 * `feature.onboarding` stays the master switch (`shouldShowOnboarding`);
 * this only picks the experience once the intro is showing. The shell is
 * already final here: it is read once per launch before routes paint, from
 * the market's app-chrome `customer.shell` (held briefly on a fresh install,
 * see `resolveShellLaunchHold`). `welcomeV2` must be a real app-chrome answer,
 * not the first-run seed — `useOnboardingExperience` waits for one, capped.
 * Anything but a recorded "live" is today's intro (fail closed, like the
 * slot's compiled default).
 */
export type OnboardingExperience = "welcome_v2" | "story_v2" | "legacy";

export function resolveOnboardingExperience(input: {
  welcomeV2: HiddenLiveFeatureState;
  shell: "legacy" | "v2";
}): OnboardingExperience {
  if (input.welcomeV2 === "live") return "welcome_v2";
  return input.shell === "v2" ? "story_v2" : "legacy";
}
