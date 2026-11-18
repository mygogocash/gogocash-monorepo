import {
  RECORDED_BOOT_BUDGET_MS,
  RECORDED_BOOT_HOOK_TIMEOUT_MS,
  RECORDED_BOOT_TIMEOUT_PREFIX,
  RECORDED_TEARDOWN_HOOK_TIMEOUT_MS,
  RECORDED_TEARDOWN_STEP_MS,
  RecordedBootTimeout,
  bootProgress,
  checkEveryStepReplayed,
  jestRunFilter,
  jestRunState,
  settledWithin,
  tearDownRecordedApp,
  withBootBudget,
  type RecordedBootPhase,
  type RecordedTeardown,
} from './recorded-boot';

/*
 * #6769 item 8: the recorded app's boot names the phase it ran out of time in,
 * and a file that was narrowed to some tests does not fail because the others
 * were not replayed. Nothing here needs MongoDB or waits in real time: the
 * timers are a clock the test moves by hand.
 */

/** A clock the test moves by hand. */
function manualClock() {
  const pending = new Map<number, { callback: () => void; ms: number }>();
  let next = 1;
  return {
    timers: {
      setTimeout: (callback: () => void, ms: number) => {
        const id = next++;
        pending.set(id, { callback, ms });
        return id;
      },
      clearTimeout: (timer: unknown) => {
        pending.delete(timer as number);
      },
    },
    /** The delays of the timers still waiting. */
    waiting: () => Array.from(pending.values(), (timer) => timer.ms),
    /** Runs every timer that is waiting, as if its time had come. */
    expire: () => {
      for (const [id, timer] of pending) {
        pending.delete(id);
        timer.callback();
      }
    },
  };
}

const never = () => new Promise<never>(() => undefined);

/** Lets every promise that can settle without a timer do so. */
const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

/*
 * Whether a focused test narrows a run depends on `CI`, which this run may or
 * may not have (the Depot runner can set it). A test that depends on it sets
 * or removes it itself; this puts the machine's own value back after every
 * test, so nothing here leaks into the next test or the next file.
 */
const ORIGINAL_CI = process.env.CI;
afterEach(() => {
  if (ORIGINAL_CI === undefined) delete process.env.CI;
  else process.env.CI = ORIGINAL_CI;
});

