/**
 * The money rule (#3106, owner decision of 2 October 2026): cut to 2
 * decimals, never round. 97.87000000000012 is 97.87; 24.958 is 24.95.
 *
 * One order of operations, applied per order line: partner payout x (1 - fee)
 * -> Max cap -> cut to 2 decimals. Balances and totals are sums of lines that
 * were already cut, and are never cut again.
 *
 * This is the one helper the API, the customer app and admin share, so the
 * three cannot drift.
 *
 * Cut on the digits (#5322): an amount with a fraction is cut on the decimal
 * digits JavaScript prints for it (`String(amount)`, the shortest string that
 * reads back as the same number), never through a float multiply. Above about
 * 68 million a binary x 100 lands just under the whole satang, finer than any
 * guard can see: 74835839.85 x 100 is 7483583984.999999, which cut to .84. On
 * its digits, "74835839.85", it is 7483583985 satang. No satang is lost for
 * any amount at or below 2^53 / 100, where whole satang are still exact.
 * A whole amount is scaled as it is: x 100 of a whole number is exact up to
 * 2^53 / 100, and every double past 2^52 is whole.
 *
 * Float guard: the digits below the satang are read to a millionth of a
 * satang, half up, before the cut, so binary noise such as 9.1 x 0.7 =
 * 6.369999999999999 or 0.1 + 0.2 = 0.30000000000000004 cannot move a satang
 * either way. Anything closer than a millionth of a satang to the next whole
 * satang counts as that satang.
 *
 * A negative amount (a reversal line) is cut toward zero, so a reversal of a
 * line cancels that line exactly. A non-finite amount counts as 0, so one bad
 * partner value cannot poison a balance sum. There is no minimum: 0.03 stays
 * 0.03 (#3127).
 */

/** `String()` of a positive finite number: digits, an optional fraction, an optional exponent (1.5e-7). */
const PRINTED_NUMBER = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/;

/**
 * The seven digits below the satang at or above which the float guard grants
 * the next satang: 0.9999995 of a satang rounds to 1.000000 at six places.
 */
const GUARD_CARRY_DIGITS = "9999995";

/**
 * Whole satang in a positive, finite amount, cut on the digits it prints as.
 * The decimal point is moved on the string (the exponent applied), never by
 * multiplying, and only the satang string is read as a number.
 */
function minorOfPrintedDigits(magnitude: number): number {
  const printed = PRINTED_NUMBER.exec(String(magnitude));
  if (!printed) return 0;
  const whole = printed[1] ?? "0";
  const fraction = printed[2] ?? "";
  const point = whole.length + Number(printed[3] ?? "0");
  // Lead with zeros so the point falls inside the digits (0.00000015 for
  // 1.5e-7), then pad the tail with zeros up to the last guard digit.
  const lead = point < 1 ? 1 - point : 0;
  const digits = `${"0".repeat(lead)}${whole}${fraction}`.padEnd(
    point + lead + 2 + GUARD_CARRY_DIGITS.length,
    "0",
  );
  const satangEnd = point + lead + 2;
  const satang = Number(digits.slice(0, satangEnd));
  const below = digits.slice(satangEnd, satangEnd + GUARD_CARRY_DIGITS.length);
  return below >= GUARD_CARRY_DIGITS ? satang + 1 : satang;
}

/** Whole satang (or cents) in an amount, cut toward zero. Non-finite is 0. */
export function cutMoneyToMinor(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const minor = Number.isInteger(value)
    ? value * 100
    : Math.sign(value) * minorOfPrintedDigits(Math.abs(value));
  // Never hand back -0: it would print as "-0.00".
  return minor === 0 ? 0 : minor;
}

/**
 * An amount cut to 2 decimals (never rounded). Non-finite is 0.
 *
 * Up to 2^53 whole satang the count is exact, and dividing it by 100 gives
 * the double nearest the 2-decimal amount, the same number its digits read
 * as, so cutting twice changes nothing. Past 2^53 satang the count is itself
 * rounded (or Infinity past about 1.8e306), and dividing it would move the
 * amount, so the amount is returned as it is. That is its exact cut: a whole
 * amount has nothing to cut, and doubles there sit more than a satang apart
 * (0.015625 and up), so a non-whole amount already prints with at most 2
 * decimals.
 */
export function cutMoney2(value: number): number {
  const minor = cutMoneyToMinor(value);
  return Number.isSafeInteger(minor) ? minor / 100 : value;
}

/** A number that prints plainly: a sign, digits, and at most six decimals. */
const PRINTED_AT_SIX_DECIMALS = /^(-?)(\d+)(?:\.(\d{1,6}))?$/;

/**
 * The micro-units of an amount that prints with six decimals or fewer, read
 * from its digits. `undefined` when it prints with more decimals or with an
 * exponent: such an amount is not exact at this scale.
 */
function microOfExactPrintedDigits(value: number): number | undefined {
  const printed = PRINTED_AT_SIX_DECIMALS.exec(String(value));
  if (!printed) return undefined;
  const micro = Number(`${printed[2]}${(printed[3] ?? "").padEnd(6, "0")}`);
  return printed[1] === "-" ? -micro : micro;
}

/**
 * Whole micro-units (millionths) in an amount, cut toward zero, never
 * rounded. For the six-decimal lanes: USD and the $-pegged tokens (USDT,
 * USDC, cUSD) are withdrawn and paid in micro-units (#3106 owner calls).
 * Float noise is settled at a thousandth of a micro-unit, the guard the FX
 * ingest uses: at this scale a 10,000 USD amount is 1e10 micro-units, where
 * one binary step is already about 2e-6, so the six-digit satang guard would
 * be finer than the doubles. 0.5 - 0.165 is 0.335 (335000), not 334999.
 * Non-finite is 0.
 *
 * An amount that prints with six decimals or fewer is exact at this scale
 * and needs no cut: its micro-units are read from the printed digits. The
 * binary product is one micro-unit off on some such amounts from 8,388,608
 * (#6377). Every other amount goes through the product and the guard
 * unchanged, so no answer below that size moves.
 */
export function cutMoneyToMicro(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const exact = microOfExactPrintedDigits(value);
  const micro = exact ?? Math.trunc(Number((value * 1_000_000).toFixed(3)));
  // Never hand back -0: it would print as "-0.00".
  return micro === 0 ? 0 : micro;
}

/**
 * The total of order lines that were already cut, added in whole satang so no
 * binary dust reaches the total, and never cut again. A line that still has
 * more than 2 decimals is cut on the way in, never rounded.
 */
export function sumMoneyLines(lines: Iterable<number>): number {
  let minor = 0;
  for (const line of lines) minor += cutMoneyToMinor(line);
  return minor / 100;
}
