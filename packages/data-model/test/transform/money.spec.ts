import { describe, expect, it } from "vitest";

import { anomaliesRegister } from "../../../db/src/ddl/money.ts";
import {
  bitsToF64,
  classifyAtScale,
  decimalToDouble,
  f64ToBits,
  toShortestDecimal,
} from "../../../money/src/index.ts";
import {
  createDoubleSampler,
  sameBits,
} from "../../../money/test/support/prng.ts";
import {
  moneyDouble,
  moneyScale,
  type MoneyAnomaly,
} from "../../src/transform/money.ts";

const signedBits = (value: number) => BigInt.asIntN(64, f64ToBits(value));

/** The column names of sync.money_conversion_anomalies, in DDL order. */
function registerColumns(): string[] {
  const ddl = anomaliesRegister();
  const body =
    /CREATE TABLE "sync"\."money_conversion_anomalies" \(\n([\s\S]*?)\n\);/.exec(
      ddl,
    );
  expect(body).not.toBeNull();
  return body![1]!
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !line.startsWith("PRIMARY KEY"))
    .map((line) => line.split(/\s+/)[0]!);
}

describe("MoneyAnomaly", () => {
  it("has exactly the register's columns, in order", () => {
    const columns = registerColumns();
    expect(columns).toEqual([
      "collection",
      "_id",
      "path",
      "f8_bits",
      "shortest_decimal",
      "proposed_minor",
      "residue_class",
    ]);
    const { anomaly } = moneyDouble(0.1 + 0.2, 2);
    expect(anomaly).not.toBeNull();
    const row: MoneyAnomaly = {
      collection: "usermycashbacks",
      _id: "id",
      path: "balance.amount",
      ...anomaly!,
    };
    expect(Object.keys(row)).toEqual(columns);
  });
});

describe("moneyScale", () => {
  const perCurrency = {
    scale: 6,
    scale_kind: "per-currency" as const,
    currency_field: "currency",
  };

  it("reads a missing currency as THB", () => {
    expect(moneyScale(perCurrency, null)).toBe(2);
  });

  it("uses the asset scale of a known currency", () => {
    expect(moneyScale(perCurrency, "THB")).toBe(2);
    expect(moneyScale(perCurrency, "USDT")).toBe(6);
    expect(moneyScale(perCurrency, "USD")).toBe(6);
    expect(moneyScale(perCurrency, "cUSD")).toBe(6);
  });

  it("falls back to the contract scale for an unknown currency", () => {
    expect(moneyScale({ ...perCurrency, scale: 4 }, "XYZ")).toBe(4);
    expect(moneyScale({ ...perCurrency, scale: 4 }, "thb")).toBe(4);
    expect(moneyScale({ ...perCurrency, scale: 4 }, "toString")).toBe(4);
    expect(moneyScale({ ...perCurrency, scale: 4 }, "__proto__")).toBe(4);
  });

  it("uses the contract scale for fixed and on-chain money", () => {
    expect(moneyScale({ scale: 2, scale_kind: "fixed" }, null)).toBe(2);
    expect(moneyScale({ scale: 2, scale_kind: "fixed" }, "USDT")).toBe(2);
    expect(moneyScale({ scale: 0, scale_kind: "on-chain" }, "THB")).toBe(0);
  });
});

