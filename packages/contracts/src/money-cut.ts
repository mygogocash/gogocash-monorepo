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
 * Float guard: an amount is scaled to whole satang (or cents) through
 * `toFixed(6)` before the cut, so binary noise such as 6.37 x 100 =
 * 636.9999999999999 or (0.1 + 0.2) x 100 = 30.000000000000004 cannot move a
 * satang either way. Anything closer than a millionth of a satang to the next
 * whole satang counts as that satang.
 *
 * A negative amount (a reversal line) is cut toward zero, so a reversal of a
 * line cancels that line exactly. A non-finite amount counts as 0, so one bad
 * partner value cannot poison a balance sum. There is no minimum: 0.03 stays
 * 0.03 (#3127).
 */

const FLOAT_GUARD_DIGITS = 6;

/** Whole satang (or cents) in an amount, cut toward zero. Non-finite is 0. */
export function cutMoneyToMinor(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const minor = Math.trunc(Number((value * 100).toFixed(FLOAT_GUARD_DIGITS)));
  // Never hand back -0: it would print as "-0.00".
  return minor === 0 ? 0 : minor;
}

/** An amount cut to 2 decimals (never rounded). Non-finite is 0. */
export function cutMoney2(value: number): number {
  return cutMoneyToMinor(value) / 100;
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
 */
export function cutMoneyToMicro(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const micro = Math.trunc(Number((value * 1_000_000).toFixed(3)));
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
