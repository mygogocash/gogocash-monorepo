/**
 * Per-market customer chrome: which products are on for a country, and how
 * the mobile bar / desktop header / Profile menu show them.
 *
 * Two layers, one country:
 *
 * - Features (`feature.golink`, `feature.quest`) — is the product available.
 * - Placement (`bottom_nav_4`) — which closed destination owns the 4th tab.
 * - Density (`mobile.density`) — country default of 5 tabs or compact 3.
 * - Shell (`customer.shell`) — which customer app design (legacy or v2) the
 *   market opens on, answered before analytics consent exists.
 *
 * Home, Wallet, and Profile never move. Admin cannot invent a href. A 6th
 * tab is not a slot. GoGoPass / GoGoTrack / referral reward / credit score /
 * missing-order evidence / GoGoSpend are chrome cells whose binary
 * `EXPO_PUBLIC_*` ceiling still wins. Members may override density on their device; the
 * override cannot surface a product the country has turned off.
 *
 * An empty collection is today's Thailand app: GoGoLink live, GoGoQuest on,
 * 4th tab Quest, desktop Quest pill on. VN/PH seed only the 4th tab to
 * Favorites; their Quest feature stays on until an operator turns it off.
 */

import { parseIso2 } from "./country-registry.ts";
import { WITHDRAW_MARKETS, type WithdrawMarket } from "./market-withdraw.ts";

export const APP_CHROME_SLOTS = [
  "bottom_nav_4",
  "feature.golink",
  "feature.quest",
  "feature.gogopass",
  "feature.gototrack",
  "feature.referral",
  "feature.credit_score",
  "feature.missing_order",
  "feature.spend",
  "feature.compare",
  "feature.onboarding",
  "feature.welcome_v2",
  "feature.chat",
  "feature.support_chat",
  "mobile.density",
  "customer.shell",
] as const;
export type AppChromeSlot = (typeof APP_CHROME_SLOTS)[number];

export const BOTTOM_NAV_4_DESTINATIONS = [
  "quest",
  "favorites",
  "hidden",
] as const;
export type BottomNav4Destination = (typeof BOTTOM_NAV_4_DESTINATIONS)[number];

export const GOLINK_FEATURE_STATES = ["hidden", "coming_soon", "live"] as const;
export type GolinkFeatureState = (typeof GOLINK_FEATURE_STATES)[number];

export const QUEST_FEATURE_STATES = ["hidden", "live"] as const;
export type QuestFeatureState = (typeof QUEST_FEATURE_STATES)[number];

/** Closed On/Off overlay used by every feature except GoGoLink. */
export const HIDDEN_LIVE_FEATURE_STATES = ["hidden", "live"] as const;
export type HiddenLiveFeatureState =
  (typeof HIDDEN_LIVE_FEATURE_STATES)[number];

/**
 * Optional chrome label on a live feature. Distinct from GoLink
 * `coming_soon` — the product stays usable; only the Profile row shows
 * a Beta pill. Absent / unknown → none.
 */
export const APP_CHROME_FEATURE_BADGES = ["none", "beta"] as const;
export type AppChromeFeatureBadge = (typeof APP_CHROME_FEATURE_BADGES)[number];

export const COMPILED_DEFAULT_FEATURE_BADGE: AppChromeFeatureBadge = "none";

/**
 * How many mobile tabs the country default draws.
 *
 * 5 = Home · GoGoLink · Wallet · 4th tab · Profile (GoGoLink / 4th still
 *     honour their own feature / placement cells).
 * 3 = Home · Wallet · Profile. Wallet stays mint-centre.
 */
export const MOBILE_NAV_DENSITIES = [3, 5] as const;
export type MobileNavDensity = (typeof MOBILE_NAV_DENSITIES)[number];

/**
 * Which customer app design a market opens on.
 *
 * legacy = today's shell. v2 = the GoGoCash 2.0 shell.
 *
 * A chrome cell rather than only the PostHog `customer-shell-v2` flag because
 * PostHog cannot answer before the member answers the consent prompt, and
 * that is the whole first launch. The flag stays for consented experiments.
 */
