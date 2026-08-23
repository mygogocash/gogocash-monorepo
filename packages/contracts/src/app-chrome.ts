/**
 * Per-market customer chrome: which products are on for a country, and how
 * the mobile bar / desktop header / Profile menu show them.
 *
 * Two layers, one country:
 *
 * - Features (`feature.golink`, `feature.quest`) — is the product available.
 * - Placement (`bottom_nav_4`) — which closed destination owns the 4th tab.
 * - Density (`mobile.density`) — country default of 5 tabs or compact 3.
 *
 * Home, Wallet, and Profile never move. Admin cannot invent a href. A 6th
 * tab is not a slot. GoGoPass / GoGoTrack stay env-gated outside this file.
 * Members may override density on their device; the override cannot surface
 * a product the country has turned off.
 *
 * An empty collection is today's Thailand app: GoGoLink live, GoGoQuest on,
 * 4th tab Quest, desktop Quest pill on. VN/PH seed only the 4th tab to
 * Favorites; their Quest feature stays on until an operator turns it off.
 */

import {
  WITHDRAW_MARKETS,
  type WithdrawMarket,
} from "./market-withdraw.ts";

export const APP_CHROME_SLOTS = [
  "bottom_nav_4",
  "feature.golink",
  "feature.quest",
  "mobile.density",
] as const;
export type AppChromeSlot = (typeof APP_CHROME_SLOTS)[number];

export const BOTTOM_NAV_4_DESTINATIONS = [
  "quest",
  "favorites",
  "hidden",
] as const;
export type BottomNav4Destination = (typeof BOTTOM_NAV_4_DESTINATIONS)[number];

export const GOLINK_FEATURE_STATES = [
  "hidden",
  "coming_soon",
  "live",
] as const;
export type GolinkFeatureState = (typeof GOLINK_FEATURE_STATES)[number];

export const QUEST_FEATURE_STATES = ["hidden", "live"] as const;
export type QuestFeatureState = (typeof QUEST_FEATURE_STATES)[number];

/**
 * How many mobile tabs the country default draws.
 *
 * 5 = Home · GoGoLink · Wallet · 4th tab · Profile (GoGoLink / 4th still
 *     honour their own feature / placement cells).
 * 3 = Home · Wallet · Profile. Wallet stays mint-centre.
 */
export const MOBILE_NAV_DENSITIES = [3, 5] as const;
export type MobileNavDensity = (typeof MOBILE_NAV_DENSITIES)[number];

/** Member override. `"country"` follows the admin default. */
export type UserMobileNavDensity = MobileNavDensity | "country";

export const COMPILED_DEFAULT_BOTTOM_NAV_4: BottomNav4Destination = "quest";
export const COMPILED_DEFAULT_GOLINK: GolinkFeatureState = "live";
export const COMPILED_DEFAULT_QUEST: QuestFeatureState = "live";
export const COMPILED_DEFAULT_MOBILE_DENSITY: MobileNavDensity = 5;

export const QUEST_TAB_REQUIRES_QUEST_FEATURE_MESSAGE =
  "Cannot put Quest on the 4th tab while GoGoQuest is off for this country.";

export type AppChromeFeatures = {
  golink: GolinkFeatureState;
  quest: QuestFeatureState;
};

export type ResolvedAppChrome = {
  bottom_nav_4: BottomNav4Destination;
  features: AppChromeFeatures;
  desktop: { quest_pill: boolean };
  /** Follows GoGoQuest feature, not the 4th tab. */
  profile_quest_history: boolean;
  mobile: { density: MobileNavDensity };
};

export const COMPILED_DEFAULT_APP_CHROME: ResolvedAppChrome = {
  bottom_nav_4: COMPILED_DEFAULT_BOTTOM_NAV_4,
  features: {
    golink: COMPILED_DEFAULT_GOLINK,
    quest: COMPILED_DEFAULT_QUEST,
  },
  desktop: { quest_pill: true },
  profile_quest_history: true,
  mobile: { density: COMPILED_DEFAULT_MOBILE_DENSITY },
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
};

export type AppChromeMatrix = Record<WithdrawMarket, ResolvedAppChrome>;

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
  if (slot === "mobile.density") return isMobileNavDensity(destination);
  return false;
}

export function profileQuestHistoryVisible(
  quest: QuestFeatureState,
): boolean {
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

function knownMarket(value: unknown): WithdrawMarket | undefined {
  if (typeof value !== "string") return undefined;
  const code = value.trim().toUpperCase();
  return (WITHDRAW_MARKETS as readonly string[]).includes(code)
    ? (code as WithdrawMarket)
    : undefined;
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

function finishChrome(
  bottom_nav_4: BottomNav4Destination,
  golink: GolinkFeatureState,
  quest: QuestFeatureState,
  density: MobileNavDensity,
): ResolvedAppChrome {
  const tab = violatesQuestTabRequiresQuestFeature(bottom_nav_4, quest)
    ? "hidden"
    : bottom_nav_4;
  return {
    bottom_nav_4: tab,
    features: { golink, quest },
    desktop: { quest_pill: desktopQuestPillVisible(quest) },
    profile_quest_history: profileQuestHistoryVisible(quest),
    mobile: { density },
  };
}

/**
 * Resolve one market's chrome from recorded rows.
 *
 * Unknown market → compiled Thailand default, not another market's overlay.
 * Absent 4th-tab cell → launch seed (VN/PH Favorites) else Quest.
 * Absent feature cells → compiled live/on.
 * Absent density cell → 5 (today's bar).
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

  return finishChrome(bottom_nav_4, golink, quest, density);
}

export function resolveAppChromeMatrix(
  rows: readonly AppChromeRowLike[],
): AppChromeMatrix {
  const matrix = {} as AppChromeMatrix;
  for (const market of WITHDRAW_MARKETS) {
    matrix[market] = resolveAppChrome(rows, market);
  }
  return matrix;
}