describe("moneyDouble", () => {
  it("passes an exact value with its shortest decimal and no anomaly", () => {
    expect(moneyDouble(12.34, 2)).toEqual({
      text: "12.34",
      kind: "finite",
      anomaly: null,
    });
    expect(moneyDouble(1e21, 0)).toEqual({
      text: "1000000000000000000000",
      kind: "finite",
      anomaly: null,
    });
  });

  it("reports -0 as neg_zero with text '0' and no anomaly", () => {
    expect(moneyDouble(-0, 2)).toEqual({
      text: "0",
      kind: "neg_zero",
      anomaly: null,
    });
  });

  it("registers 0.1 + 0.2 at THB 2", () => {
    expect(moneyDouble(0.1 + 0.2, 2)).toEqual({
      text: "0.30000000000000004",
      kind: "finite",
      anomaly: {
        f8_bits: signedBits(0.1 + 0.2),
        shortest_decimal: "0.30000000000000004",
        proposed_minor: "30",
        residue_class: "le_1e_7",
      },
    });
  });

  it.each([
    ["NaN", Number.NaN, "nan"],
    ["+Infinity", Number.POSITIVE_INFINITY, "pos_inf"],
    ["-Infinity", Number.NEGATIVE_INFINITY, "neg_inf"],
  ] as const)(
    "registers %s with no decimal and no residue class",
    (_, value, kind) => {
      expect(moneyDouble(value, 2)).toEqual({
        text: null,
        kind,
        anomaly: {
          f8_bits: signedBits(value),
          shortest_decimal: null,
          proposed_minor: null,
          residue_class: null,
        },
      });
    },
  );

  it("keeps a NaN payload when given the raw bits", () => {
    const bits = 0xfff8000000000001n;
    const { anomaly } = moneyDouble(bits, 2);
    expect(anomaly?.f8_bits).toBe(BigInt.asIntN(64, bits));
    expect(anomaly?.f8_bits).toBeLessThan(0n);
  });

  it("stores f8_bits signed, as the bigint column needs", () => {
    const { anomaly } = moneyDouble(-0.001, 2);
    expect(anomaly?.f8_bits).toBe(signedBits(-0.001));
    expect(anomaly?.f8_bits).toBeLessThan(0n);
  });

  it.each([
    [1.006, 2, "101"],
    [-1.006, 2, "-101"],
    [1.004, 2, "100"],
    [0.004, 2, "0"],
    [-0.004, 2, "0"],
    [1.0000004, 6, "1000000"],
    [0.5, 0, "0"],
    [1.5, 0, "1"],
    [-2.5, 0, "-2"],
    [0.125, 2, "12"],
    [-0.125, 2, "-12"],
    [0.135, 2, "13"],
  ])(
    "proposes the nearest minor unit for %s at %s, ties as classifyAtScale (%s)",
    (value, scale, minor) => {
      expect(moneyDouble(value, scale).anomaly?.proposed_minor).toBe(minor);
    },
  );

  it("refuses a non-number and a bad scale", () => {
    expect(() => moneyDouble("1" as unknown as number, 2)).toThrow(TypeError);
    expect(() => moneyDouble(1, -1)).toThrow(RangeError);
    expect(() => moneyDouble(1, 1.5)).toThrow(RangeError);
  });
});

describe("seeded property run", () => {
  const SEED = 0x6d6f6e79; // "mony", the money package's own seed
  const SAMPLES = 60_000;
  const SCALES = [0, 2, 6] as const;

  /** |text * 10^scale - minor| as plain decimal text, exact, via BigInt. */
  function distance(text: string, scale: number, minor: string): string {
    const negative = text.startsWith("-");
    const digits = negative ? text.slice(1) : text;
    const [whole, fraction = ""] = digits.split(".");
    const places = Math.max(fraction.length, scale);
    const scaled =
      BigInt(whole! + fraction.padEnd(places, "0")) * (negative ? -1n : 1n);
    const target = BigInt(minor) * 10n ** BigInt(places - scale);
    const diff = scaled > target ? scaled - target : target - scaled;
    if (diff === 0n) return "0";
    const residue = places - scale;
    const padded = diff.toString().padStart(residue + 1, "0");
    const int = padded.slice(0, padded.length - residue);
    const frac = padded.slice(padded.length - residue).replace(/0+$/, "");
    return frac === "" ? int : `${int}.${frac}`;
  }

  // 60 000 seeded doubles take about 3 s, and more under machine load; like the
  // property specs, the run carries its own timeout instead of vitest's 5 s.
  it(`agrees with classifyAtScale and round-trips bit-exact over ${SAMPLES} doubles (seed ${SEED})`, () => {
    const next = createDoubleSampler(SEED);
    let anomalies = 0;
    let exact = 0;
    for (let i = 0; i < SAMPLES; i += 1) {
      const value = next();
      const scale = SCALES[i % SCALES.length]!;
      const label = `sample ${i} of seed ${SEED}`;
      const out = moneyDouble(value, scale);
      const check = classifyAtScale(value, scale);
      const shortest = toShortestDecimal(value);
      expect(out.kind, label).toBe(shortest.kind);
      expect(out.text, label).toBe(shortest.text);
      if (check.exact) {
        exact += 1;
        expect(out.anomaly, label).toBeNull();
      } else {
        anomalies += 1;
        const anomaly = out.anomaly!;
        expect(anomaly.f8_bits, label).toBe(BigInt.asIntN(64, shortest.bits));
        expect(
          sameBits(bitsToF64(BigInt.asUintN(64, anomaly.f8_bits)), value),
          label,
        ).toBe(true);
        expect(anomaly.shortest_decimal, label).toBe(shortest.text);
        expect(anomaly.residue_class, label).toBe(check.residueClass);
        if (shortest.text === null) {
          expect(anomaly.proposed_minor, label).toBeNull();
        } else {
          // The proposal sits exactly the classifier's residue away.
          expect(
            distance(shortest.text, scale, anomaly.proposed_minor!),
            label,
          ).toBe(check.residueMinor);
        }
      }
      if (out.kind === "finite") {
        expect(sameBits(decimalToDouble(out.text!), value), label).toBe(true);
      }
    }
    expect(exact).toBeGreaterThan(SAMPLES / 20);
    expect(anomalies).toBeGreaterThan(SAMPLES / 20);
  }, Math.max(60_000, SAMPLES / 10));
});