export const CUSTOMER_SHELLS = ["legacy", "v2"] as const;
export type CustomerShell = (typeof CUSTOMER_SHELLS)[number];

/** Member override. `"country"` follows the admin default. */
export type UserMobileNavDensity = MobileNavDensity | "country";

export const COMPILED_DEFAULT_BOTTOM_NAV_4: BottomNav4Destination = "quest";
export const COMPILED_DEFAULT_GOLINK: GolinkFeatureState = "live";
export const COMPILED_DEFAULT_QUEST: QuestFeatureState = "live";
export const COMPILED_DEFAULT_HIDDEN_LIVE: HiddenLiveFeatureState = "live";
/** GoGoSpend/GoGoCompare: absent rows mean Off, not live. */
export const COMPILED_DEFAULT_SPEND: HiddenLiveFeatureState = "hidden";
export const COMPILED_DEFAULT_COMPARE: HiddenLiveFeatureState = "hidden";
/**
 * First-launch onboarding: absent rows mean Off.
 *
 * Deliberately the opposite of this module's usual "no opinion" doctrine. The
 * rest of chrome defaults live because a missing answer must never make the
 * bottom bar worse than a build with no network. An intro screen inverts that:
 * a device that cannot reach the API has nothing to introduce, and showing the
 * tour anyway would greet a member on a plane with a one-shot screen that then
 * marks itself seen. Off until a superadmin turns it on for the market.
 */
export const COMPILED_DEFAULT_ONBOARDING: HiddenLiveFeatureState = "hidden";
/**
 * Welcome & Get started v2 (new Welcome slides, merged sign-in copy, the
 * "You're in" screen, guest Home cards and the push pre-prompt): absent rows
 * mean Off, for the same reason as onboarding. Nothing in it may appear
 * until a superadmin turns the market on.
 */
export const COMPILED_DEFAULT_WELCOME_V2: HiddenLiveFeatureState = "hidden";
/**
 * Absent, unknown or unreachable → legacy. A missing answer must never move a
 * member onto a shell nobody chose for their market.
 */
export const COMPILED_DEFAULT_CUSTOMER_SHELL: CustomerShell = "legacy";
/**
 * In-app chat surfaces (in-app support chat plan, D-16): absent rows mean Off.
 *
 * `feature.chat` shows the Messages segment of the Activity tab (the
 * "GoGoCash updates" feed) and its unread badge; `feature.support_chat` shows
 * the support thread row and its entries. Both sit under a fail-closed app
 * flag (`EXPO_PUBLIC_ENABLE_CHAT_HUB` / `EXPO_PUBLIC_ENABLE_SUPPORT_CHAT`) and
 * the API flags, so a market turns them on only after the build and the
 * server are ready. Off is today's app.
 */
const COMPILED_DEFAULT_CHAT: HiddenLiveFeatureState = "hidden";
export const COMPILED_DEFAULT_MOBILE_DENSITY: MobileNavDensity = 5;

export const QUEST_TAB_REQUIRES_QUEST_FEATURE_MESSAGE =
  "Cannot put Quest on the 4th tab while GoGoQuest is off for this country.";

export type AppChromeFeatures = {
  golink: GolinkFeatureState;
  quest: QuestFeatureState;
  gogopass: HiddenLiveFeatureState;
  gototrack: HiddenLiveFeatureState;
  referral: HiddenLiveFeatureState;
  credit_score: HiddenLiveFeatureState;
  missing_order: HiddenLiveFeatureState;
  spend: HiddenLiveFeatureState;
  compare: HiddenLiveFeatureState;
  onboarding: HiddenLiveFeatureState;
  welcome_v2: HiddenLiveFeatureState;
  chat: HiddenLiveFeatureState;
  support_chat: HiddenLiveFeatureState;
};

export type AppChromeFeatureKey = keyof AppChromeFeatures;

export type AppChromeFeatureBadges = Record<
  AppChromeFeatureKey,
  AppChromeFeatureBadge
>;

