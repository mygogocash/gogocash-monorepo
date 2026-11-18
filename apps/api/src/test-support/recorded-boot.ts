/**
 * #6769 item 8: the recorded app's boot has a budget, and a boot that runs out
 * of it names the phase it was in.
 *
 * Why the name matters. The boot builds every collection and index of every
 * model the recorded modules register, on a database of its own. That is a
 * WiredTiger table each (11 to 16 ms on a Mac SSD, 0.6 ms on a RAM disk),
 * created one at a time inside one mongod: 3.7 to 4.4 s for the 100-model
 * offer and involve modules alone, about 25 s with six such boots on one
 * mongod and about 51 s with twelve. Past 60 s Jest used to say only
 * `Exceeded timeout of 60000 ms for a hook`, every test of the file failed,
 * and a mutation sweep counted that as a kill. A timeout that says
 * `recorded app boot timed out after 60s in phase "init"` is a busy machine,
 * never a recording that caught a mutant.
 *
 * The phases, in the order a boot passes through them:
 * - `module`: building the testing module, up to the connection (the phase a
 *   boot starts in);
 * - `connect`: the MongoDB connection and the replica-set selection;
 * - `module` again, from `connectionFactory`: the providers and the models,
 *   once the connection is up;
 * - `init`: `app.init()` (lifecycle hooks, routes);
 * - `bootstrap`: the methods `onApplicationBootstrap` starts without awaiting;
 * - `indexes`: every model's collection and indexes on the fresh database.
 */

/** Wall-clock budget of the whole boot. */
export const RECORDED_BOOT_BUDGET_MS = 60_000;

/**
 * Jest's own timer for the boot hook. It starts a moment before ours, so it
 * must be longer: ours is the one that names the phase.
 */
export const RECORDED_BOOT_HOOK_TIMEOUT_MS = RECORDED_BOOT_BUDGET_MS + 10_000;

/** One teardown step (a drop, a close) gets this long before the next one runs. */
export const RECORDED_TEARDOWN_STEP_MS = 10_000;

/** Jest's timer for the teardown hook: three steps and some room. */
export const RECORDED_TEARDOWN_HOOK_TIMEOUT_MS = 40_000;

export type RecordedBootPhase =
  'module' | 'connect' | 'init' | 'bootstrap' | 'indexes';

/**
 * What a sweep or a person greps for. The wording after it may change; this
 * start of the message may not (`recorded-boot.spec.ts` pins it).
 */
export const RECORDED_BOOT_TIMEOUT_PREFIX = 'recorded app boot timed out after';

/** The boot ran past its budget: it names the phase it was in. */
export class RecordedBootTimeout extends Error {
  constructor(
    readonly phase: string,
    readonly budgetMs: number,
    detail?: string,
  ) {
    super(
      `${RECORDED_BOOT_TIMEOUT_PREFIX} ${budgetMs / 1000}s in phase "${phase}"` +
        `${detail ? ` (${detail})` : ''}. ` +
        'Usually a busy machine, not a recording that failed: rerun the file ' +
        'quiet (HEAVY_QUIET=1). A boot that times out again on a quiet machine ' +
        'is stuck for real, not slow. A mutation sweep counts this as ' +
        'inconclusive, never as a kill.',
    );
    this.name = 'RecordedBootTimeout';
  }
}

/** Where the boot is, and how far through that phase, for the timeout message. */
export type BootProgress = {
  /** Enters a phase. `detail` is read only if the boot times out. */
  enter(phase: RecordedBootPhase, detail?: () => string): void;
  where(): { phase: string; detail?: string };
};

export function bootProgress(): BootProgress {
  let phase: string = 'module';
  let detail: (() => string) | undefined;
  return {
    enter: (next, nextDetail) => {
      phase = next;
      detail = nextDetail;
    },
    where: () => ({ phase, detail: detail?.() }),
  };
}

type Timers = {
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (timer: unknown) => void;
};

/**
 * The timers as they are when this file loads, which is before a spec fakes
 * any: a spec that fakes every timer later must not stop the budget firing.
 */
const REAL_TIMERS: Timers = {
  setTimeout: globalThis.setTimeout.bind(globalThis),
  clearTimeout: globalThis.clearTimeout.bind(
    globalThis,
  ) as Timers['clearTimeout'],
};

/**
 * Runs `work` against the budget. The work is not cancelled when the budget
 * runs out (a promise cannot be); the caller keeps its own handle on it to
 * clean up after it.
 */
export async function withBootBudget<T>(
  work: Promise<T>,
  budgetMs: number,
  progress: BootProgress,
  timers: Timers = REAL_TIMERS,
): Promise<T> {
  let timer: unknown;
  const stalled = new Promise<never>((_, reject) => {
    timer = timers.setTimeout(() => {
      const { phase, detail } = progress.where();
      reject(new RecordedBootTimeout(phase, budgetMs, detail));
    }, budgetMs);
  });
  try {
    return await Promise.race([work, stalled]);
  } finally {
    timers.clearTimeout(timer);
  }
}

/**
 * Waits for `work` for at most `ms`. True if it settled, in either way: a
 * failure of boot work is reported by the hook that ran it, not here.
 */
