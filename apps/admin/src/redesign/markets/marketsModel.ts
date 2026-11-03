import {
  COMPILED_COUNTRY_CODES,
  HOME_MARKET,
  type AdminV2MarketItemCounts,
  type AdminV2MarketsSummary,
  type AdminV2SummaryResponse,
  type BottomNav4Destination,
  type CountryRecord,
  type MarketAvailabilityState,
} from "@gogocash/contracts";

import type {
  AppChromeView,
  MarketAvailabilityView,
  MarketReadiness,
} from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isHqCountrySet, type AdminCountrySet } from "@/lib/rbac/geoScope";
import { isSuperadminApiRole } from "@/lib/rbac/roles";

/**
 * Markets (redesign tab 71, #4263): the list's rows and the words the page
 * prints, kept out of the components so each rule has one test.
 */

type MarketFeeRule = MarketReadiness["feeRule"];

export type MarketRow = {
  code: string;
  name: string;
  timezone: string;
  isHome: boolean;
  /**
   * What the gate enforces. null when the server sent no state for this
   * country: the page then shows "Not known" and no switch, never "Closed".
   */
  state: MarketAvailabilityState | null;
  feeRule: MarketFeeRule | null;
  legalVariants: number | null;
  /** "5 tabs · Quest"; null when the app menu has no entry for the country. */
  menu: string | null;
  setAt: string | null;
  setBy: string | null;
  holdReason: string | null;
};

/** Decision 1 (27 Oct): Own rule / Uses the US dollar rule / Uses the global rule. */
const FEE_RULE_WORDS: Record<MarketFeeRule, string> = {
  ready: "Own rule",
  "lane-default": "Uses the US dollar rule",
  "not-required": "Uses the global rule",
  missing: "Missing",
};

export function feeRuleWords(rule: MarketFeeRule): string {
  return FEE_RULE_WORDS[rule];
}

export function legalWords(variants: number): string {
  if (variants <= 0) return "Base documents";
  return variants === 1 ? "1 country version" : `${variants} country versions`;
}

const FOURTH_TAB_WORDS: Record<BottomNav4Destination, string> = {
  quest: "Quest",
  favorites: "Favorites",
  hidden: "No fourth tab",
};

export function appMenuWords(chrome: {
  bottom_nav_4: BottomNav4Destination;
  mobile: { density: number };
}): string {
  return `${chrome.mobile.density} tabs · ${FOURTH_TAB_WORDS[chrome.bottom_nav_4]}`;
}

/** The home country's name for the close sentence ("placed in Thailand instead"). */
const HOME_NAME = "Thailand";

/** Home first, then open countries, then the launch seed, then the rest; by name inside each. */
function rank(row: MarketRow): number {
  if (row.isHome) return 0;
  if (row.state?.launched) return 1;
  if (COMPILED_COUNTRY_CODES.includes(row.code)) return 2;
  return 3;
}

export function buildMarketRows(
  countries: readonly CountryRecord[],
  view: MarketAvailabilityView,
  chrome: AppChromeView,
): MarketRow[] {
  const rows = countries.map((country): MarketRow => {
    const code = country.iso2;
    const record = view.recorded.find((row) => row.market === code);
    const readiness = view.readiness.find((row) => row.market === code);
    const menu = chrome.chrome[code];
    return {
      code,
      name: country.name,
      timezone: country.timezone,
      isHome: code === HOME_MARKET,
      state: view.availability[code] ?? null,
      feeRule: readiness?.feeRule ?? null,
      legalVariants: readiness?.legalVariants ?? null,
      menu: menu ? appMenuWords(menu) : null,
      setAt: record?.updated_at ?? null,
      setBy: record?.updated_by ?? null,
      holdReason: record?.hold_reason?.trim() || null,
    };
  });
  return rows.sort(
    (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "en"),
  );
}

/**
 * The list ranks by state, so a flip would move the row the admin just changed,
 * often onto another page, and its switch would lose focus. While the same
 * countries are in the list, keep the order it opened with; a country added
 * or removed ranks the list afresh.
 */
