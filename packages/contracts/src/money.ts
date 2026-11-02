/**
 * Branded minor-units money helpers.
 *
 * WHY: 31 Oct 2026 alone had several satang/THB and mixed-currency sum bugs
 * (throughput plan G7). Raw `number` arithmetic cannot carry a currency, so
 * agents keep reintroducing mixed-currency reduces. This module is the type
 * and helper layer; call-site migration is a separate, founder-gated lane and
 * is intentionally NOT done here.
 *
 * Units: every `MinorUnits<C>` value is an integer count of the currency's
 * minor unit (satang for THB, cents for USD, …). Never IEEE float on a money
 * path. Major-unit display is derived at the edge via `fromMinorUnits`.
 */

/** ISO-ish currency code (uppercase). Not branded so callers can pass string literals. */
export type MoneyCurrency = string;

/**
 * Integer minor units of currency `C`. The brand is erasable at runtime —
 * consumers that already store plain numbers keep working — but TypeScript
 * refuses to add `MinorUnits<"THB">` to `MinorUnits<"USD">` without an
 * explicit conversion.
 */
export type MinorUnits<C extends MoneyCurrency = MoneyCurrency> = number & {
  readonly __brand: "MinorUnits";
  readonly __currency: C;
};

export type MoneyAmount<C extends MoneyCurrency = MoneyCurrency> = {
  amount: MinorUnits<C>;
  currency: C;
};

const THB = "THB" as const;
export type ThbCurrency = typeof THB;

function assertFiniteInteger(value: number, label: string): void {
  if (!Number.isFinite(value) || !Number.isInteger(value)) {
    throw new Error(`${label}: must be a finite integer`);
  }
}

function assertSafeInteger(value: number, label: string): void {
  assertFiniteInteger(value, label);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label}: must be a safe integer`);
  }
}

function normalizeCurrency(currency: string): string {
  if (typeof currency !== "string" || currency.trim() === "") {
    throw new Error("currency: must be a non-empty string");
  }
  return currency.trim().toUpperCase();
}

/** Brand an already-integer minor-unit count. Rejects non-integers. */
export function minorUnits<C extends MoneyCurrency>(
  amount: number,
  currency: C,
): MinorUnits<C> {
  assertSafeInteger(amount, "minorUnits");
  normalizeCurrency(currency);
  return amount as MinorUnits<C>;
}

/**
 * THB major units → satang (integer minor units).
 * Same contract as legacy `thbToSatang` in sponsor.ts, but branded.
 */
export function toSatang(thb: number): MinorUnits<ThbCurrency> {
  if (!Number.isFinite(thb) || thb < 0) {
    throw new Error("toSatang: amount must be a finite non-negative number");
  }
  return Math.round(thb * 100) as MinorUnits<ThbCurrency>;
}

/** Satang → THB major units (number, not branded — display edge only). */
export function fromSatang(satang: MinorUnits<ThbCurrency> | number): number {
  assertSafeInteger(satang, "fromSatang");
  return satang / 100;
}

/**
 * Generic major → minor for 2-decimal currencies (THB, USD, …).
 * Currencies with other exponents need an explicit helper; do not guess.
 */
export function toMinorUnits<C extends MoneyCurrency>(
  major: number,
  currency: C,
  fractionDigits = 2,
): MinorUnits<C> {
  if (!Number.isFinite(major)) {
    throw new Error("toMinorUnits: major must be finite");
  }
  if (
    !Number.isInteger(fractionDigits) ||
    fractionDigits < 0 ||
    fractionDigits > 6
  ) {
    throw new Error("toMinorUnits: fractionDigits must be an integer 0..6");
  }
  const factor = 10 ** fractionDigits;
  return minorUnits(Math.round(major * factor), currency);
}

export function fromMinorUnits(
  amount: number,
  fractionDigits = 2,
): number {
  assertSafeInteger(amount, "fromMinorUnits");
  if (
    !Number.isInteger(fractionDigits) ||
    fractionDigits < 0 ||
    fractionDigits > 6
  ) {
    throw new Error("fromMinorUnits: fractionDigits must be an integer 0..6");
  }
  return amount / 10 ** fractionDigits;
}

/**
 * Sum money rows grouped by currency. Never collapses mixed currencies into
 * one total — that is the class of bug this module exists to prevent.
 *
 * Returns one entry per currency present. Empty input → empty array.
 */
export function sumByCurrency<C extends MoneyCurrency>(
  rows: ReadonlyArray<{ amount: number; currency: C | string }>,
): MoneyAmount<string>[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (row == null || typeof row !== "object") {
      throw new Error("sumByCurrency: each row must be an object");
    }
    const currency = normalizeCurrency(String(row.currency ?? ""));
    assertSafeInteger(row.amount, `sumByCurrency[${currency}].amount`);
    totals.set(currency, (totals.get(currency) ?? 0) + row.amount);
  }
  return [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, amount]) => ({
      currency,
      amount: amount as MinorUnits<string>,
    }));
}

/**
 * Sum a homogeneous list already branded with the same currency.
 * Throws if any row's currency differs (defence in depth for untyped callers).
 */
export function sumSameCurrency<C extends MoneyCurrency>(
  rows: ReadonlyArray<MoneyAmount<C>>,
  currency: C,
): MinorUnits<C> {
  const expected = normalizeCurrency(currency);
  let total = 0;
  for (const row of rows) {
    const got = normalizeCurrency(String(row.currency));
    if (got !== expected) {
      throw new Error(
        `sumSameCurrency: expected ${expected}, got ${got} — use sumByCurrency for mixed sets`,
      );
    }
    assertSafeInteger(row.amount, `sumSameCurrency[${expected}].amount`);
    total += row.amount;
  }
  assertSafeInteger(total, `sumSameCurrency[${expected}].total`);
  return total as MinorUnits<C>;
}

/** Zero minor units of `currency`. */
export function zeroMinor<C extends MoneyCurrency>(currency: C): MinorUnits<C> {
  return minorUnits(0, currency);
}