describe('the recorded app boot budget (#6769)', () => {
  it('names the phase the boot was in when the budget ran out', async () => {
    const clock = manualClock();
    const progress = bootProgress();
    progress.enter('connect');
    progress.enter('indexes', () => '37 of 112 models built');

    const boot = withBootBudget(
      never(),
      RECORDED_BOOT_BUDGET_MS,
      progress,
      clock.timers,
    );
    expect(clock.waiting()).toEqual([60_000]);
    clock.expire();

    await expect(boot).rejects.toThrow(
      'recorded app boot timed out after 60s in phase "indexes" (37 of 112 models built).',
    );
    await expect(boot).rejects.toBeInstanceOf(RecordedBootTimeout);
  });

  it.each<RecordedBootPhase>([
    'module',
    'connect',
    'init',
    'bootstrap',
    'indexes',
  ])('names %s when the boot stalls there', async (phase) => {
    const clock = manualClock();
    const progress = bootProgress();
    progress.enter('module');
    progress.enter(phase);

    const boot = withBootBudget(never(), 60_000, progress, clock.timers);
    clock.expire();

    await expect(boot).rejects.toThrow(`in phase "${phase}"`);
  });

  it('starts in the module phase and reads a detail only when it times out', async () => {
    const clock = manualClock();
    const progress = bootProgress();
    const detail = jest.fn(() => 'never read');
    progress.enter('indexes', detail);

    await expect(
      withBootBudget(Promise.resolve('app'), 60_000, progress, clock.timers),
    ).resolves.toBe('app');
    expect(detail).not.toHaveBeenCalled();

    const fresh = bootProgress();
    const stalled = withBootBudget(never(), 60_000, fresh, clock.timers);
    clock.expire();
    await expect(stalled).rejects.toThrow('in phase "module".');
  });

  it('lets a boot that finishes in time through and clears its timer', async () => {
    const clock = manualClock();

    await expect(
      withBootBudget(
        Promise.resolve('app'),
        60_000,
        bootProgress(),
        clock.timers,
      ),
    ).resolves.toBe('app');

    expect(clock.waiting()).toEqual([]);
  });

  it('keeps the error of a boot that fails before the budget, and clears its timer', async () => {
    const clock = manualClock();
    const failure = new Error('a provider threw');

    await expect(
      withBootBudget(
        Promise.reject(failure),
        60_000,
        bootProgress(),
        clock.timers,
      ),
    ).rejects.toBe(failure);

    expect(clock.waiting()).toEqual([]);
  });

  it('writes what a sweep and a person read from the message', async () => {
    const clock = manualClock();
    const boot = withBootBudget(never(), 45_000, bootProgress(), clock.timers);
    clock.expire();

    const error = (await boot.catch((caught: unknown) => caught)) as Error;

    expect(error.message.startsWith(RECORDED_BOOT_TIMEOUT_PREFIX)).toBe(true);
    expect(error.message).toMatch(
      /^recorded app boot timed out after \d+(\.\d+)?s in phase "[a-z]+"/,
    );
    expect(error.message).toContain('inconclusive, never as a kill');
    expect(error).toMatchObject({
      name: 'RecordedBootTimeout',
      phase: 'module',
      budgetMs: 45_000,
    });
  });

  it('tells a person that a boot which times out again on a quiet machine is stuck for real, not slow (#6785 review, L6)', async () => {
    const clock = manualClock();
    const boot = withBootBudget(never(), 60_000, bootProgress(), clock.timers);
    clock.expire();

    const error = (await boot.catch((caught: unknown) => caught)) as Error;

    expect(error.message).toContain('rerun the file quiet');
    expect(error.message).toContain(
      'times out again on a quiet machine is stuck for real, not slow',
    );
  });

  it("keeps Jest's own timers longer than ours, so the budget is the one that names the phase", () => {
    expect(RECORDED_BOOT_BUDGET_MS).toBe(60_000);
    expect(RECORDED_BOOT_HOOK_TIMEOUT_MS).toBeGreaterThan(
      RECORDED_BOOT_BUDGET_MS,
    );
    expect(RECORDED_TEARDOWN_HOOK_TIMEOUT_MS).toBeGreaterThan(
      3 * RECORDED_TEARDOWN_STEP_MS,
    );
  });

  it('still fires with the real timers when a spec fakes every timer', async () => {
    jest.useFakeTimers();
    try {
      const progress = bootProgress();
      progress.enter('init');
      await expect(withBootBudget(never(), 20, progress)).rejects.toThrow(
        'recorded app boot timed out after 0.02s in phase "init"',
      );
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('settledWithin (#6769)', () => {
  it('is true for work that is absent or already settled, in either way', async () => {
    const clock = manualClock();

    await expect(settledWithin(undefined, 10, clock.timers)).resolves.toBe(
      true,
    );
    await expect(
      settledWithin(Promise.resolve(), 10, clock.timers),
    ).resolves.toBe(true);
    await expect(
      settledWithin(Promise.reject(new Error('boot failed')), 10, clock.timers),
    ).resolves.toBe(true);
    expect(clock.waiting()).toEqual([]);
  });

  it('is false for work that is still pending when its time is up', async () => {
    const clock = manualClock();

    const waited = settledWithin(never(), 10_000, clock.timers);
    expect(clock.waiting()).toEqual([10_000]);
    clock.expire();

    await expect(waited).resolves.toBe(false);
  });
});

describe('jestRunFilter (#6769)', () => {
  it('is undefined for a run that is not narrowed', () => {
    expect(jestRunFilter(undefined)).toBeUndefined();
    expect(jestRunFilter({})).toBeUndefined();
    expect(
      jestRunFilter({ testNamePattern: null, hasFocusedTests: false }),
    ).toBeUndefined();
  });

  it('names the -t pattern, a focused test, or both, when CI is not set (a developer running one test)', () => {
    delete process.env.CI;

    expect(jestRunFilter({ testNamePattern: /step 05/i })).toBe('-t "step 05"');
    expect(jestRunFilter({ hasFocusedTests: true })).toBe('an .only test');
    expect(
      jestRunFilter({ testNamePattern: /step 05/i, hasFocusedTests: true }),
    ).toBe('-t "step 05" and an .only test');
  });

  it('does not count a focused test as narrowing the run in CI, so a committed .only cannot pass a recorded spec (#6785 review, L2)', () => {
    process.env.CI = '1';

    expect(jestRunFilter({ hasFocusedTests: true })).toBeUndefined();
  });

  it('still counts -t as narrowing the run in CI (Stryker runs one test at a time there), and names only the pattern when a test is also focused', () => {
    process.env.CI = 'true';

    expect(jestRunFilter({ testNamePattern: /step 05/i })).toBe('-t "step 05"');
    expect(
      jestRunFilter({ testNamePattern: /step 05/i, hasFocusedTests: true }),
    ).toBe('-t "step 05"');
  });

  it('reads the state Jest keeps on the test global (a Jest upgrade that moves it fails here, not in a sweep)', () => {
    const state = jestRunState();

    expect(state).toBeDefined();
    expect(state).toHaveProperty('testNamePattern');
    expect(state).toHaveProperty('hasFocusedTests');
  });
});

describe('checkEveryStepReplayed (#6769)', () => {
  it('passes when every recording was replayed', () => {
    const warn = jest.fn();

    expect(() =>
      checkEveryStepReplayed([], '/rec/x', undefined, warn),
    ).not.toThrow();
    expect(() =>
      checkEveryStepReplayed([], '/rec/x', '-t "a"', warn),
    ).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it('fails, naming the files, when a recording was not replayed in a whole run', () => {
    const warn = jest.fn();

    expect(() =>
      checkEveryStepReplayed(
        ['03-b.json', '07-c.json'],
        '/rec/x',
        undefined,
        warn,
      ),
    ).toThrow('No step replayed 03-b.json, 07-c.json in /rec/x.');
    expect(warn).not.toHaveBeenCalled();
  });

  it('skips the check and names the filter when the run was narrowed to some tests', () => {
    const warn = jest.fn();

    expect(() =>
      checkEveryStepReplayed(['03-b.json'], '/rec/x', '-t "03"', warn),
    ).not.toThrow();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('1 recording(s) in /rec/x');
    expect(warn.mock.calls[0][0]).toContain('-t "03"');
  });
});

describe('tearDownRecordedApp (#6769)', () => {
  function teardownOf(overrides: Partial<RecordedTeardown> = {}) {
    const order: string[] = [];
    const handles = {
      connection: {
        readyState: 1,
        dropDatabase: jest.fn(async () => {
          order.push('drop');
        }),
        close: jest.fn(async () => {
          order.push('connection.close');
        }),
        models: {} as Record<
          string,
          { on(event: 'error', listener: () => void): unknown }
        >,
      },
      app: {
        close: jest.fn(async () => {
          order.push('app.close');
        }),
      },
    };
    const teardown: RecordedTeardown = {
      handles,
      booted: true,
      restore: jest.fn(() => {
        order.push('restore');
      }),
      unreplayed: () => [],
      dir: '/rec/x',
      ...overrides,
    };
    return { order, handles, teardown };
  }

  afterEach(() => jest.restoreAllMocks());

  it('drops the database, closes the app, then puts the process back', async () => {
    const { order, teardown } = teardownOf();

    await tearDownRecordedApp(teardown, () => undefined, manualClock().timers);

    expect(order).toEqual(['drop', 'app.close', 'restore']);
  });

  it("silences the models' error events before it drops and closes", async () => {
    const { order, handles, teardown } = teardownOf();
    const listener = (name: string) => ({
      on: jest.fn((event: 'error') => {
        order.push(`${name}.on(${event})`);
      }),
    });
    handles.connection.models.Offer = listener('Offer');
    handles.connection.models.Brand = listener('Brand');

    await tearDownRecordedApp(teardown, () => undefined, manualClock().timers);

    expect(order).toEqual([
      'Offer.on(error)',
      'Brand.on(error)',
      'drop',
      'app.close',
      'restore',
    ]);
  });

  it('also silences a model the boot registered while teardown waited for it', async () => {
    let endBoot: () => void = () => undefined;
    const booting = new Promise<void>((resolve) => {
      endBoot = resolve;
    });
    const { order, handles, teardown } = teardownOf({ booting, booted: false });

    const done = tearDownRecordedApp(
      teardown,
      () => undefined,
      manualClock().timers,
    );
    await flush();
    const late = {
      on: jest.fn((event: 'error') => {
        order.push(`Late.on(${event})`);
      }),
    };
    handles.connection.models.Late = late;
    endBoot();
    await done;

    expect(late.on).toHaveBeenCalledWith('error', expect.any(Function));
    expect(order).toEqual(['Late.on(error)', 'drop', 'app.close', 'restore']);
  });

  it('puts the process back even when the app will not close', async () => {
    const { order, handles, teardown } = teardownOf();
    handles.app.close.mockRejectedValue(new Error('close failed'));

    await expect(
      tearDownRecordedApp(teardown, () => undefined, manualClock().timers),
    ).rejects.toThrow('close failed');

    expect(order).toEqual(['drop', 'restore']);
  });

  it('waits for a boot that ran out of time to end, then drops and closes what it made', async () => {
    const clock = manualClock();
    let endBoot: () => void = () => undefined;
    const booting = new Promise<void>((resolve) => {
      endBoot = resolve;
    });
    const { order, teardown } = teardownOf({ booting, booted: false });

    const done = tearDownRecordedApp(teardown, () => undefined, clock.timers);
    await flush();
    expect(order).toEqual([]);

    endBoot();
    await done;

    expect(order).toEqual(['drop', 'app.close', 'restore']);
  });

  it('does not wait for ever for a boot that never ends', async () => {
    const clock = manualClock();
    const { order, teardown } = teardownOf({ booting: never(), booted: false });

    const done = tearDownRecordedApp(teardown, () => undefined, clock.timers);
    await flush();
    expect(clock.waiting()).toEqual([RECORDED_TEARDOWN_STEP_MS]);
    clock.expire();
    await done;

    expect(order).toEqual(['drop', 'app.close', 'restore']);
  });

  it('closes the connection itself when the boot never made an app', async () => {
    const { order, handles, teardown } = teardownOf();
    delete (teardown.handles as { app?: unknown }).app;

    await tearDownRecordedApp(teardown, () => undefined, manualClock().timers);

    expect(order).toEqual(['drop', 'connection.close', 'restore']);
    expect(handles.connection.close).toHaveBeenCalledWith(true);
  });

  it('does not try to drop a database on a connection that never connected', async () => {
    const { order, handles, teardown } = teardownOf();
    delete (teardown.handles as { app?: unknown }).app;
    handles.connection.readyState = 0;

    await tearDownRecordedApp(teardown, () => undefined, manualClock().timers);

    expect(handles.connection.dropDatabase).not.toHaveBeenCalled();
    expect(order).toEqual(['connection.close', 'restore']);
  });

  it('closes the app after a drop that fails, and after one that hangs', async () => {
    const failing = teardownOf();
    failing.handles.connection.dropDatabase.mockRejectedValue(new Error('no'));
    await tearDownRecordedApp(
      failing.teardown,
      () => undefined,
      manualClock().timers,
    );
    expect(failing.order).toEqual(['app.close', 'restore']);

    const clock = manualClock();
    const hanging = teardownOf();
    hanging.handles.connection.dropDatabase.mockReturnValue(never());
    const done = tearDownRecordedApp(
      hanging.teardown,
      () => undefined,
      clock.timers,
    );
    await flush();
    clock.expire();
    await done;
    expect(hanging.order).toEqual(['app.close', 'restore']);
  });

  it('fails after the clean-up when a recording was not replayed in a whole run', async () => {
    const { order, teardown } = teardownOf({ unreplayed: () => ['03-b.json'] });

    await expect(
      tearDownRecordedApp(teardown, () => undefined, manualClock().timers),
    ).rejects.toThrow('No step replayed 03-b.json in /rec/x.');

    expect(order).toEqual(['drop', 'app.close', 'restore']);
  });

  it('checks no recordings after a boot that failed: its own error is the one to read', async () => {
    const { teardown } = teardownOf({
      booted: false,
      unreplayed: () => ['03-b.json'],
    });

    await expect(
      tearDownRecordedApp(teardown, () => undefined, manualClock().timers),
    ).resolves.toBeUndefined();
  });

  it('skips the recordings check and says why when the run was narrowed to some tests', async () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const { teardown } = teardownOf({ unreplayed: () => ['03-b.json'] });

    await expect(
      tearDownRecordedApp(teardown, () => '-t "03"', manualClock().timers),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('-t "03"');
  });

  it('fails a run that has a focused test in CI, after the clean-up, naming the recordings no test replayed (#6785 review, L2)', async () => {
    process.env.CI = '1';
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const { order, teardown } = teardownOf({ unreplayed: () => ['03-b.json'] });

    await expect(
      tearDownRecordedApp(
        teardown,
        () => jestRunFilter({ hasFocusedTests: true }),
        manualClock().timers,
      ),
    ).rejects.toThrow('No step replayed 03-b.json in /rec/x.');

    expect(order).toEqual(['drop', 'app.close', 'restore']);
    expect(warn).not.toHaveBeenCalled();
  });

  it('only warns about a run that has a focused test when CI is not set', async () => {
    delete process.env.CI;
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const { teardown } = teardownOf({ unreplayed: () => ['03-b.json'] });

    await expect(
      tearDownRecordedApp(
        teardown,
        () => jestRunFilter({ hasFocusedTests: true }),
        manualClock().timers,
      ),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('an .only test');
  });
});