export type ResolvedAppChrome = {
  bottom_nav_4: BottomNav4Destination;
  features: AppChromeFeatures;
  /** Profile-row Beta pills. Forced to none when the feature is not live. */
  feature_badges: AppChromeFeatureBadges;
  desktop: { quest_pill: boolean };
  /** Follows GoGoQuest feature, not the 4th tab. */
  profile_quest_history: boolean;
  mobile: { density: MobileNavDensity };
  customer: { shell: CustomerShell };
};

export const COMPILED_DEFAULT_FEATURE_BADGES: AppChromeFeatureBadges = {
  golink: COMPILED_DEFAULT_FEATURE_BADGE,
  quest: COMPILED_DEFAULT_FEATURE_BADGE,
  gogopass: COMPILED_DEFAULT_FEATURE_BADGE,
  gototrack: COMPILED_DEFAULT_FEATURE_BADGE,
  referral: COMPILED_DEFAULT_FEATURE_BADGE,
  credit_score: COMPILED_DEFAULT_FEATURE_BADGE,
  missing_order: COMPILED_DEFAULT_FEATURE_BADGE,
  spend: COMPILED_DEFAULT_FEATURE_BADGE,
  compare: COMPILED_DEFAULT_FEATURE_BADGE,
  onboarding: COMPILED_DEFAULT_FEATURE_BADGE,
  welcome_v2: COMPILED_DEFAULT_FEATURE_BADGE,
  chat: COMPILED_DEFAULT_FEATURE_BADGE,
  support_chat: COMPILED_DEFAULT_FEATURE_BADGE,
};

export const COMPILED_DEFAULT_APP_CHROME: ResolvedAppChrome = {
  bottom_nav_4: COMPILED_DEFAULT_BOTTOM_NAV_4,
  features: {
    golink: COMPILED_DEFAULT_GOLINK,
    quest: COMPILED_DEFAULT_QUEST,
    gogopass: COMPILED_DEFAULT_HIDDEN_LIVE,
    gototrack: COMPILED_DEFAULT_HIDDEN_LIVE,
    referral: COMPILED_DEFAULT_HIDDEN_LIVE,
    credit_score: COMPILED_DEFAULT_HIDDEN_LIVE,
    missing_order: COMPILED_DEFAULT_HIDDEN_LIVE,
    spend: COMPILED_DEFAULT_SPEND,
    compare: COMPILED_DEFAULT_COMPARE,
    onboarding: COMPILED_DEFAULT_ONBOARDING,
    welcome_v2: COMPILED_DEFAULT_WELCOME_V2,
    chat: COMPILED_DEFAULT_CHAT,
    support_chat: COMPILED_DEFAULT_CHAT,
  },
  feature_badges: COMPILED_DEFAULT_FEATURE_BADGES,
  desktop: { quest_pill: true },
  profile_quest_history: true,
  mobile: { density: COMPILED_DEFAULT_MOBILE_DENSITY },
  customer: { shell: COMPILED_DEFAULT_CUSTOMER_SHELL },
};

/**
 * First-deploy seed: SEA markets that must not lead with the Quest TAB.
 * Quest as a feature stays on (compiled default) until an operator turns it
 * off — Profile history and the desktop pill follow the feature.
 */
export const APP_CHROME_LAUNCH_SEED: Readonly<
  Partial<Record<WithdrawMarket, BottomNav4Destination>>
> = {
  VN: "favorites",
  PH: "favorites",
};

export type AppChromeRowLike = {
  market?: unknown;
  slot?: unknown;
  destination?: unknown;
  /** Optional Beta label; only honoured when destination is live. */
  badge?: unknown;
};

export type AppChromeMatrix = Record<string, ResolvedAppChrome>;

export function isAppChromeSlot(value: unknown): value is AppChromeSlot {
  return (
    typeof value === "string" &&
    (APP_CHROME_SLOTS as readonly string[]).includes(value)
  );
}

export function isBottomNav4Destination(
  value: unknown,
): value is BottomNav4Destination {
  return (
    typeof value === "string" &&
    (BOTTOM_NAV_4_DESTINATIONS as readonly string[]).includes(value)
  );
}

export function isGolinkFeatureState(
  value: unknown,
): value is GolinkFeatureState {
  return (
    typeof value === "string" &&
    (GOLINK_FEATURE_STATES as readonly string[]).includes(value)
  );
}

