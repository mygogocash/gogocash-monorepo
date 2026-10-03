/**
 * Display helpers for Solana withdrawals (contract v0 §6.1 units). Pure string
 * arithmetic: a money string from the API is never turned into a float, so
 * what the member reads is exactly what the server quoted.
 */

const DECIMAL_PATTERN = /^(0|[1-9][0-9]*)$/;
const BASE58_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{32,88}$/;
const EXPLORER_ORIGIN = "https://explorer.solana.com/";
const UNKNOWN = "—";

function groupThousands(integer: string): string {
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * A non-negative integer string scaled down by 10^scale, with thousands
 * separators and at least `minFraction` decimals (trailing zeros past that
 * are trimmed).
 */
function formatScaled(
  value: string,
  scale: number,
  minFraction: number,
): string {
  if (!DECIMAL_PATTERN.test(value)) return UNKNOWN;
  const padded = value.padStart(scale + 1, "0");
  const integer = padded.slice(0, padded.length - scale);
  let fraction = padded.slice(padded.length - scale);
  while (fraction.length > minFraction && fraction.endsWith("0")) {
    fraction = fraction.slice(0, -1);
  }
  return fraction.length > 0
    ? `${groupThousands(integer)}.${fraction}`
    : groupThousands(integer);
}

/** `*_atomic` USDC base units (6 decimals): "2673002" -> "2.673002". */
export function formatUsdcAtomic(atomic: string): string {
  return formatScaled(atomic, 6, 2);
}

/** `*_minor` THB satang: "10000" -> "100.00". */
export function formatThbMinor(minor: string): string {
  return formatScaled(minor, 2, 2);
}

/** `thb_per_usd_e8`, THB per 1 USD: "3367000000" -> "33.67". */
export function formatThbPerUsdE8(e8: string): string {
  return formatScaled(e8, 8, 2);
}

/** "HupS…g9D4": first and last four characters, case untouched (§5.5). */
export function shortSolanaAddress(address: string): string {
  return address.length > 10
    ? `${address.slice(0, 4)}…${address.slice(-4)}`
    : address;
}

/** Only links the app itself built or the server returned for Explorer. */
export function isSolanaExplorerUrl(url: unknown): url is string {
  return typeof url === "string" && url.startsWith(EXPLORER_ORIGIN);
}

/**
 * The §7.1 `explorer_url` rule, for a history row that carries the ledger
 * fields instead of the status object: the transaction when our signature
 * created the receipt, otherwise the receipt address (D-R26); devnet appends
 * `?cluster=devnet`.
 */
export function solanaExplorerUrlForRow(row: {
  cluster: unknown;
  signature: unknown;
  receiptAddress: unknown;
  landedByForeignTx: unknown;
}): string | null {
  if (row.cluster !== "devnet" && row.cluster !== "mainnet") return null;
  const suffix = row.cluster === "devnet" ? "?cluster=devnet" : "";
  if (
    row.landedByForeignTx !== true &&
    typeof row.signature === "string" &&
    BASE58_PATTERN.test(row.signature)
  ) {
    return `${EXPLORER_ORIGIN}tx/${row.signature}${suffix}`;
  }
  if (
    typeof row.receiptAddress === "string" &&
    BASE58_PATTERN.test(row.receiptAddress)
  ) {
    return `${EXPLORER_ORIGIN}address/${row.receiptAddress}${suffix}`;
  }
  return null;
}
