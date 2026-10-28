/**
 * Fee structure (redesign tab 8): the page's pure parts. Loading the fee
 * record into a view, the two section drafts and their rules, the PATCH
 * bodies, and the words for the change history.
 *
 * Money never goes through float arithmetic here. Typed amounts are parsed
 * as text into whole cents (`toCents`) and percents into hundredths, compared
 * and subtracted as integers, and divided by 100 only to build the request
 * body, which the server validates again.
 */
import { hasProcessingDays } from "@/components/fee/withdrawProcessingDays";
import { getFeeCountrySelectOptions } from "@/data/feeCountrySelectOptions";
import {
  deriveLegacyWithdrawFields,
  ensureRegionIds,
  legacyRegionsFromResponse,
  normalizeRegionsForSave,
  resolveGlobalWithdrawalDefaults,
} from "@/lib/feeWithdrawRegions";
import type {
  FeeRateChange,
  FeeRatePatch,
  FeeRegionSnapshot,
  FeeWithdrawRegion,
  ResponseFee,
} from "@/types/api";

import { EMPTY_VALUE, formatMoney } from "../format";
import type { ChartColor, SummaryTotal } from "../ui/SummaryFrames";

// ---------- Numbers ----------

const AMOUNT_TEXT = /^\d{1,9}(?:\.\d{1,2})?$/;
const PERCENT_TEXT = /^\d{1,3}(?:\.\d{1,2})?$/;

