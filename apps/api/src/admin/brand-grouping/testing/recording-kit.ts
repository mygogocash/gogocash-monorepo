import type { Row } from './recorded-effects';

/**
 * Small pieces the brand grouping, brand join and brand pages recorded specs
 * share (#6402 Part 35): another caller for one step, a clock that depends on
 * the step's own number, a store failure of the nth call of a model method, a
 * competitor that writes at the seam between a read and the write, and a
 * `Promise` wrapper that runs a step with such a hook installed. Test-only.
 */
export type Around = (go: () => Promise<void>) => Promise<void>;

/** The caller changes for `run`: the change is undone after, even on a throw. */
export async function asCaller<T>(
  caller: Row,
  change: Row,
  run: () => Promise<T>,
): Promise<T> {
  const saved = { ...caller };
  Object.assign(caller, change);
  try {
    return await run();
  } finally {
    for (const key of Object.keys(caller)) delete caller[key];
    Object.assign(caller, saved);
  }
}

/**
 * A step's clock is `base` plus its own number in minutes (the digits its name
 * starts with), so it is the same whatever ran before it: a run narrowed to
 * one step replays it unchanged.
 */
export function setStepClock(name: string, base: Date): void {
  const number = Number.parseInt(name, 10);
  jest.setSystemTime(
    new Date(base.getTime() + (Number.isNaN(number) ? 0 : number) * 60_000),
  );
}

type Method = (...args: unknown[]) => unknown;

/**
 * The listed calls (1 is the first) of `target[method]` fail with a store
 * error; every other call runs. With `before`, the failing call first waits
 * for it (a competitor writing between two writes of the unit). The error is
 * thrown, not returned: a caller that chains `.lean()` on the answer gets the
 * failure of the call, not a missing method.
 */
export function failCalls(
  target: object,
  method: string,
  failing: number[],
  before?: () => Promise<void>,
): jest.SpyInstance {
  const record = target as Record<string, Method>;
  const original = record[method];
  let calls = 0;
  return jest.spyOn(record, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    calls += 1;
    if (!failing.includes(calls)) return original.apply(this, args);
    if (!before) throw new Error('mongo down');
    return before().then(() => {
      throw new Error('mongo down');
    });
  });
}

/**
 * Like `failCalls`, but the failure comes back as a rejected promise, as a
 * store's does, and not as a throw at the call. Code that chains `.catch()` on
 * the answer meets it; a throw at the call would go past that chain, so a
 * mutant that swallows the store error there would pass every step (#6812).
 */
export function rejectCalls(
  target: object,
  method: string,
  failing: number[],
): jest.SpyInstance {
  return failCalls(target, method, failing, async () => undefined);
}

/**
 * After the `nth` call (1 is the first) of `target[method]` has answered,
 * `after` runs once. The answer is awaited, so use it on a call the code under
 * record awaits as it is, not one it chains (`.lean()`, `.exec()`) first.
 */
export function afterCall(
  target: object,
  method: string,
  after: () => Promise<void>,
  nth = 1,
): jest.SpyInstance {
  const record = target as Record<string, Method>;
  const original = record[method];
  let calls = 0;
  return jest.spyOn(record, method).mockImplementation(async function (
    this: unknown,
    ...args: unknown[]
  ) {
    const result = await original.apply(this, args);
    calls += 1;
    if (calls === nth) await after();
    return result;
  });
}

/**
 * Runs `competitor` once, right before the first call of `target[method]`:
 * the seam between what a route read and what it writes. The competitor's own
 * commands and row changes belong to the step, as they would in production.
 */
export async function atTheSeam(
  target: object,
  method: string,
  competitor: () => Promise<unknown>,
  go: () => Promise<void>,
): Promise<void> {
  const record = target as Record<string, Method>;
  const original = record[method];
  let fired = false;
  const spy = jest.spyOn(record, method).mockImplementation(async function (
    this: unknown,
    ...args: unknown[]
  ) {
    if (!fired) {
      fired = true;
      await competitor();
    }
    return original.apply(this, args);
  });
  try {
    await go();
  } finally {
    spy.mockRestore();
  }
}

/** Runs `go` with each spy installed, and removes them after. */
export const failing =
  (...spies: Array<() => jest.SpyInstance>): Around =>
  async (go) => {
    const installed = spies.map((spy) => spy());
    try {
      await go();
    } finally {
      for (const spy of installed) spy.mockRestore();
    }
  };