export function isQuestFeatureState(
  value: unknown,
): value is QuestFeatureState {
  return (
    typeof value === "string" &&
    (QUEST_FEATURE_STATES as readonly string[]).includes(value)
  );
}

export function isHiddenLiveFeatureState(
  value: unknown,
): value is HiddenLiveFeatureState {
  return (
    typeof value === "string" &&
    (HIDDEN_LIVE_FEATURE_STATES as readonly string[]).includes(value)
  );
}

export function isCustomerShell(value: unknown): value is CustomerShell {
  return (
    typeof value === "string" &&
    (CUSTOMER_SHELLS as readonly string[]).includes(value)
  );
}

/** Anything but an exact `legacy` / `v2` → legacy. */
export function resolveCustomerShell(value: unknown): CustomerShell {
  return isCustomerShell(value) ? value : COMPILED_DEFAULT_CUSTOMER_SHELL;
}

export function isAppChromeFeatureBadge(
  value: unknown,
): value is AppChromeFeatureBadge {
  return (
    typeof value === "string" &&
    (APP_CHROME_FEATURE_BADGES as readonly string[]).includes(value)
  );
}

/**
 * Beta only sticks when the feature is live. Coming soon / hidden / garbage
 * always resolve to none so a stale badge cannot outlive an Off toggle.
 */
export function resolveFeatureBadge(
  featureState: string,
  badge: unknown,
): AppChromeFeatureBadge {
  if (featureState !== "live") return COMPILED_DEFAULT_FEATURE_BADGE;
  return isAppChromeFeatureBadge(badge) && badge === "beta"
    ? "beta"
    : COMPILED_DEFAULT_FEATURE_BADGE;
}

export function parseMobileNavDensity(
  value: unknown,
): MobileNavDensity | undefined {
  if (value === 3 || value === "3") return 3;
  if (value === 5 || value === "5") return 5;
  return undefined;
}

export function isMobileNavDensity(value: unknown): value is MobileNavDensity {
  return parseMobileNavDensity(value) !== undefined;
}

export function resolveMobileNavDensity(value: unknown): MobileNavDensity {
  return parseMobileNavDensity(value) ?? COMPILED_DEFAULT_MOBILE_DENSITY;
}

export function parseUserMobileNavDensity(
  value: unknown,
): UserMobileNavDensity | undefined {
  if (value === "country") return "country";
  return parseMobileNavDensity(value);
}

/**
 * Member override wins when it is 3 or 5. Anything else (absent, `"country"`,
 * garbage) follows the country default. Features still clamp the extra tabs.
 */
export function resolveEffectiveMobileNavDensity(
  country: MobileNavDensity,
  user: unknown,
): MobileNavDensity {
  const parsed = parseUserMobileNavDensity(user);
  if (parsed === 3 || parsed === 5) return parsed;
  return country;
}

export function isKnownChromeDestination(
  slot: unknown,
  destination: unknown,
): boolean {
  if (slot === "bottom_nav_4") return isBottomNav4Destination(destination);
  if (slot === "feature.golink") return isGolinkFeatureState(destination);
  if (slot === "feature.quest") return isQuestFeatureState(destination);
  if (
    slot === "feature.gogopass" ||
    slot === "feature.gototrack" ||
    slot === "feature.referral" ||
    slot === "feature.credit_score" ||
    slot === "feature.missing_order" ||
    slot === "feature.spend" ||
    slot === "feature.compare" ||
    slot === "feature.onboarding" ||
    slot === "feature.welcome_v2" ||
    slot === "feature.chat" ||
    slot === "feature.support_chat"
  ) {
    return isHiddenLiveFeatureState(destination);
  }
  if (slot === "mobile.density") return isMobileNavDensity(destination);
  if (slot === "customer.shell") return isCustomerShell(destination);
  return false;
}

export function profileQuestHistoryVisible(quest: QuestFeatureState): boolean {
  return quest === "live";
}

export function desktopQuestPillVisible(quest: QuestFeatureState): boolean {
  return quest === "live";
}