export async function settledWithin(
  work: Promise<unknown> | undefined,
  ms: number,
  timers: Timers = REAL_TIMERS,
): Promise<boolean> {
  if (!work) return true;
  let timer: unknown;
  const pending = new Promise<false>((resolve) => {
    timer = timers.setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([
      work.then(
        () => true,
        () => true,
      ),
      pending,
    ]);
  } finally {
    timers.clearTimeout(timer);
  }
}

/** What `tearDownRecordedApp` needs to know about the file's boot. */
export type RecordedTeardown = {
  /** The boot's own work, whether or not it ran out of time. */
  booting?: Promise<unknown>;
  /** What the boot had made when it stopped. */
  handles: {
    app?: { close(): Promise<unknown> };
    connection?: {
      /** 1 is connected: a command on any other connection waits to be sent. */
      readyState: number;
      dropDatabase(): Promise<unknown>;
      close(force?: boolean): Promise<unknown>;
      /** Mongoose's models by name. */
      models?: Record<
        string,
        { on(event: 'error', listener: () => void): unknown }
      >;
    };
  };
  /** True when the boot finished: only then can a step have replayed. */
  booted: boolean;
  /** Puts back what the boot changed in the process: mocks, the clock, the environment. */
  restore: () => void;
  unreplayed: () => string[];
  dir: string;
};

/**
 * The end of a file's recorded app: drop the database, close the app, put the
 * process back, then check every recording was replayed. Each step is
 * best effort and bounded, and the process is put back even when one throws,
 * so a boot that ran out of time leaves nothing running or changed for the
 * next file. No orphan check after a failed boot: its own error is the one to
 * read.
 */
export async function tearDownRecordedApp(
  teardown: RecordedTeardown,
  filter: () => string | undefined = jestRunFilter,
  timers: Timers = REAL_TIMERS,
): Promise<void> {
  const { booting, handles } = teardown;
  try {
    // A boot that ran out of time is still running: let it end, so that what
    // it made can be dropped and closed.
    await settledWithin(booting, RECORDED_TEARDOWN_STEP_MS, timers);
    // Index builds still running then fail once the database is dropped or
    // the connection closes. Mongoose may report each as an 'error' event on
    // its model, and an event nobody listens to would end the whole Jest
    // worker. That crash was seen once, with 18 boots on one mongod (#6769),
    // and has not been reproduced since, so the listener is a precaution.
    for (const model of Object.values(handles.connection?.models ?? {})) {
      model.on('error', () => undefined);
    }
    // A connection that never connected would hold the drop back for ten
    // seconds before failing it.
    await settledWithin(
      handles.connection?.readyState === 1
        ? handles.connection.dropDatabase()
        : undefined,
      RECORDED_TEARDOWN_STEP_MS,
      timers,
    );
    if (handles.app) await handles.app.close();
    else await handles.connection?.close(true).catch(() => undefined);
  } finally {
    teardown.restore();
  }
  if (teardown.booted) {
    checkEveryStepReplayed(teardown.unreplayed(), teardown.dir, filter());
  }
}

/** The part of Jest's own state a filtered run shows. */
export type JestRunState = {
  testNamePattern?: RegExp | null;
  hasFocusedTests?: boolean;
};

/**
 * Jest keeps its run state on the test global under a symbol it does not
 * export; it is the only place a test file can see `-t`, which Stryker's
 * per-test mode also sets. Undefined when Jest changes that (the check that
 * uses it then stays strict, which fails loudly instead of hiding).
 */
export function jestRunState(): JestRunState | undefined {
  const symbol = Object.getOwnPropertySymbols(globalThis).find(
    (candidate) => candidate.description === 'JEST_STATE_SYMBOL',
  );
  return symbol
    ? (globalThis as unknown as Record<symbol, JestRunState | undefined>)[
        symbol
      ]
    : undefined;
}

/**
 * How this Jest run was narrowed to some of its tests, or undefined if it was
 * not. `-t` always narrows (Stryker's per-test mode sets it too). A focused
 * test narrows only while `CI` is unset: on a desk it is someone running one
 * test, but in CI it is a commit that was never meant to land, and counting it
 * would let one `it.only` pass a file with one test (#6785 review, L2).
 */
export function jestRunFilter(
  state: JestRunState | undefined = jestRunState(),
): string | undefined {
  const parts: string[] = [];
  if (state?.testNamePattern) {
    parts.push(`-t "${state.testNamePattern.source}"`);
  }
  if (state?.hasFocusedTests && !process.env.CI) {
    parts.push('an .only test');
  }
  return parts.length > 0 ? parts.join(' and ') : undefined;
}

/**
 * The check that every recording in a folder was replayed. A run narrowed to
 * some tests (`jest -t`, Stryker's per-test mode, or a focused test while `CI`
 * is unset) cannot have replayed them all: it says so instead of failing, so
 * the tests it did run still count and the run does not become an error that
 * hides a mutant.
 */
export function checkEveryStepReplayed(
  orphans: string[],
  dir: string,
  filter: string | undefined,
  warn: (message: string) => void = console.warn,
): void {
  if (orphans.length === 0) return;
  if (filter) {
    warn(
      `recorded app: ${orphans.length} recording(s) in ${dir} were not replayed, and the check that every recording is replayed was skipped because this run is narrowed by ${filter}.`,
    );
    return;
  }
  throw new Error(
    `No step replayed ${orphans.join(', ')} in ${dir}. A step was dropped or renamed: restore it, or delete the file in the same change.`,
  );
}