export function keepRowOrder(
  rows: readonly MarketRow[],
  order: readonly string[],
): MarketRow[] {
  const place = new Map(order.map((code, index) => [code, index]));
  if (
    order.length !== rows.length ||
    rows.some((row) => !place.has(row.code))
  ) {
    return [...rows];
  }
  return [...rows].sort(
    (a, b) => (place.get(a.code) ?? 0) - (place.get(b.code) ?? 0),
  );
}

/**
 * May this admin flip the switches of this country? The server's PATCH is
 * `@Roles('superadmin')` (the mock sign-in reads `super_admin`). It does not
 * check the admin's countries yet (#4922), so the page keeps a Super Admin
 * limited to some countries to those.
 */
export function canSwitchMarket(
  access: { apiRole: unknown; countrySet: AdminCountrySet | undefined },
  code: string,
): boolean {
  if (!isSuperadminApiRole(access.apiRole)) return false;
  const set = access.countrySet;
  return set === undefined || isHqCountrySet(set) || set.includes(code);
}

/** 1A's New sign-ups filter: every country, the open ones, or the closed ones. */
export type SignupsFilter = "all" | "open" | "closed";

export const SIGNUPS_FILTER_OPTIONS: readonly {
  value: SignupsFilter;
  label: string;
}[] = [
  { value: "all", label: "All" },
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
];

/** The select's value; anything else is All. */
export function parseSignupsFilter(value: string): SignupsFilter {
  return (
    SIGNUPS_FILTER_OPTIONS.find((option) => option.value === value)?.value ??
    "all"
  );
}

/**
 * Search by name, or by the exact two-letter code, and the New sign-ups
 * filter. A country with no state is neither open nor closed, so only All
 * shows it.
 */
export function filterMarketRows(
  rows: readonly MarketRow[],
  search: string,
  signups: SignupsFilter = "all",
): MarketRow[] {
  const query = search.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (signups === "all" || row.state?.launched === (signups === "open")) &&
      (!query ||
        row.name.toLowerCase().includes(query) ||
        row.code.toLowerCase() === query),
  );
}

/* ---------- The confirm counts (#4361 summary, merged in #4880) ---------- */

export type MarketCounts =
  | { kind: "loading" }
  /** The summary route answers 404: the API in use does not have it yet. */
  | { kind: "waiting" }
  | { kind: "failed"; reason: string }
  /** The server answered but sent no counts for this country. */
  | { kind: "none" }
  | { kind: "ready"; counts: AdminV2MarketItemCounts };

type SummaryRead =
  | { status: "pending" }
  | { status: "error"; error: unknown }
  | {
      status: "success";
      data: AdminV2SummaryResponse<AdminV2MarketsSummary>;
    };

function routeNotLive(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { status?: unknown }).status === 404
  );
}

export function countsForCountry(
  read: SummaryRead,
  code: string,
): MarketCounts {
  if (read.status === "pending") return { kind: "loading" };
  if (read.status === "error") {
    return routeNotLive(read.error)
      ? { kind: "waiting" }
      : {
          kind: "failed",
          reason: getApiErrorMessage(read.error, "the server did not answer."),
        };
  }
  const item = read.data.summary?.items?.[code];
  return item ? { kind: "ready", counts: item.counts } : { kind: "none" };
}

const COUNT = new Intl.NumberFormat("en-US");

function plural(count: number, one: string, many: string): string {
  return `${COUNT.format(count)} ${count === 1 ? one : many}`;
}

/** 1A: "4 countries · 2 open to new sign-ups". */
export function countLine(total: number, open: number): string {
  return `${plural(total, "country", "countries")} · ${COUNT.format(open)} open to new sign-ups`;
}

/**
 * A closed country pays nothing out, whatever its withdrawals switch reads:
 * the withdraw gate needs launched AND the brake (`isMarketWithdrawalEnabled`).
 * The home country is never closed.
 */
function closedToPayouts(row: MarketRow): boolean {
  return !row.isHome && row.state?.launched === false;
}

function waitingForReview(name: string, waiting: number): string {
  return `${plural(waiting, "withdrawal request", "withdrawal requests")} from ${name} ${waiting === 1 ? "is" : "are"} waiting for review.`;
}