export function resolveBottomNav4(destination: unknown): BottomNav4Destination {
  return isBottomNav4Destination(destination)
    ? destination
    : COMPILED_DEFAULT_BOTTOM_NAV_4;
}

export function violatesQuestTabRequiresQuestFeature(
  bottomNav4: BottomNav4Destination,
  quest: QuestFeatureState,
): boolean {
  return bottomNav4 === "quest" && quest === "hidden";
}

function knownMarket(value: unknown): string | undefined {
  return parseIso2(value);
}

function rowMarket(row: AppChromeRowLike): WithdrawMarket | undefined {
  return knownMarket(row.market);
}

function lastDestination(
  rows: readonly AppChromeRowLike[],
  market: WithdrawMarket,
  slot: AppChromeSlot,
): unknown {
  let recorded: unknown;
  let found = false;
  for (const row of rows) {
    if (rowMarket(row) !== market) continue;
    if (row.slot !== slot) continue;
    recorded = row.destination;
    found = true;
  }
  return found ? recorded : undefined;
}

function lastBadge(
  rows: readonly AppChromeRowLike[],
  market: WithdrawMarket,
  slot: AppChromeSlot,
): unknown {
  let recorded: unknown;
  let found = false;
  for (const row of rows) {
    if (rowMarket(row) !== market) continue;
    if (row.slot !== slot) continue;
    recorded = row.badge;
    found = true;
  }
  return found ? recorded : undefined;
}

function recordedHiddenLive(
  rows: readonly AppChromeRowLike[],
  market: WithdrawMarket,
  slot: AppChromeSlot,
  fallback: HiddenLiveFeatureState = COMPILED_DEFAULT_HIDDEN_LIVE,
): HiddenLiveFeatureState {
  const recorded = lastDestination(rows, market, slot);
  return isHiddenLiveFeatureState(recorded) ? recorded : fallback;
}

function recordedFeatureBadge(
  rows: readonly AppChromeRowLike[],
  market: WithdrawMarket,
  slot: AppChromeSlot,
  featureState: string,
): AppChromeFeatureBadge {
  return resolveFeatureBadge(featureState, lastBadge(rows, market, slot));
}

function finishChrome(
  bottom_nav_4: BottomNav4Destination,
  features: AppChromeFeatures,
  feature_badges: AppChromeFeatureBadges,
  density: MobileNavDensity,
  shell: CustomerShell,
): ResolvedAppChrome {
  const tab = violatesQuestTabRequiresQuestFeature(bottom_nav_4, features.quest)
    ? "hidden"
    : bottom_nav_4;
  return {
    bottom_nav_4: tab,
    features,
    feature_badges,
    desktop: { quest_pill: desktopQuestPillVisible(features.quest) },
    profile_quest_history: profileQuestHistoryVisible(features.quest),
    mobile: { density },
    customer: { shell },
  };
}

/**
 * Resolve one market's chrome from recorded rows.
 *
 * Unknown market → compiled Thailand default, not another market's overlay.
 * Absent 4th-tab cell → launch seed (VN/PH Favorites) else Quest.
 * Absent feature cells → compiled live/on.
 * Absent density cell → 5 (today's bar).
 * Absent onboarding / Welcome 2.0 cells → Off. Absent shell cell → legacy.
 * A Quest tab with Quest off is coerced to hidden on read (writes 409).
 */
