// Seeded, dependency-free randomness for the D2 property specs (no
// fast-check). mulberry32, as packages/money/test/support/prng.ts and the
// API's money-precision audit use.
//
// D2_PROPERTY_SEED picks the run's seed and D2_PROPERTY_CASES its case count
// (default 20000 per spec; the acceptance receipt runs 100000). Every case has
// its own seed derived from the run seed and the case index, so a failure is
// replayed from the two numbers printed with it.

export interface Rng {
  /** A uniform 32-bit unsigned integer. */
  u32(): number;
  /** A uniform integer in [min, max]. */
  int(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  chance(probability: number): boolean;
  bytes(length: number): Uint8Array;
}

export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  const u32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  const int = (min: number, max: number): number => {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
      throw new RangeError("int: bounds must be integers with min <= max");
    }
    return min + Math.floor((u32() / 2 ** 32) * (max - min + 1));
  };
  return {
    u32,
    int,
    pick: <T>(items: readonly T[]): T => {
      if (items.length === 0) throw new RangeError("pick: no items");
      return items[int(0, items.length - 1)]!;
    },
    chance: (probability: number) => u32() / 2 ** 32 < probability,
    bytes: (length: number) => Uint8Array.from({ length }, () => u32() & 0xff),
  };
}

const DEFAULT_SEED = 0x3025;
// The default runs in every pre-push and CI job that touches packages/, so it
// stays at 2 000 cases a spec (seconds, even on a loaded laptop). The deep run
// is the same seed at D2_PROPERTY_CASES=20000; run it before a D2 release and
// whenever the codec changes shape.
const DEFAULT_CASES = 2_000;

function envInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
  return value;
}

export const propertySeed = (): number =>
  envInteger("D2_PROPERTY_SEED", DEFAULT_SEED) >>> 0;

export const propertyCases = (): number =>
  envInteger("D2_PROPERTY_CASES", DEFAULT_CASES);

/** The seed of case `index` of a run: replays one case on its own. */
const caseSeed = (seed: number, index: number): number =>
  (seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;

/**
 * Runs `cases` cases, each with its own seeded Rng. On the first failure it
 * prints the run seed and the case index, then fails with them prefixed to
 * the original message (generated values are synthetic).
 */
export function forEachCase(
  label: string,
  cases: number,
  seed: number,
  run: (rng: Rng, index: number) => void,
): void {
  for (let index = 0; index < cases; index += 1) {
    try {
      run(createRng(caseSeed(seed, index)), index);
    } catch (error) {
      const where = `${label}: D2_PROPERTY_SEED=${seed} case ${index}`;
      console.error(`${where} failed`);
      const message = error instanceof Error ? error.message : "failed";
      throw new Error(`${where}: ${message.slice(0, 4000)}`);
    }
  }
}
