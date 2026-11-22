import { Types } from 'mongoose';

import type { RecordedRequest } from 'src/test-support/recorded-response';

/** Frozen noon UTC; each step adds its numeric prefix in minutes. */
export const SPEND_P3_STEP_BASE = new Date('2026-11-15T05:00:00.000Z');

export function setStepClock(name: string, base = SPEND_P3_STEP_BASE): void {
  const number = Number.parseInt(name, 10);
  jest.setSystemTime(
    new Date(base.getTime() + (Number.isNaN(number) ? 0 : number) * 60_000),
  );
}

/** Wall time for seed rows when fake timers would hang the HTTP app under test. */
export function recordedAtForStep(
  name: string,
  base = SPEND_P3_STEP_BASE,
): Date {
  const number = Number.parseInt(name, 10);
  return new Date(
    base.getTime() + (Number.isNaN(number) ? 0 : number) * 60_000,
  );
}

/** Stable mint for ids the store generates during writes (#6468). */
export function pinSpendObjectIds(): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array | null;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([3, 1, 4, 1, 5]);
  objectId.index = 0;
}

/** Apply `vars` for one step; restore the prior `process.env` in `finally`. */
export async function withStepEnv<T>(
  vars: Record<string, string | undefined>,
  run: () => Promise<T>,
): Promise<T> {
  const saved = { ...process.env };
  try {
    for (const [key, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    process.env = saved;
  }
}

/** Caller identity for the request; reverted after the step. */
export async function asCallerSub<T>(
  caller: { sub: string },
  sub: string,
  run: () => Promise<T>,
): Promise<T> {
  const prior = caller.sub;
  caller.sub = sub;
  try {
    return await run();
  } finally {
    caller.sub = prior;
  }
}

export type SpendP3StepOptions = {
  sub?: string;
  seed?: () => Promise<void>;
  around?: (go: () => Promise<void>) => Promise<void>;
};

export type SpendP3RunStep = (
  name: string,
  req: RecordedRequest,
  opts?: SpendP3StepOptions,
) => Promise<void>;
