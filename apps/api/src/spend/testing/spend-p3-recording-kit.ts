import { Types } from 'mongoose';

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
