/**
 * Exact decimal totals for the admin money-operation screens (#2889).
 *
 * Stored payouts and MyCashback balances are IEEE doubles. Adding them as
 * doubles drifts (0.1 + 0.2), and rounding to 2dp would hide the fractional
 * satang some partner payouts carry. So each value is read as the shortest
 * decimal that round-trips the double (what the provider wrote), scaled to a
 * BigInt, and summed exactly. Nothing here rounds: a value that has no exact
 * decimal form throws rather than being turned into a different amount.
 *
 * Display only. No money rule reads these totals.
 */

const DECIMAL = /^(-)?(\d+)(?:\.(\d+))?$/;

type Scaled = { units: bigint; scale: number };

function parse(value: number | string): Scaled {
  const text =
    typeof value === 'number'
      ? Number.isFinite(value)
        ? value.toString()
        : ''
      : value.trim();
  // Exponent notation (1e21, 1e-7) only appears for magnitudes no payout has.
  const match = DECIMAL.exec(text);
  if (!match) {
    throw new Error(`NOT_A_DECIMAL: ${String(value)}`);
  }
  const [, sign, whole, fraction = ''] = match;
  const units = BigInt(`${whole}${fraction}`);
  return { units: sign ? -units : units, scale: fraction.length };
}

function rescale(value: Scaled, scale: number): bigint {
  return value.units * 10n ** BigInt(scale - value.scale);
}

function render(units: bigint, scale: number): string {
  const negative = units < 0n;
  const digits = (negative ? -units : units)
    .toString()
    .padStart(scale + 1, '0');
  const whole = scale === 0 ? digits : digits.slice(0, -scale);
  const fraction = (scale === 0 ? '' : digits.slice(-scale)).replace(/0+$/, '');
  const body = fraction ? `${whole}.${fraction}` : whole;
  return negative && body !== '0' ? `-${body}` : body;
}

/** Exact sum of decimal values, as a decimal string. */
export function sumDecimals(values: ReadonlyArray<number | string>): string {
  const parsed = values.map(parse);
  const scale = parsed.reduce((max, value) => Math.max(max, value.scale), 0);
  const total = parsed.reduce((acc, value) => acc + rescale(value, scale), 0n);
  return render(total, scale);
}

/** A stored amount as its exact decimal text, or null when it is absent. */
export function decimalText(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  return sumDecimals([value]);
}

/**
 * Exact totals per currency. A mixed THB/USD total is not a number anyone can
 * act on, so currencies are never summed together.
 */
export function sumDecimalsByCurrency(
  rows: ReadonlyArray<{ amount: unknown; currency?: unknown }>,
): Record<string, string> {
  const grouped = new Map<string, Array<number | string>>();
  for (const row of rows) {
    if (typeof row.amount !== 'number' && typeof row.amount !== 'string') {
      continue;
    }
    const currency =
      typeof row.currency === 'string' && row.currency.trim()
        ? row.currency.trim().toUpperCase()
        : 'unknown';
    const list = grouped.get(currency) ?? [];
    list.push(row.amount);
    grouped.set(currency, list);
  }
  const out: Record<string, string> = {};
  for (const [currency, amounts] of grouped) {
    out[currency] = sumDecimals(amounts);
  }
  return out;
}