export function resolveAppChrome(
  rows: readonly AppChromeRowLike[],
  market: string | null | undefined,
): ResolvedAppChrome {
  const code = knownMarket(market);
  if (!code) {
    return COMPILED_DEFAULT_APP_CHROME;
  }

  const recordedTab = lastDestination(rows, code, "bottom_nav_4");
  const bottom_nav_4 =
    recordedTab === undefined
      ? (APP_CHROME_LAUNCH_SEED[code] ?? COMPILED_DEFAULT_BOTTOM_NAV_4)
      : resolveBottomNav4(recordedTab);

  const recordedGolink = lastDestination(rows, code, "feature.golink");
  const golink = isGolinkFeatureState(recordedGolink)
    ? recordedGolink
    : COMPILED_DEFAULT_GOLINK;

  const recordedQuest = lastDestination(rows, code, "feature.quest");
  const quest = isQuestFeatureState(recordedQuest)
    ? recordedQuest
    : COMPILED_DEFAULT_QUEST;

  const recordedDensity = lastDestination(rows, code, "mobile.density");
  const density = resolveMobileNavDensity(recordedDensity);

  const shell = resolveCustomerShell(
    lastDestination(rows, code, "customer.shell"),
  );

  const features: AppChromeFeatures = {
    golink,
    quest,
    gogopass: recordedHiddenLive(rows, code, "feature.gogopass"),
    gototrack: recordedHiddenLive(rows, code, "feature.gototrack"),
    referral: recordedHiddenLive(rows, code, "feature.referral"),
    credit_score: recordedHiddenLive(rows, code, "feature.credit_score"),
    missing_order: recordedHiddenLive(rows, code, "feature.missing_order"),
    spend: recordedHiddenLive(
      rows,
      code,
      "feature.spend",
      COMPILED_DEFAULT_SPEND,
    ),
    compare: recordedHiddenLive(
      rows,
      code,
      "feature.compare",
      COMPILED_DEFAULT_COMPARE,
    ),
    // The 4th argument is load-bearing: without it this silently inherits
    // COMPILED_DEFAULT_HIDDEN_LIVE ("live") and every market ships the tour on.
    onboarding: recordedHiddenLive(
      rows,
      code,
      "feature.onboarding",
      COMPILED_DEFAULT_ONBOARDING,
    ),
    // Same load-bearing 4th argument: Welcome 2.0 fails closed, not live.
    welcome_v2: recordedHiddenLive(
      rows,
      code,
      "feature.welcome_v2",
      COMPILED_DEFAULT_WELCOME_V2,
    ),
    // Same load-bearing 4th argument: absent means Off for chat.
    chat: recordedHiddenLive(rows, code, "feature.chat", COMPILED_DEFAULT_CHAT),
    support_chat: recordedHiddenLive(
      rows,
      code,
      "feature.support_chat",
      COMPILED_DEFAULT_CHAT,
    ),
  };

  const feature_badges: AppChromeFeatureBadges = {
    golink: recordedFeatureBadge(rows, code, "feature.golink", features.golink),
    quest: recordedFeatureBadge(rows, code, "feature.quest", features.quest),
    gogopass: recordedFeatureBadge(
      rows,
      code,
      "feature.gogopass",
      features.gogopass,
    ),
    gototrack: recordedFeatureBadge(
      rows,
      code,
      "feature.gototrack",
      features.gototrack,
    ),
    referral: recordedFeatureBadge(
      rows,
      code,
      "feature.referral",
      features.referral,
    ),
    credit_score: recordedFeatureBadge(
      rows,
      code,
      "feature.credit_score",
      features.credit_score,
    ),
    missing_order: recordedFeatureBadge(
      rows,
      code,
      "feature.missing_order",
      features.missing_order,
    ),
    spend: recordedFeatureBadge(rows, code, "feature.spend", features.spend),
    compare: recordedFeatureBadge(
      rows,
      code,
      "feature.compare",
      features.compare,
    ),
    onboarding: recordedFeatureBadge(
      rows,
      code,
      "feature.onboarding",
      features.onboarding,
    ),
    welcome_v2: recordedFeatureBadge(
      rows,
      code,
      "feature.welcome_v2",
      features.welcome_v2,
    ),
    chat: recordedFeatureBadge(rows, code, "feature.chat", features.chat),
    support_chat: recordedFeatureBadge(
      rows,
      code,
      "feature.support_chat",
      features.support_chat,
    ),
  };

  return finishChrome(bottom_nav_4, features, feature_badges, density, shell);
}

export function resolveAppChromeMatrix(
  rows: readonly AppChromeRowLike[],
  markets: readonly string[] = WITHDRAW_MARKETS,
): AppChromeMatrix {
  const matrix = {} as AppChromeMatrix;
  const codes = new Set<string>(markets);
  for (const row of rows) {
    const market = knownMarket(row.market);
    if (market) codes.add(market);
  }
  for (const market of codes) {
    matrix[market] = resolveAppChrome(rows, market);
  }
  return matrix;
}
