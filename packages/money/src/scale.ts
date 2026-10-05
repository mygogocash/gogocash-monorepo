/**
 * Exact-at-scale classifier for the money_conversion_anomalies register.
 *
 * I3's test is on the text, not on double arithmetic: a value is exact at its
 * asset scale when its shortest round-trip decimal has no more fraction digits
 * than the scale (not_exact_at_scale = scale(shortest_decimal(v)) > scale).
 * Nothing is rounded or adjusted here; an inexact value is only described.
 *
 * The residue is the exact distance from v * 10^scale to the nearest integer,
 * in MINOR UNITS of that scale (satang for THB at 2, micro-units for USD at 6,
 * whole points at 0), computed on the decimal digits with BigInt. Classes are
 * inclusive upper bounds: le_1e_7 (<= 1e-7), le_1e_6 (<= 1e-6), gt_1e_6.
 *
 * Only the asset scales carry over from apps/api/scripts/audit-money-precision.ts.
 * Its tolerance rule (1e-7 absolute plus 16 ULPs, on doubles) is not an
 * exactness test: it calls 0.1 + 0.2 in scale at 2dp, which I3 registers.
 */
import type { F64Kind } from "./float64.ts";
import { toShortestDecimal } from "./shortest-decimal.ts";

/** The audit's ledger and withdrawal scales. A missing currency is the caller's call. */
export const ASSET_SCALES = {
  THB: 2,
  USD: 6,
  USDT: 6,
  USDC: 6,
  cUSD: 6,
} as const;

export const POINTS_SCALE = 0;

export type ResidueClass = "le_1e_7" | "le_1e_6" | "gt_1e_6";

export interface ScaleCheck {
  kind: F64Kind;
  /** False for NaN and the infinities: they have no decimal at any scale. */
  exact: boolean;
  /** Fraction digits of the shortest decimal; null for NaN and the infinities. */
  valueScale: number | null;
  /** Exact decimal distance to the nearest minor unit; '0' when exact. */
  residueMinor: string | null;
  /** Null when exact, and for NaN and the infinities. */
  residueClass: ResidueClass | null;
}

const TEN = 10n;

export function classifyAtScale(
  input: number | bigint,
  scale: number,
): ScaleCheck {
  if (!Number.isSafeInteger(scale) || scale < 0) {
    throw new RangeError(
      "classifyAtScale: scale must be a non-negative integer",
    );
  }
  const { kind, text } = toShortestDecimal(input);
  if (text === null) {
    return {
      kind,
      exact: false,
      valueScale: null,
      residueMinor: null,
      residueClass: null,
    };
  }
  const point = text.indexOf(".");
  const fraction = point === -1 ? "" : text.slice(point + 1);
  const valueScale = fraction.length;
  if (valueScale <= scale) {
    return {
      kind,
      exact: true,
      valueScale,
      residueMinor: "0",
      residueClass: null,
    };
  }
  // v * 10^scale has the fractional part 0.<tail>; the nearer integer is below
  // it when the tail is under one half and above it otherwise.
  const tail = fraction.slice(scale);
  const places = tail.length;
  const denominator = TEN ** BigInt(places);
  const below = BigInt(tail);
  const residue = below * 2n <= denominator ? below : denominator - below;
  return {
    kind,
    exact: false,
    valueScale,
    residueMinor: decimalFraction(residue, places),
    residueClass: residueClassOf(residue, places),
  };
}

/** residue / 10^places as plain decimal text, without trailing zeros. */
function decimalFraction(residue: bigint, places: number): string {
  const digits = residue.toString().padStart(places, "0").replace(/0+$/, "");
  return `0.${digits}`;
}

function residueClassOf(residue: bigint, places: number): ResidueClass {
  // residue / 10^places <= 10^-k  <=>  residue * 10^k <= 10^places
  const bound = TEN ** BigInt(places);
  if (residue * TEN ** 7n <= bound) return "le_1e_7";
  if (residue * TEN ** 6n <= bound) return "le_1e_6";
  return "gt_1e_6";
}
