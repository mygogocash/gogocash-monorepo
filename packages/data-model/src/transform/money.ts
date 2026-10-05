// Money doubles to numeric cells (#3025, plan I3 and section 4).
//
// A stored money double becomes its shortest round-trip decimal (from
// packages/money), which converts back to the identical 64-bit pattern. Nothing
// is rounded: a value that is not exact at its asset scale keeps its full text
// in the cell and is also registered as an anomaly row for
// sync.money_conversion_anomalies, with a proposed minor-unit amount that is
// only a proposal. -0 is exact at every scale (its text is '0'); its sign is
// reported through `kind` for the caller's <field>_neg_zero column or waiver.
// NaN and the infinities have no decimal and are always registered.
//
// The register is id-only: an anomaly carries bits and decimals, never a user
// field, and errors carry no value.

import type { ContractPath } from "../../../db/src/contract.ts";
import {
  ASSET_SCALES,
  classifyAtScale,
  toShortestDecimal,
  type F64Kind,
  type ResidueClass,
} from "../../../money/src/index.ts";

/** One sync.money_conversion_anomalies row, keys in the register's column order. */
export interface MoneyAnomaly {
  readonly collection: string;
  readonly _id: string;
  readonly path: string;
  /** The IEEE 754 bit pattern as a signed 64-bit integer, as the bigint column holds it. */
  readonly f8_bits: bigint;
  /** Null for NaN and the infinities, which have no decimal. */
  readonly shortest_decimal: string | null;
  /** The nearest whole minor unit as integer text; null for NaN and the infinities. */
  readonly proposed_minor: string | null;
  readonly residue_class: ResidueClass | null;
}

export interface MoneyCell {
  /** The numeric cell: the shortest decimal, '0' for -0, null for NaN and the infinities. */
  readonly text: string | null;
  readonly kind: F64Kind;
  /** Set when the value is not exact at the scale; the caller adds collection, _id and path. */
  readonly anomaly: Omit<MoneyAnomaly, "collection" | "_id" | "path"> | null;
}

type MoneyRule = NonNullable<ContractPath["money"]>;

/** The runtime reads a missing currency as THB (plan I3). */
const MISSING_CURRENCY = "THB";

/**
 * The asset scale for one value. A per-currency path takes the scale of the
 * value's currency, a missing currency read as THB and an unknown one as the
 * contract's scale; fixed and on-chain paths take the contract's scale.
 */
export function moneyScale(money: MoneyRule, currency: string | null): number {
  if (money.scale_kind !== "per-currency") return money.scale;
  const code = currency ?? MISSING_CURRENCY;
  // Own keys only, so 'toString' or '__proto__' never reads the prototype.
  return Object.prototype.hasOwnProperty.call(ASSET_SCALES, code)
    ? ASSET_SCALES[code as keyof typeof ASSET_SCALES]
    : money.scale;
}

/**
 * The cell text and kind for a money double, and its anomaly row when it is
 * not exact at `scale`. A bigint is the raw bit pattern and is authoritative:
 * only it is guaranteed to keep a NaN payload.
 */
export function moneyDouble(value: number | bigint, scale: number): MoneyCell {
  const check = classifyAtScale(value, scale);
  const { kind, text, bits } = toShortestDecimal(value);
  if (check.exact) return { text, kind, anomaly: null };
  return {
    text,
    kind,
    anomaly: {
      f8_bits: BigInt.asIntN(64, bits),
      shortest_decimal: text,
      proposed_minor: text === null ? null : nearestMinor(text, scale),
      residue_class: check.residueClass,
    },
  };
}

/**
 * The integer nearest to text * 10^scale, computed on the decimal digits. A
 * tie goes toward zero, as classifyAtScale measures it: the tail rounds up
 * only when it is more than half a minor unit.
 */
function nearestMinor(text: string, scale: number): string {
  const negative = text.startsWith("-");
  const digits = negative ? text.slice(1) : text;
  const point = digits.indexOf(".");
  const whole = point === -1 ? digits : digits.slice(0, point);
  const fraction = point === -1 ? "" : digits.slice(point + 1);
  const tail = fraction.slice(scale);
  let minor = BigInt(whole + fraction.slice(0, scale).padEnd(scale, "0"));
  if (tail !== "" && BigInt(tail) * 2n > 10n ** BigInt(tail.length))
    minor += 1n;
  return negative && minor !== 0n ? `-${minor}` : `${minor}`;
}