/** The counts' sentence when there are no numbers to print; never a 0. */
function countsMissing(counts: MarketCounts): string | null {
  switch (counts.kind) {
    case "loading":
      return "Counting members…";
    case "waiting":
      return "Counts: Waiting on the server.";
    case "failed":
      return `Counts could not be loaded: ${counts.reason}`;
    case "none":
      return "Counts: not available for this country.";
    case "ready":
      return null;
  }
}

/**
 * 1D: what closing new sign-ups does, with the members it reaches. Closing
 * also stops withdrawal requests from the members already there, because the
 * withdraw gate needs the country open.
 */
export function closeConsequence(name: string, counts: MarketCounts): string {
  const rule = `New sign-ups in ${name} stop right away: new members who pick ${name} are placed in ${HOME_NAME} instead. Members already there keep their accounts, but cannot ask for a withdrawal until ${name} opens again.`;
  const missing = countsMissing(counts);
  if (missing || counts.kind !== "ready") return `${rule} ${missing}`;
  const { members, signups_7d, withdrawals_in_review } = counts.counts;
  return `${rule} ${plural(members, "member", "members")} can sign in there, and ${COUNT.format(signups_7d)} joined in the last 7 days. ${waitingForReview(name, withdrawals_in_review)}`;
}

/** 1E: what pausing withdrawals does, with the requests already waiting. */
export function pauseConsequence(row: MarketRow, counts: MarketCounts): string {
  const name = row.name;
  const rule = closedToPayouts(row)
    ? `Withdrawals in ${name} are already off while it is closed. Paused, they stay off after it opens, until you resume them.`
    : `Members in ${name} cannot ask for a withdrawal until you resume it.`;
  const missing = countsMissing(counts);
  if (missing || counts.kind !== "ready") return `${rule} ${missing}`;
  return `${rule} ${waitingForReview(name, counts.counts.withdrawals_in_review)}`;
}

/** Resuming: withdrawals start now only where the country is open. */
export function resumeConsequence(row: MarketRow): string {
  return closedToPayouts(row)
    ? `Withdrawals stay off until new sign-ups open in ${row.name}: a closed country pays nothing out. From then on, members there can ask for a withdrawal.`
    : `Members in ${row.name} can ask for a withdrawal again from now on.`;
}

/**
 * Opening new sign-ups: a closed country pays nothing out, so opening one
 * whose withdrawals read Running (the default) starts payouts too. The
 * question says so, and warns when the country has no fee rule.
 */
export function openConsequence(row: MarketRow): string {
  const name = row.name;
  const placed = `New members who pick ${name} are placed there from now on.`;
  if (!row.state?.withdrawalsEnabled) {
    return `${placed} Withdrawals there stay paused.`;
  }
  const payouts = `Withdrawals are running there, so members in ${name} can also withdraw from now on.`;
  if (row.feeRule !== "missing") return `${placed} ${payouts}`;
  return `${placed} ${payouts} ${name} has no withdrawal fee rule yet: pause its withdrawals first, or add one in Fee structure.`;
}

/** The tick opening needs when payouts would start with no fee rule. */
export function openCheck(row: MarketRow): string | undefined {
  return row.state?.withdrawalsEnabled && row.feeRule === "missing"
    ? `I checked that members in ${row.name} may withdraw before it has a fee rule.`
    : undefined;
}

/** The server's `@MaxLength(500)` on `holdReason`. */
export const HOLD_REASON_MAX = 500;

/* ---------- 1B, a country opened ---------- */

export const COUNTRY_TABS = [
  { key: "signup", label: "Sign-up and payouts" },
  { key: "app-menu", label: "App menu" },
  { key: "home-layout", label: "Home layout" },
  { key: "sign-in", label: "Sign-in options" },
  { key: "brands", label: "Brands and shops" },
] as const;

export type CountryTab = (typeof COUNTRY_TABS)[number]["key"];

/** `?tab=` on `/markets/<code>`; anything else is the first tab. */
export function parseCountryTab(value: string | null | undefined): CountryTab {
  return COUNTRY_TABS.find((tab) => tab.key === value)?.key ?? "signup";
}

export function countryTabHref(code: string, tab: CountryTab): string {
  return tab === "signup" ? `/markets/${code}` : `/markets/${code}?tab=${tab}`;
}
