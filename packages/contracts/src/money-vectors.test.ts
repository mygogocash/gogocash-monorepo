import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { cutMoneyToMicro, cutMoneyToMinor } from "./money-cut.ts";
import { toMinorUnits, toSatang } from "./money.ts";

/**
 * The money rule of the database move, as vectors (#6350, plan on #2137).
 *
 * `docs/migration/money-rule.md` states the rule in words. This file holds
 * what it means in numbers, so that the calculation on MongoDB and the one on
 * Postgres can both be run against the same list. The rule is not signed
 * until the founder signs it (D11); until then these vectors record what
 * today's helpers do.
 *
 * A vector that a helper answers differently stays in the file, under
 * `differs`, with the reason. The test fails when a helper starts to differ
 * without an entry, and when an entry no longer matches what the helper does.
 *
 * Limit: an input must print the way JavaScript prints it, and the pure cut
 * here reads plain digits, so an amount that prints in exponent form (1e+21)
 * cannot be a vector.
 */

type Differs = { helper: string; got: string; reason: string };
type Vector = {
  input: string;
  from?: string;
  minor: number;
  pureCut?: number;
  differs?: Differs[];
};
type Group = { name: string; scale: 0 | 2 | 6; what: string; vectors: Vector[] };

const file = JSON.parse(
  readFileSync(new URL("./money-vectors.json", import.meta.url), "utf8"),
) as { groups: Group[] };

/** A cut of the printed digits at a scale, with exact integers and no guard. */
function pureCut(input: string, scale: number): number {
  const negative = input.startsWith("-");
  const [whole, fraction = ""] = input.replace("-", "").split(".");
  const digits = Number(BigInt(whole + fraction.padEnd(scale, "0").slice(0, scale)));
  return negative && digits !== 0 ? -digits : digits;
}

/** What a helper answers, as text: its number, "-0", or "throws". */
function answer(run: () => number): string {
  try {
    const value = run();
    return Object.is(value, -0) ? "-0" : String(value);
  } catch {
    return "throws";
  }
}

const REQUIRED_GROUPS = [
  "plain amounts",
  "cut toward zero, positive",
  "cut toward zero, negative",
  "binary dust below a satang",
  "binary dust just under a satang (the guard)",
  "negative zero",
  "above 68 million",
  "2 decimals: dust on an amount from 10 million (today's cut loses a satang)",
  "the largest exact amounts",
  "USD and dollar tokens, 6 decimals",
  "6 decimals: binary dust just under a millionth (the guard)",
  "6 decimals from 8.4 million: today's cut is wrong",
  "6 decimals: dust on an amount from 4 million (today's cut loses a millionth)",
  "6 decimals: a real fraction that today's guard carries",
  "points",
];

describe("money rule vectors", () => {
  it("has every group of the rule, each with at least three vectors", () => {
    const names = file.groups.map((g) => g.name);
    for (const name of REQUIRED_GROUPS) assert.ok(names.includes(name), name);
    for (const group of file.groups) {
      assert.ok(group.vectors.length >= 3, `${group.name}: fewer than three`);
      assert.match(group.what, /\S/);
    }
  });

  it("every input is the decimal its number prints as", () => {
    // The move copies each stored number as the decimal it prints as. A
    // vector written any other way would test a number nobody stores.
    for (const group of file.groups) {
      for (const vector of group.vectors) {
        assert.equal(String(Number(vector.input)), vector.input, vector.input);
      }
    }
  });

  for (const group of file.groups) {
    describe(group.name, () => {
      for (const vector of group.vectors) {
        it(`${vector.input} is ${vector.minor}`, () => {
          const amount = Number(vector.input);
          if (group.scale === 0) {
            // Points are whole. No helper cuts them.
            assert.ok(Number.isInteger(amount));
            assert.ok(Object.is(amount, vector.minor));
            return;
          }
          // Where the guard decides, the vector must say what a pure cut gives.
          const pure = pureCut(vector.input, group.scale);
          assert.equal(vector.pureCut ?? vector.minor, pure, "pure cut");
          assert.equal(
            vector.pureCut !== undefined,
            pure !== vector.minor,
            "pureCut is listed exactly when it differs from the rule",
          );

          // Every helper is run. One that answers differently from the rule
          // must be listed on the vector, and only there. `answer` compares as
          // text, so a negative zero ("-0") is caught.
          const helpers: [string, () => number][] =
            group.scale === 2
              ? [
                  ["cutMoneyToMinor", () => cutMoneyToMinor(amount)],
                  ["toSatang", () => toSatang(amount)],
                  ["toMinorUnits", () => toMinorUnits(amount, "THB")],
                ]
              : [
                  ["cutMoneyToMicro", () => cutMoneyToMicro(amount)],
                  ["toMinorUnits", () => toMinorUnits(amount, "USD", 6)],
                ];
          const differing = helpers
            .map(([helper, run]) => ({ helper, got: answer(run) }))
            .filter(({ got }) => got !== String(vector.minor));
          assert.deepEqual(
            (vector.differs ?? []).map(({ helper, got }) => ({ helper, got })),
            differing,
          );
          for (const entry of vector.differs ?? []) {
            assert.match(entry.reason, /\S/, `${entry.helper} needs a reason`);
          }
        });
      }
    });
  }

  // A rounding helper differs by design. A cut helper that differs is a
  // defect in today's code, or (the last one) the open 6-decimal guard. This
  // list is the whole of it: a new one fails here, and so does a fix that is
  // not followed by removing the entry.
  it("the cut helpers differ from the vectors on exactly these inputs", () => {
    const broken = file.groups
      .flatMap((g) => g.vectors)
      .filter((v) => (v.differs ?? []).some((d) => d.helper.startsWith("cut")))
      .map((v) => v.input);
    assert.deepEqual(broken, [
      "93644648.33999999",
      "217478857.10999998",
      "46152707219.149994",
      "8388678.376786",
      "8392961.280419",
      "70032890.595123",
      "8389270.50349",
      "47313052.824279994",
      "185015381.86667398",
      "0.0000019996",
    ]);
  });

  it("the guard cases are listed, so the rule cannot hide them", () => {
    const guarded = file.groups
      .flatMap((g) => g.vectors)
      .filter((v) => v.pureCut !== undefined)
      .map((v) => v.input);
    assert.deepEqual(guarded, [
      "6.369999999999999",
      "0.07999999999999999",
      "0.009999995",
      "93644648.33999999",
      "217478857.10999998",
      "46152707219.149994",
      "0.33499999999999996",
      "7922.128823999999",
      "4096.014507999999",
      "2702972.3413339998",
      "47313052.824279994",
      "185015381.86667398",
    ]);
  });
});
