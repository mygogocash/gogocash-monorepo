import { describe, expect, it } from "vitest";

import {
  decimalToDouble,
  numericTextToFloat8Model,
  toShortestDecimal,
  type F64Kind,
} from "../src/index";
import { createDoubleSampler, sameBits } from "./support/prng";

/**
 * The job-1 proof: for every sampled double, decimal -> double returns the
 * identical 64-bit pattern, and -0, NaN and both infinities are reported as
 * their own kinds instead of being folded into a finite decimal.
 *
 * 10^7 is the issue's budget and the default. MONEY_PROPERTY_SAMPLES lowers it
 * for a quick local loop only; the coverage test below refuses a default below
 * 10^7, and CI and pre-push never set the variable.
 */
const REQUIRED_SAMPLES = 10_000_000;
const override = process.env.MONEY_PROPERTY_SAMPLES;
const SAMPLES = override === undefined ? REQUIRED_SAMPLES : Number(override);
const CHUNKS = 10;
const SEED = 0x6d6f6e79; // "mony"
const CHUNK_TIMEOUT_MS = 120_000;
const MAX_REPORTED_FAILURES = 5;

const CANONICAL = /^-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/;

const counts: Record<F64Kind | "subnormal", number> = {
  finite: 0,
  subnormal: 0,
  neg_zero: 0,
  nan: 0,
  pos_inf: 0,
  neg_inf: 0,
};
let checked = 0;
let elapsedMs = 0;

function significantDigits(text: string): number {
  return text
    .replace(/^-/, "")
    .replace(".", "")
    .replace(/^0+/, "")
    .replace(/0+$/, "").length;
}

function describeFailure(value: number, reason: string): string {
  const bits = toShortestDecimal(value).bits.toString(16).padStart(16, "0");
  return `0x${bits}: ${reason}`;
}

function checkOne(value: number, failures: string[]): void {
  const decimal = toShortestDecimal(value);
  counts[decimal.kind] += 1;
  if (decimal.kind === "finite") {
    const text = decimal.text ?? "";
    if (value !== 0 && Math.abs(value) < 2.2250738585072014e-308) {
      counts.subnormal += 1;
    }
    if (!CANONICAL.test(text) || text === "-0") {
      failures.push(describeFailure(value, `non-canonical text ${text}`));
    } else if (!sameBits(decimalToDouble(text), value)) {
      failures.push(
        describeFailure(value, `decimalToDouble(${text}) changed the bits`),
      );
    } else if (!sameBits(numericTextToFloat8Model(text), value)) {
      failures.push(
        describeFailure(value, `numeric->float8 model changed the bits`),
      );
    } else {
      // Shortest: the correctly rounded decimal one digit shorter must land on
      // a different double, or the text carried a digit it did not need.
      const digits = significantDigits(text);
      if (
        digits > 1 &&
        sameBits(Number(value.toPrecision(digits - 1)), value)
      ) {
        failures.push(
          describeFailure(value, `${text} is not the shortest round trip`),
        );
      }
    }
  } else if (decimal.kind === "neg_zero") {
    // PG numeric has no -0: the column holds 0 and the kind carries the sign.
    if (decimal.text !== "0" || !Object.is(value, -0)) {
      failures.push(describeFailure(value, "neg_zero must map to text 0"));
    }
  } else if (decimal.text !== null) {
    failures.push(
      describeFailure(value, `${decimal.kind} must have no decimal text`),
    );
  }
}

describe("shortest round-trip decimal <-> double (property)", () => {
  const chunkSizes = Array.from(
    { length: CHUNKS },
    (_, i) => Math.floor(SAMPLES / CHUNKS) + (i < SAMPLES % CHUNKS ? 1 : 0),
  );

  it.each(
    chunkSizes.map((size, chunk) => ({
      size,
      chunk,
      label: `${chunk + 1}/${CHUNKS}`,
    })),
  )(
    "chunk $label: $size seeded doubles keep their bits",
    ({ size, chunk }) => {
      const next = createDoubleSampler(SEED + chunk);
      const failures: string[] = [];
      const started = performance.now();
      for (
        let i = 0;
        i < size && failures.length < MAX_REPORTED_FAILURES;
        i += 1
      ) {
        checkOne(next(), failures);
        checked += 1;
      }
      elapsedMs += performance.now() - started;
      expect(failures).toEqual([]);
    },
    CHUNK_TIMEOUT_MS,
  );

  it("covered the budget and reported every special kind", () => {
    const report = Object.entries(counts)
      .map(([kind, count]) => `${kind}=${count}`)
      .join(" ");
    console.log(
      `[money] ${checked} doubles in ${Math.round(elapsedMs)} ms` +
        ` (${((elapsedMs * 1000) / Math.max(checked, 1)).toFixed(2)} us each): ${report}`,
    );
    expect(checked).toBe(SAMPLES);
    if (override === undefined) {
      expect(checked).toBeGreaterThanOrEqual(REQUIRED_SAMPLES);
    }
    expect(counts.neg_zero).toBeGreaterThan(0);
    expect(counts.nan).toBeGreaterThan(0);
    expect(counts.pos_inf).toBeGreaterThan(0);
    expect(counts.neg_inf).toBeGreaterThan(0);
    expect(counts.subnormal).toBeGreaterThan(0);
  });
});
