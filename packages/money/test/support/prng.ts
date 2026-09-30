/**
 * Seeded, dependency-free double generator and bit compare for the property
 * tests. Kept separate from the specs so money job 2 (bit-for-bit parity with
 * the Nest rounding sites) can reuse the same generator and budget.
 *
 * mulberry32 is the PRNG the API's money-precision audit spec uses
 * (apps/api/src/audit/money-precision-audit.spec.ts); here it returns the raw
 * 32-bit word so two draws make one 64-bit pattern.
 */

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

// Word views over one double. The index of the high word depends on the
// platform byte order, so it is probed rather than assumed.
const f64 = new Float64Array(2);
const u32 = new Uint32Array(f64.buffer);
f64[0] = 1;
const HI = u32[1] === 0x3ff00000 ? 1 : 0;
const LO = 1 - HI;

function fromWords(hi: number, lo: number): number {
  u32[HI] = hi;
  u32[LO] = lo;
  return f64[0];
}

/** Same 64-bit pattern. Unlike `===` it tells -0 from 0 and compares NaN payloads. */
export function sameBits(a: number, b: number): boolean {
  f64[0] = a;
  f64[1] = b;
  return u32[0] === u32[2] && u32[1] === u32[3];
}

/** The value `steps` ULPs away along the bit pattern (sign-magnitude order). */
function stepUlps(value: number, steps: number): number {
  f64[0] = value;
  let hi = u32[HI];
  let lo = u32[LO] + steps;
  if (lo > 0xffffffff) {
    lo -= 0x100000000;
    hi += 1;
  } else if (lo < 0) {
    lo += 0x100000000;
    hi -= 1;
  }
  return fromWords(hi >>> 0, lo >>> 0);
}

const POW10 = Array.from({ length: 23 }, (_, i) => 10 ** i);

/**
 * Values the money columns are known to hold or to break on. Sampled at a low
 * rate so every chunk reports -0, NaN and both infinities explicitly.
 */
const EDGES: readonly number[] = [
  0,
  -0,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  Number.MIN_VALUE,
  -Number.MIN_VALUE,
  Number.MAX_VALUE,
  -Number.MAX_VALUE,
  2.2250738585072014e-308, // smallest normal
  2.225073858507201e-308, // largest subnormal
  0.1 + 0.2,
  19.999999999,
  1.2345675,
  2 ** 53 - 1,
  2 ** 53,
  2 ** 53 + 2,
  1e21,
  1e-7,
  1e-6,
  0.01,
  0.005,
  1.005,
  5e7 * 0.07,
];

/**
 * A mix that exercises every exponent and the shapes money actually takes:
 * uniform 64-bit patterns (subnormals, NaNs, both signs), k / 10^s money
 * values for s in {0, 2, 6}, IEEE sums of two of them (the drift that $inc
 * leaves behind), a few ULPs either side of those, and the fixed edges.
 */
export function createDoubleSampler(seed: number): () => number {
  const next = mulberry32(seed);
  const scales = [0, 2, 2, 6, 6, 1, 3, 8];
  const money = (): number => {
    const digits = next() % 16;
    // 53 random bits in [0, 1).
    const magnitude = (next() * 0x200000 + (next() >>> 11)) / 2 ** 53;
    const minor = Math.floor(magnitude * POW10[digits]);
    const value = minor / POW10[scales[next() % scales.length]];
    return next() & 1 ? -value : value;
  };
  return () => {
    const pick = next() % 64;
    if (pick === 0) return EDGES[next() % EDGES.length];
    if (pick < 24) return fromWords(next(), next());
    if (pick < 44) return money();
    if (pick < 54) return money() + money();
    const around =
      next() & 1
        ? money()
        : POW10[next() % POW10.length] * (next() & 1 ? 1 : -1);
    return stepUlps(around, (next() % 7) - 3);
  };
}
