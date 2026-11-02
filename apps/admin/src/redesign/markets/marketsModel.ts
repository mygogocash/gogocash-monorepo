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

export function filterMarketRows(
  rows: readonly MarketRow[],
  search: string,
): MarketRow[] {
  const query = search.trim().toLowerCase();
  if (!query) return [...rows];
  return rows.filter(
    (row) =>
      row.name.toLowerCase().includes(query) ||
      row.code.toLowerCase() === query,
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

/** 1D: what closing new sign-ups does, with the members it reaches. */
export function closeConsequence(name: string, counts: MarketCounts): string {
  const rule = `New sign-ups in ${name} stop right away: new members who pick ${name} are placed in ${HOME_NAME} instead. Members already there keep their accounts.`;
  const missing = countsMissing(counts);
  if (missing || counts.kind !== "ready") return `${rule} ${missing}`;
  const { members, signups_7d } = counts.counts;
  return `${rule} ${plural(members, "member", "members")} can sign in there, and ${COUNT.format(signups_7d)} joined in the last 7 days.`;
}

/** 1E: what pausing withdrawals does, with the requests already waiting. */
export function pauseConsequence(name: string, counts: MarketCounts): string {
  const rule = `Members in ${name} cannot ask for a withdrawal until you resume it.`;
  const missing = countsMissing(counts);
  if (missing || counts.kind !== "ready") return `${rule} ${missing}`;
  const waiting = counts.counts.withdrawals_in_review;
  return `${rule} ${plural(waiting, "withdrawal request", "withdrawal requests")} from ${name} ${waiting === 1 ? "is" : "are"} waiting for review.`;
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