function toHundredths(text: string, pattern: RegExp): number | null {
  const trimmed = text.trim();
  if (!pattern.test(trimmed)) return null;
  const [whole, fraction = ""] = trimmed.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

/** "20.5" → 2050. Null unless 0 or more, up to 2 decimals, no commas. */
export function toCents(text: string): number | null {
  return toHundredths(text, AMOUNT_TEXT);
}

/** "28.5" → 2850. Null unless 0 to 100 with up to 2 decimals. */
export function toPercentHundredths(text: string): number | null {
  const value = toHundredths(text, PERCENT_TEXT);
  return value !== null && value <= 10_000 ? value : null;
}

/** A stored number as its two-decimal text, or null when it has more. */
function storedHundredths(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return toHundredths(String(value), AMOUNT_TEXT);
}

/** 2050 → "20.50". */
function centsText(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** 2850 → "28.5", 3000 → "30", 715 → "7.15". */
function percentText(hundredths: number): string {
  const whole = Math.floor(hundredths / 100);
  const fraction = String(hundredths % 100).padStart(2, "0");
  if (fraction === "00") return String(whole);
  return `${whole}.${fraction.replace(/0$/, "")}`;
}

/** A stored amount as the text an input starts with: 20 → "20.00". */
function amountInputText(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  const cents = storedHundredths(value);
  // More than two decimals stays as stored, so the field flags it instead of
  // silently rounding a number nobody typed.
  return cents === null ? String(value) : centsText(cents);
}

/** A stored percent as the text an input starts with: 30 → "30". */
export function percentInputText(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  const hundredths = storedHundredths(value);
  return hundredths === null ? String(value) : percentText(hundredths);
}

/** `1,290.00 THB` without the currency, for a frame's number. */
function amountOnly(cents: number | null, currency: string): string {
  if (cents === null) return EMPTY_VALUE;
  const money = formatMoney(centsText(cents), currency);
  return money.endsWith(` ${currency}`)
    ? money.slice(0, -currency.length - 1)
    : money;
}

function moneyOf(cents: number | null, currency: string): string {
  return cents === null ? EMPTY_VALUE : formatMoney(centsText(cents), currency);
}

// ---------- Countries ----------

let countryNames: Map<string, string> | null = null;

/** "TH" → "Thailand"; an unknown code stays as it is. */
export function countryName(code: string | undefined): string {
  const upper = (code ?? "").trim().toUpperCase();
  if (!upper) return "New country";
  if (!countryNames) {
    countryNames = new Map(
      getFeeCountrySelectOptions().map((option) => [option.code, option.name]),
    );
  }
  return countryNames.get(upper) ?? upper;
}

/** Every ISO country, by name, without flags (the guide has no emoji). */
export function countryOptions(): { value: string; label: string }[] {
  return getFeeCountrySelectOptions().map((option) => ({
    value: option.code,
    label: `${option.name} (${option.code})`,
  }));
}

function andList(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

// ---------- The loaded record ----------

export type FeeStructure = {
  /** The singleton's id: every save PATCHes it. */
  id: string;
  /** `system`: GoGoCash's share of every partner payout, in percent. */
  cashbackFee: number | null;
  withdrawal: { fee: number; minimum: number; currency: string };
  /** One row per country, ids and stored max caps kept for the save. */
  countries: FeeWithdrawRegion[];
  /** Withdrawal processing time in business days; null when the API does not carry it. */
  processingDays: { from: number; to: number } | null;
};

/**
 * The fee record as the page reads it, through the same helpers as the old
 * Fee Structure form: legacy THB/USD columns become rows when no country rows
 * are stored, and the default falls back to the THB columns.
 */
export function toFeeStructure(response: ResponseFee): FeeStructure {
  const countries = response.withdraw_regions?.length
    ? ensureRegionIds(
        response.withdraw_regions,
        legacyRegionsFromResponse(response),
      )
    : legacyRegionsFromResponse(response);
  const system = response.system;
  return {
    id: response._id,
    cashbackFee:
      typeof system === "number" && Number.isFinite(system) ? system : null,
    withdrawal: resolveGlobalWithdrawalDefaults(response),
    countries,
    processingDays: processingDaysOf(response),
  };
}

/**
 * The processing time the fee carries. An API that predates the two keys
 * leaves both out, and then the page has no such section to show.
 */
function processingDaysOf(
  response: ResponseFee,
): FeeStructure["processingDays"] {
  const from = response.withdraw_processing_days_min;
  const to = response.withdraw_processing_days_max;
  if (!hasProcessingDays(response) || from === undefined || to === undefined) {
    return null;
  }
  return { from, to };
}

// ---------- Summary frames ----------

const CURRENCY_COLORS: readonly ChartColor[] = [
  "green",
  "blue",
  "grey",
  "mint",
  "gold",
  "violet",
];

function cashbackTotal(fee: FeeStructure): SummaryTotal {
  const kept = storedHundredths(fee.cashbackFee);
  if (kept === null || kept > 10_000) {
    return {
      label: "Cashback fee",
      value: EMPTY_VALUE,
      unit: "%",
      sub: "Not set",
      barLabel: "Cashback fee not set",
      segments: [],
    };
  }
  const members = 10_000 - kept;
  return {
    label: "Cashback fee",
    value: percentText(kept),
    unit: "%",
    sub: `Members get ${percentText(members)}% of every partner payout. GoGoCash keeps ${percentText(kept)}%.`,
    barLabel: `Members ${percentText(members)}%, GoGoCash ${percentText(kept)}%`,
    segments: [
      { value: members, color: "green" },
      { value: kept, color: "grey" },
    ],
  };
}

function withdrawalFeeTotal(fee: FeeStructure): SummaryTotal {
  const { currency } = fee.withdrawal;
  const feeCents = storedHundredths(fee.withdrawal.fee);
  const minCents = storedHundredths(fee.withdrawal.minimum);
  const net =
    feeCents !== null && minCents !== null ? minCents - feeCents : null;
  return {
    label: "Withdrawal fee",
    value: amountOnly(feeCents, currency),
    unit: currency,
    sub:
      net !== null && net > 0
        ? `Out of each withdrawal. On a ${moneyOf(minCents, currency)} withdrawal, the member gets ${moneyOf(net, currency)}.`
        : "Out of each withdrawal.",
    barLabel:
      net !== null && net > 0
        ? `Member ${amountOnly(net, currency)}, fee ${amountOnly(feeCents, currency)}`
        : `Fee ${amountOnly(feeCents, currency)}`,
    segments:
      net !== null && net > 0 && feeCents !== null
        ? [
            { value: net, color: "green" },
            { value: feeCents, color: "grey" },
          ]
        : [],
  };
}

function minimumTotal(fee: FeeStructure): SummaryTotal {
  const { currency } = fee.withdrawal;
  const minCents = storedHundredths(fee.withdrawal.minimum);
  const rowMin = (row: FeeWithdrawRegion) =>
    storedHundredths(row.minimumWithdraw);
  const likeDefault = fee.countries.filter(
    (row) =>
      row.currency.toUpperCase() === currency && rowMin(row) === minCents,
  );
  const others = fee.countries.filter((row) => !likeDefault.includes(row));
  const first = likeDefault.length
    ? `The default and ${andList(likeDefault.map((row) => countryName(row.countryCode)))}.`
    : "The default.";
  let rest = "";
  if (others.length > 0) {
    const shared = others.every(
      (row) =>
        row.currency.toUpperCase() === others[0].currency.toUpperCase() &&
        rowMin(row) === rowMin(others[0]),
    );
    const money = moneyOf(rowMin(others[0]), others[0].currency.toUpperCase());
    if (others.length === 1) {
      rest = ` ${countryName(others[0].countryCode)}: ${money}.`;
    } else {
      rest = shared
        ? ` The other ${others.length} countries: ${money}.`
        : ` ${others.length} other countries have their own minimum.`;
    }
  }

  const byCurrency = new Map<string, number>();
  for (const row of fee.countries) {
    const code = row.currency.toUpperCase();
    byCurrency.set(code, (byCurrency.get(code) ?? 0) + 1);
  }
  const groups = [...byCurrency.entries()];
  const barLabel = groups.length
    ? groups
        .map(
          ([code, count], index) =>
            `${count}${index === 0 ? (count === 1 ? " country" : " countries") : ""} in ${code}`,
        )
        .join(", ")
    : "No country has its own minimum";
  return {
    label: "Withdrawal minimum amount",
    value: amountOnly(minCents, currency),
    unit: currency,
    sub: `${first}${rest}`,
    barLabel,
    segments: groups.map(([, count], index) => ({
      value: count,
      color: CURRENCY_COLORS[index % CURRENCY_COLORS.length],
    })),
  };
}

/** The three frames: Cashback fee, Withdrawal fee, Withdrawal minimum amount. */
export function summaryTotals(fee: FeeStructure): SummaryTotal[] {
  return [cashbackTotal(fee), withdrawalFeeTotal(fee), minimumTotal(fee)];
}

// ---------- Display ----------

export function percentLabel(value: number | null | undefined): string {
  const hundredths = storedHundredths(value ?? null);
  return hundredths === null || hundredths > 10_000
    ? EMPTY_VALUE
    : `${percentText(hundredths)}%`;
}

export function moneyLabel(value: number | null | undefined, currency: string) {
  return moneyOf(storedHundredths(value ?? null), currency.toUpperCase());
}

// ---------- Cashback fee section (8B) ----------

export const PERCENT_RULE = "From 0 to 100, up to 2 decimals";

/** What members get when the partner pays 10.00%, cut to 2 decimals (never rounded). */
export function membersExample(feeHundredths: number): string {
  const members = Math.floor((1000 * (10_000 - feeHundredths)) / 10_000);
  return `Partner pays 10.00% → members get ${centsText(members)}%`;
}

export function membersGet(feeHundredths: number): string {
  return `${percentText(10_000 - feeHundredths)}%`;
}

export function cashbackPayload(feeHundredths: number): FeeRatePatch {
  return { system: feeHundredths / 100 };
}

// ---------- Withdrawal fee section (8C) ----------

export const AMOUNT_RULE = "A number, 0 or more, up to 2 decimals, no commas";
export const MINIMUM_RULE = "More than the fee";
const CURRENCY_TEXT = /^[A-Z]{3,8}$/;

export type CountryDraft = {
  /** Stable React key; a new row's id when it is saved. */
  key: string;
  /** The stored row, or null for a row added in this edit. */
  source: FeeWithdrawRegion | null;
  countryCode: string;
  currency: string;
  fee: string;
  minimum: string;
};

export type WithdrawalDraft = {
  fee: string;
  minimum: string;
  currency: string;
  countries: CountryDraft[];
};

export function toWithdrawalDraft(fee: FeeStructure): WithdrawalDraft {
  return {
    fee: amountInputText(fee.withdrawal.fee),
    minimum: amountInputText(fee.withdrawal.minimum),
    currency: fee.withdrawal.currency,
    countries: fee.countries.map((row) => ({
      key: row.id,
      source: row,
      countryCode: row.countryCode.toUpperCase(),
      currency: row.currency.toUpperCase(),
      fee: amountInputText(row.feeWithdraw),
      minimum: amountInputText(row.minimumWithdraw),
    })),
  };
}

export function newCountryDraft(key: string): CountryDraft {
  return {
    key,
    source: null,
    countryCode: "",
    currency: "USD",
    fee: "",
    minimum: "",
  };
}

type PairErrors = { fee?: string; minimum?: string };

function pairErrors(fee: string, minimum: string): PairErrors {
  const feeCents = toCents(fee);
  const minCents = toCents(minimum);
  const errors: PairErrors = {};
  if (feeCents === null) errors.fee = AMOUNT_RULE;
  if (minCents === null) errors.minimum = AMOUNT_RULE;
  else if (feeCents !== null && minCents <= feeCents) {
    errors.minimum = MINIMUM_RULE;
  }
  return errors;
}

export type CountryErrors = PairErrors & {
  country?: string;
  currency?: string;
};

export type WithdrawalErrors = PairErrors & {
  currency?: string;
  countries: Record<string, CountryErrors>;
  form?: string;
};

/**
 * The server's rules (two-letter country, 3 to 8 letter currency, no
 * country and currency twice, nothing below 0) plus the page's: up to 2
 * decimals and a minimum above the fee, for the default and every row.
 */
export function validateWithdrawal(draft: WithdrawalDraft): WithdrawalErrors {
  const errors: WithdrawalErrors = {
    ...pairErrors(draft.fee, draft.minimum),
    countries: {},
  };
  if (!CURRENCY_TEXT.test(draft.currency)) {
    errors.currency = "Pick a currency";
  }
  if (draft.countries.length === 0) {
    errors.form = "Keep at least one country.";
  }
  const seen = new Set<string>();
  for (const row of draft.countries) {
    const rowErrors: CountryErrors = pairErrors(row.fee, row.minimum);
    if (!/^[A-Z]{2}$/.test(row.countryCode)) {
      rowErrors.country = "Pick a country";
    }
    if (!CURRENCY_TEXT.test(row.currency)) {
      rowErrors.currency = "Pick a currency";
    }
    const market = `${row.countryCode}|${row.currency}`;
    if (!rowErrors.country && !rowErrors.currency) {
      if (seen.has(market)) {
        rowErrors.country = `${countryName(row.countryCode)} in ${row.currency} is already in the list`;
      }
      seen.add(market);
    }
    if (Object.keys(rowErrors).length > 0)
      errors.countries[row.key] = rowErrors;
  }
  return errors;
}

export function hasWithdrawalErrors(errors: WithdrawalErrors): boolean {
  return Boolean(
    errors.fee ||
    errors.minimum ||
    errors.currency ||
    errors.form ||
    Object.keys(errors.countries).length > 0,
  );
}

type ChangeLine = string;

/** What a withdrawal save would change, one line each, for the confirm step. */
export function withdrawalChangeLines(
  fee: FeeStructure,
  draft: WithdrawalDraft,
): ChangeLine[] {
  const lines: ChangeLine[] = [];
  const before = fee.withdrawal;
  const amount = (text: string, currency: string) =>
    moneyOf(toCents(text), currency);
  if (
    storedHundredths(before.fee) !== toCents(draft.fee) ||
    before.currency !== draft.currency
  ) {
    lines.push(
      `Default fee: ${moneyLabel(before.fee, before.currency)} → ${amount(draft.fee, draft.currency)}`,
    );
  }
  if (
    storedHundredths(before.minimum) !== toCents(draft.minimum) ||
    before.currency !== draft.currency
  ) {
    lines.push(
      `Default minimum: ${moneyLabel(before.minimum, before.currency)} → ${amount(draft.minimum, draft.currency)}`,
    );
  }
  const kept = new Set<string>();
  for (const row of draft.countries) {
    const name = countryName(row.countryCode);
    if (!row.source) {
      lines.push(
        row.countryCode
          ? `Add ${name}: ${amount(row.fee, row.currency)} fee, ${amount(row.minimum, row.currency)} minimum`
          : "Add a country: not picked yet",
      );
      continue;
    }
    kept.add(row.source.id);
    const src = row.source;
    const currencyMoved = src.currency.toUpperCase() !== row.currency;
    if (currencyMoved) {
      lines.push(
        `${name} currency: ${src.currency.toUpperCase()} → ${row.currency}`,
      );
    }
    if (
      currencyMoved ||
      storedHundredths(src.feeWithdraw) !== toCents(row.fee)
    ) {
      lines.push(
        `${name} fee: ${moneyLabel(src.feeWithdraw, src.currency)} → ${amount(row.fee, row.currency)}`,
      );
    }
    if (
      currencyMoved ||
      storedHundredths(src.minimumWithdraw) !== toCents(row.minimum)
    ) {
      lines.push(
        `${name} minimum: ${moneyLabel(src.minimumWithdraw, src.currency)} → ${amount(row.minimum, row.currency)}`,
      );
    }
  }
  for (const row of fee.countries) {
    if (!kept.has(row.id)) {
      lines.push(
        `Remove ${countryName(row.countryCode)}: it uses the default after the save`,
      );
    }
  }
  return lines;
}

/**
 * The `PATCH /admin/update-fee-rate/:id` body for a withdrawal save: the
 * default, every country row (stored ids and max caps carried through
 * untouched, new rows given the schema's max cap defaults), and the legacy
 * THB/USD columns derived from the rows exactly as the old form derives them.
 * Call only with a draft that has no errors.
 */
export function withdrawalPayload(draft: WithdrawalDraft): FeeRatePatch {
  const cents = (text: string) => {
    const value = toCents(text);
    if (value === null) throw new Error("withdrawalPayload: invalid amount");
    return value / 100;
  };
  const regions = normalizeRegionsForSave(
    draft.countries.map((row) => ({
      ...row.source,
      id: row.source?.id ?? row.key,
      countryCode: row.countryCode,
      currency: row.currency,
      feeWithdraw: cents(row.fee),
      minimumWithdraw: cents(row.minimum),
    })),
  );
  return {
    global_withdraw_fee: cents(draft.fee),
    global_minimum_withdraw: cents(draft.minimum),
    global_withdraw_currency: draft.currency,
    withdraw_regions: regions,
    ...deriveLegacyWithdrawFields(regions),
  };
}

// ---------- Withdrawal processing time section ----------

/** The API's rule for the pair, under the two inputs. */
export const PROCESSING_DAYS_RULE =
  "From 1 to 30 days, To 2 to 30 days, From no more than To";

/** The PATCH body for the processing-time section: the two keys and nothing else. */
export function processingDaysPayload(from: number, to: number): FeeRatePatch {
  return {
    withdraw_processing_days_min: from,
    withdraw_processing_days_max: to,
  };
}

// ---------- Change history ----------

const FIELD_LABELS: Record<string, string> = {
  system: "Cashback fee",
  referral_bonus_percent: "Referral bonus",
  global_withdraw_fee: "Default withdrawal fee",
  global_minimum_withdraw: "Default minimum withdrawal",
  global_withdraw_currency: "Default currency",
  withdraw_processing_days_min: "Withdrawal processing time, from",
  withdraw_processing_days_max: "Withdrawal processing time, to",
  global_max_cap_mode: "Max cap type",
  global_max_cap_percent: "Max cap",
  global_max_cap_amount: "Max cap amount",
  global_max_cap_currency: "Max cap currency",
  store: "Store fee",
  minimum_withdraw: "Minimum withdrawal (old field)",
  max_cap: "Max cap (old field)",
  fee_withdraw_thb: "Withdrawal fee in THB (old field)",
  minimum_withdraw_thb: "Minimum withdrawal in THB (old field)",
  fee_withdraw_usd: "Withdrawal fee in USD (old field)",
  minimum_withdraw_usd: "Minimum withdrawal in USD (old field)",
  "withdraw_regions.countryCode": "Country",
  "withdraw_regions.currency": "Currency",
  "withdraw_regions.feeWithdraw": "Withdrawal fee",
  "withdraw_regions.minimumWithdraw": "Minimum withdrawal",
  "withdraw_regions.max_cap_mode": "Max cap type",
  "withdraw_regions.max_cap_percent": "Max cap",
  "withdraw_regions.max_cap_amount": "Max cap amount",
  "withdraw_regions.max_cap_currency": "Max cap currency",
};

const TEXT_VALUES: Record<string, string> = {
  percent: "Percentage",
  fixed: "Fixed amount",
};

/** Day counts. The history records them in "business days", which is not money, so they read as plain numbers. */
const DAY_COUNT_FIELDS = new Set([
  "withdraw_processing_days_min",
  "withdraw_processing_days_max",
]);

function isSnapshot(value: FeeRateChange["from"]): value is FeeRegionSnapshot {
  return typeof value === "object" && value !== null;
}

function changeValue(
  change: FeeRateChange,
  value: FeeRateChange["from"],
  unit: string | undefined,
): string {
  if (value === null || value === undefined) return "Not set";
  if (isSnapshot(value)) return EMPTY_VALUE;
  if (typeof value === "number") {
    if (DAY_COUNT_FIELDS.has(change.field)) return String(value);
    if (unit === "%") return `${percentInputText(value) || value}%`;
    if (unit) return moneyLabel(value, unit);
    return String(value);
  }
  if (change.field === "withdraw_regions.countryCode")
    return countryName(value);
  return TEXT_VALUES[value] ?? value;
}

function snapshotText(snapshot: FeeRegionSnapshot): string {
  const currency = snapshot.currency.toUpperCase();
  return `${moneyLabel(snapshot.feeWithdraw, currency)} fee · ${moneyLabel(snapshot.minimumWithdraw, currency)} minimum`;
}

/** One change as the history shows it: "Minimum withdrawal · Thailand" over "100.00 THB → 50.00 THB". */
export function describeFeeChange(change: FeeRateChange): {
  title: string;
  detail: string;
} {
  if (change.field === "withdraw_regions") {
    const name = countryName(change.country);
    if (isSnapshot(change.to)) {
      return { title: `Added ${name}`, detail: snapshotText(change.to) };
    }
    return {
      title: `Removed ${name}`,
      detail: isSnapshot(change.from)
        ? `Was ${snapshotText(change.from)}`
        : "Uses the default now",
    };
  }
  const label = FIELD_LABELS[change.field] ?? change.field;
  return {
    title: change.country ? `${label} · ${countryName(change.country)}` : label,
    detail: `${changeValue(change, change.from, change.from_unit)} → ${changeValue(change, change.to, change.to_unit)}`,
  };
}

const ROLE_LABELS: Record<string, string> = {
  superadmin: "Super admin",
  admin: "Admin",
  approver: "Approver",
  support: "Support",
  viewer: "Viewer",
};

export function roleLabel(role: string | null): string | null {
  if (!role) return null;
  return ROLE_LABELS[role] ?? role;
}
