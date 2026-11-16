import {
  DRAIN_DEFAULT_MAX,
  DRAIN_EXIT,
  DRAIN_MAX_CLAIMS,
  DRAIN_USAGE,
  isProviderApiHost,
  parseDrainArgs,
  runDrainCommand,
  type DrainDeps,
  type DrainOptions,
} from './posthog-deletion-drain.command';
import type { PosthogPersonDeletionSummary } from './posthog-person-deletion.port';
import {
  resolvePostHogApiHost,
  type PosthogDeletionClaimResult,
} from './posthog-person-deletion.service';

/*
 * #6645 step 4b: the operator command's logic, run on fakes with no process.
 * The fake port records every call, so "a dry run writes nothing" is checked
 * against the calls and not against the output.
 */

const NOW = new Date('2026-11-17T03:00:00.000Z');

// The service reads POSTHOG_HOST from the process; every case sets it itself.
const SAVED_HOST = process.env.POSTHOG_HOST;
beforeEach(() => {
  delete process.env.POSTHOG_HOST;
});
afterAll(() => {
  if (SAVED_HOST === undefined) delete process.env.POSTHOG_HOST;
  else process.env.POSTHOG_HOST = SAVED_HOST;
});
const TARGET = { hosts: ['mongo-a:27017', 'mongo-b:27017'], database: 'prod' };
const CONFIRM = 'mongo-a:27017,mongo-b:27017/prod';
const KEY = 'phx_LEAKTEST_0123456789';
const MEMBER_ID = '0123456789abcdef01234567';
const PERSON_UUID = '123e4567-e89b-42d3-a456-426614174000';

const SUMMARY: PosthogPersonDeletionSummary = {
  waiting: {
    count: 19,
    oldestRequestedAt: new Date('2026-10-17T03:00:00.000Z'),
    olderThan14Days: 12,
    withErrors: 2,
    asked: 4,
    notAsked: 15,
    withoutRequestedAt: 1,
  },
  closed: {
    proven: 90,
    noPersonFound: 3,
    personAbsentEventsUnverified: 2,
    unchecked: 1,
  },
  failed: 3,
  other: 0,
};

type Harness = ReturnType<typeof harness>;

function harness(
  over: {
    env?: Record<string, string | undefined>;
    key?: string;
    readKey?: () => Promise<string>;
    claims?: Array<PosthogDeletionClaimResult | Error>;
    summary?: PosthogPersonDeletionSummary;
    rearmable?: { failed: number; closedUnchecked: number };
    rearmed?: { failed: number; closedUnchecked: number };
    summarizeError?: Error;
    database?: string | null;
    /** POSTHOG_HOST in the handed-in environment AND the process (the service reads the process). */
    host?: string;
    /** POSTHOG_HOST in the process only, to make the two disagree. */
    processHost?: string;
    checkHost?: (host: string) => boolean;
  } = {},
) {
  const env = { ...(over.env ?? {}) };
  if (over.host !== undefined) {
    env.POSTHOG_HOST = over.host;
    process.env.POSTHOG_HOST = over.host;
  }
  if (over.processHost !== undefined) {
    process.env.POSTHOG_HOST = over.processHost;
  }
  const calls: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const claims = [...(over.claims ?? [])];
  const advance = jest.fn(
    async (_now: Date, auth: { apiKey: string; projectId: string }) => {
      calls.push('advance');
      const next = claims.shift() ?? { claimed: false as const };
      if (next instanceof Error) throw next;
      void auth;
      return next;
    },
  );
  const readKey = jest.fn(over.readKey ?? (async () => over.key ?? `${KEY}\n`));
  const port = {
    summarize: jest.fn(async (now: Date) => {
      calls.push('summarize');
      void now;
      if (over.summarizeError) throw over.summarizeError;
      return over.summary ?? SUMMARY;
    }),
    countRearmable: jest.fn(async () => {
      calls.push('countRearmable');
      return over.rearmable ?? { failed: 3, closedUnchecked: 5 };
    }),
    rearmUnchecked: jest.fn(async (now: Date) => {
      calls.push('rearmUnchecked');
      void now;
      return over.rearmed ?? { failed: 3, closedUnchecked: 5 };
    }),
  };
  const deps: DrainDeps = {
    port,
    advance,
    now: () => NOW,
    target: {
      hosts: TARGET.hosts,
      database: over.database === undefined ? TARGET.database : over.database,
    },
    env,
    checkHost: over.checkHost ?? isProviderApiHost,
    readKey,
    write: { out: (line) => out.push(line), err: (line) => err.push(line) },
  };
  return { deps, calls, out, err, advance, readKey, port };
}

const everything = (h: Harness) => [...h.out, ...h.err].join('\n');

function opts(over: Partial<DrainOptions> & Pick<DrainOptions, 'mode'>) {
  return {
    apply: false,
    max: DRAIN_DEFAULT_MAX,
    ...over,
  } as DrainOptions;
}

const APPLY = { apply: true, confirmTarget: CONFIRM, project: '12345' };

describe('#6645 > parseDrainArgs', () => {
  it('given no arguments > then it asks for a mode and is not a help request', () => {
    const parsed = parseDrainArgs([]);
    expect(parsed).toMatchObject({ ok: false, help: false });
    expect(parsed.ok === false && parsed.message).toMatch(/mode/i);
  });

  it('given --help > then it is a help request', () => {
    expect(parseDrainArgs(['--help'])).toMatchObject({ ok: false, help: true });
  });

  it('given each mode with no flags > then it is a dry run with the default max', () => {
    for (const mode of ['status', 'rearm', 'run'] as const) {
      expect(parseDrainArgs([mode])).toEqual({
        ok: true,
        options: { mode, apply: false, max: DRAIN_DEFAULT_MAX },
      });
    }
  });

  it('given an unknown mode > then it refuses without echoing it', () => {
    const parsed = parseDrainArgs(['phx_LEAKTEST_0123456789']);
    expect(parsed.ok).toBe(false);
    expect(JSON.stringify(parsed)).not.toContain('LEAKTEST');
  });

  it('given --apply, --confirm-target and --project in both forms > then it reads them', () => {
    expect(
      parseDrainArgs([
        'run',
        '--apply',
        `--confirm-target=${CONFIRM}`,
        '--project=777',
        '--max=3',
      ]),
    ).toEqual({
      ok: true,
      options: {
        mode: 'run',
        apply: true,
        confirmTarget: CONFIRM,
        project: '777',
        max: 3,
      },
    });
    expect(parseDrainArgs(['run', '--project', '777', '--max', '4'])).toEqual({
      ok: true,
      options: { mode: 'run', apply: false, project: '777', max: 4 },
    });
  });

  it('given --max above 500 > then it is capped at 500', () => {
    const parsed = parseDrainArgs(['run', '--max=9999']);
    expect(parsed.ok && parsed.options.max).toBe(DRAIN_MAX_CLAIMS);
    expect(DRAIN_MAX_CLAIMS).toBe(500);
  });

  it.each(['abc', '0', '-1', '2.5', '', '1e3', 'phx_LEAKTEST_0123456789'])(
    'given --max=%s > then it refuses and the message does not echo it',
    (value) => {
      const parsed = parseDrainArgs(['run', `--max=${value}`]);
      expect(parsed.ok).toBe(false);
      expect(JSON.stringify(parsed)).not.toContain(`=${value}`);
      if (value.includes('LEAKTEST')) {
        expect(JSON.stringify(parsed)).not.toContain('LEAKTEST');
      }
    },
  );

  it('given --max with no value > then it refuses', () => {
    expect(parseDrainArgs(['run', '--max']).ok).toBe(false);
  });

  it('given --max on a mode that makes no claims > then it refuses', () => {
    expect(parseDrainArgs(['status', '--max=3']).ok).toBe(false);
    expect(parseDrainArgs(['rearm', '--max=3']).ok).toBe(false);
  });

  it('given status with --apply > then it refuses', () => {
    const parsed = parseDrainArgs(['status', '--apply']);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok === false && parsed.message).toMatch(/status/);
  });

  it.each([
    [['run', `--key=${KEY}`]],
    [['run', `--api-key=${KEY}`]],
    [['run', '--key', KEY]],
    [['run', '--personal-api-key', KEY]],
    [['run', `--POSTHOG_PERSONAL_API_KEY=${KEY}`]],
    [['run', `--token=${KEY}`]],
    [['run', `--secret=${KEY}`]],
  ])(
    'given a key-like argument %j > then it refuses and never echoes the value',
    (argv) => {
      const parsed = parseDrainArgs(argv);
      expect(parsed.ok).toBe(false);
      expect(JSON.stringify(parsed)).not.toContain(KEY);
      expect(JSON.stringify(parsed)).not.toContain('LEAKTEST');
      expect(parsed.ok === false && parsed.message).toMatch(/standard input/i);
    },
  );

  it('given an unknown flag or a stray word > then it refuses without echoing it', () => {
    for (const argv of [
      ['run', '--wat=LEAKTEST_x'],
      ['run', 'LEAKTEST_y'],
      ['run', '--apply=LEAKTEST_z'],
    ]) {
      const parsed = parseDrainArgs(argv);
      expect(parsed.ok).toBe(false);
      expect(JSON.stringify(parsed)).not.toContain('LEAKTEST');
    }
  });

  it('prints a usage text that names the modes, the confirm flag and the runbook', () => {
    expect(DRAIN_USAGE).toContain('status');
    expect(DRAIN_USAGE).toContain('rearm');
    expect(DRAIN_USAGE).toContain('--confirm-target=<hosts>/<database>');
    expect(DRAIN_USAGE).toContain('standard input');
    expect(DRAIN_USAGE).toContain('docs/runbooks/posthog-deletion-drain.md');
  });
});

describe('#6645 > runDrainCommand: a dry run writes nothing', () => {
  it.each(['status', 'rearm', 'run'] as const)(
    'given %s without --apply > then no row is re-armed, no key is read and no claim is made',
    async (mode) => {
      const h = harness({ env: { POSTHOG_PERSONAL_API_KEY: 'stored' } });
      const code = await runDrainCommand(opts({ mode }), h.deps);
      expect(code).toBe(DRAIN_EXIT.done);
      expect(h.port.rearmUnchecked).not.toHaveBeenCalled();
      expect(h.advance).not.toHaveBeenCalled();
      expect(h.readKey).not.toHaveBeenCalled();
      expect(everything(h)).toMatch(/dry run/i);
      expect(everything(h)).not.toContain('stored');
    },
  );

  it('prints the target and the dry-run state first, never a credential', async () => {
    const h = harness();
    await runDrainCommand(opts({ mode: 'status' }), h.deps);
    expect(h.out[0]).toBe(`target: ${CONFIRM}`);
    expect(h.out[1]).toMatch(/^mode: status \(dry run/);
  });
});

describe('#6645 > runDrainCommand: refusals come before anything', () => {
  const untouched = (h: Harness) => {
    expect(h.calls).toEqual([]);
    expect(h.readKey).not.toHaveBeenCalled();
  };

  it.each(['rearm', 'run'] as const)(
    'given %s --apply with no --confirm-target > then it refuses before any call',
    async (mode) => {
      const h = harness();
      const code = await runDrainCommand(
        opts({ mode, apply: true, project: '1' }),
        h.deps,
      );
      expect(code).toBe(DRAIN_EXIT.refused);
      untouched(h);
      expect(h.err.join('\n')).toContain(`--confirm-target=${CONFIRM}`);
    },
  );

  it.each(['rearm', 'run'] as const)(
    'given %s --apply with a wrong --confirm-target > then it refuses before any call and does not echo it',
    async (mode) => {
      const h = harness();
      const code = await runDrainCommand(
        opts({
          mode,
          apply: true,
          project: '1',
          confirmTarget: 'mongo-a:27017/WRONGDB',
        }),
        h.deps,
      );
      expect(code).toBe(DRAIN_EXIT.refused);
      untouched(h);
      expect(everything(h)).not.toContain('WRONGDB');
    },
  );

  it('given a target with no database > then apply refuses even with a matching label', async () => {
    const h = harness({ database: null });
    const code = await runDrainCommand(
      opts({
        mode: 'rearm',
        apply: true,
        confirmTarget: 'mongo-a:27017,mongo-b:27017/test',
      }),
      h.deps,
    );
    expect(code).toBe(DRAIN_EXIT.refused);
    untouched(h);
  });

  it('given status with apply > then it refuses before any call', async () => {
    const h = harness();
    const code = await runDrainCommand(
      opts({ mode: 'status', ...APPLY }),
      h.deps,
    );
    expect(code).toBe(DRAIN_EXIT.refused);
    untouched(h);
  });

  it.each([
    ['a value', 'phx_STORED_VALUE_0001'],
    ['an empty string', ''],
  ])(
    'given run --apply with POSTHOG_PERSONAL_API_KEY in the environment as %s > then it refuses before reading the key or making a claim, without printing the value',
    async (_label, value) => {
      const h = harness({ env: { POSTHOG_PERSONAL_API_KEY: value } });
      const code = await runDrainCommand(
        opts({ mode: 'run', ...APPLY }),
        h.deps,
      );
      expect(code).toBe(DRAIN_EXIT.refused);
      untouched(h);
      expect(h.advance).not.toHaveBeenCalled();
      expect(everything(h)).not.toContain('STORED_VALUE');
      expect(everything(h)).toMatch(/POSTHOG_PERSONAL_API_KEY/);
      expect(everything(h)).toMatch(/hosting platform/i);
    },
  );

  it('given rearm --apply with POSTHOG_PERSONAL_API_KEY in the environment > then it still re-arms (the key is not used there)', async () => {
    const h = harness({ env: { POSTHOG_PERSONAL_API_KEY: 'x' } });
    const code = await runDrainCommand(
      opts({ mode: 'rearm', ...APPLY }),
      h.deps,
    );
    expect(code).toBe(DRAIN_EXIT.done);
    expect(h.port.rearmUnchecked).toHaveBeenCalledTimes(1);
  });

  it('given run --apply with no project id anywhere > then it refuses before reading the key', async () => {
    const h = harness();
    const code = await runDrainCommand(
      opts({ mode: 'run', apply: true, confirmTarget: CONFIRM }),
      h.deps,
    );
    expect(code).toBe(DRAIN_EXIT.refused);
    untouched(h);
    expect(h.err.join('\n')).toMatch(/POSTHOG_PROJECT_ID/);
  });

  it('given a project id in the environment only > then it is used; --project wins over it', async () => {
    const fromEnv = harness({
      env: { POSTHOG_PROJECT_ID: ' 555 ' },
      claims: [{ claimed: true, outcome: 'asked' }],
    });
    await runDrainCommand(
      opts({ mode: 'run', apply: true, confirmTarget: CONFIRM }),
      fromEnv.deps,
    );
    expect(fromEnv.advance.mock.calls[0][1].projectId).toBe('555');

    const both = harness({
      env: { POSTHOG_PROJECT_ID: '555' },
      claims: [{ claimed: true, outcome: 'asked' }],
    });
    await runDrainCommand(opts({ mode: 'run', ...APPLY }), both.deps);
    expect(both.advance.mock.calls[0][1].projectId).toBe('12345');
  });

  it.each([
    ['empty', ''],
    ['only white space', ' \t\r\n '],
  ])(
    'given a key that is %s > then it refuses before any claim',
    async (_label, key) => {
      const h = harness({ key });
      const code = await runDrainCommand(
        opts({ mode: 'run', ...APPLY }),
        h.deps,
      );
      expect(code).toBe(DRAIN_EXIT.refused);
      expect(h.advance).not.toHaveBeenCalled();
      expect(h.err.join('\n')).toMatch(/empty/i);
    },
  );

  it('given an empty key from standard input while the process environment holds a key > then it still refuses and makes no claim', async () => {
    // The command is handed its environment; it must not reach for the
    // process's own as a second source of the key.
    const saved = process.env.POSTHOG_PERSONAL_API_KEY;
    process.env.POSTHOG_PERSONAL_API_KEY = 'phx_PROCESS_ENV_VALUE';
    try {
      const h = harness({ key: '' });
      const code = await runDrainCommand(
        opts({ mode: 'run', ...APPLY }),
        h.deps,
      );
      expect(code).toBe(DRAIN_EXIT.refused);
      expect(h.advance).not.toHaveBeenCalled();
      expect(everything(h)).not.toContain('PROCESS_ENV_VALUE');
    } finally {
      if (saved === undefined) delete process.env.POSTHOG_PERSONAL_API_KEY;
      else process.env.POSTHOG_PERSONAL_API_KEY = saved;
    }
  });

  it('given a key with white space inside > then it refuses before any claim and does not print it', async () => {
    const h = harness({ key: 'phx_part one\nphx_part two\n' });
    const code = await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
    expect(code).toBe(DRAIN_EXIT.refused);
    expect(h.advance).not.toHaveBeenCalled();
    expect(everything(h)).not.toContain('phx_part');
  });

  it('given a reader that fails with the key in its message > then it stops with a fixed sentence', async () => {
    const h = harness({
      readKey: async () => {
        throw new Error(`broken pipe after ${KEY}`);
      },
    });
    const code = await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
    expect(code).toBe(DRAIN_EXIT.failed);
    expect(h.advance).not.toHaveBeenCalled();
    expect(everything(h)).not.toContain('LEAKTEST');
  });
});

describe('#6645 > runDrainCommand: status', () => {
  it('prints the queue numbers and what a re-arm would take, and writes nothing', async () => {
    const h = harness();
    const code = await runDrainCommand(opts({ mode: 'status' }), h.deps);
    expect(code).toBe(DRAIN_EXIT.done);
    expect(h.calls).toEqual(['summarize', 'countRearmable']);
    expect(h.port.summarize).toHaveBeenCalledWith(NOW);
    expect(h.out.join('\n')).toBe(
      [
        `target: ${CONFIRM}`,
        'mode: status (dry run, read only)',
        'queue',
        '  waiting: 19',
        '    oldest requested at: 2026-10-17T03:00:00.000Z',
        '    older than 14 days: 12',
        '    with errors: 2',
        '    asked: 4',
        '    not asked: 15',
        '    no request date: 1',
        '  closed proven: 90',
        '  closed no person found: 3',
        '  closed person gone, events unchecked: 2',
        '  closed unchecked: 1',
        '  failed: 3',
        '  other: 0',
        'rearmable now',
        '  failed: 3',
        '  closed unchecked: 5',
      ].join('\n'),
    );
  });

  it('prints "none" for the oldest date of an empty queue', async () => {
    const h = harness({
      summary: {
        ...SUMMARY,
        waiting: { ...SUMMARY.waiting, count: 0, oldestRequestedAt: null },
      },
    });
    await runDrainCommand(opts({ mode: 'status' }), h.deps);
    expect(h.out.join('\n')).toContain('oldest requested at: none');
  });

  it('given a failing store > then it stops with a fixed sentence and no error text', async () => {
    const h = harness({ summarizeError: new Error(`down: ${MEMBER_ID}`) });
    const code = await runDrainCommand(opts({ mode: 'status' }), h.deps);
    expect(code).toBe(DRAIN_EXIT.failed);
    expect(everything(h)).not.toContain(MEMBER_ID);
    expect(everything(h)).not.toContain('down');
  });
});

describe('#6645 > runDrainCommand: rearm', () => {
  it('dry run prints how many rows of each kind it would take', async () => {
    const h = harness({ rearmable: { failed: 2, closedUnchecked: 7 } });
    const code = await runDrainCommand(opts({ mode: 'rearm' }), h.deps);
    expect(code).toBe(DRAIN_EXIT.done);
    expect(h.calls).toEqual(['countRearmable']);
    expect(h.out.join('\n')).toContain(
      'would re-arm: failed 2, closed unchecked 7',
    );
  });

  it('apply re-arms with the clock, prints the counts it answered, then the numbers after', async () => {
    const h = harness({ rearmed: { failed: 2, closedUnchecked: 7 } });
    const code = await runDrainCommand(
      opts({ mode: 'rearm', ...APPLY }),
      h.deps,
    );
    expect(code).toBe(DRAIN_EXIT.done);
    expect(h.port.rearmUnchecked).toHaveBeenCalledWith(NOW);
    expect(h.calls).toEqual(['rearmUnchecked', 'summarize', 'countRearmable']);
    const text = h.out.join('\n');
    expect(text).toContain('mode: rearm (apply)');
    expect(text).toContain('re-armed: failed 2, closed unchecked 7');
    expect(text.indexOf('re-armed:')).toBeLessThan(text.indexOf('queue after'));
    expect(text).toContain('  waiting: 19');
  });
});

describe('#6645 > runDrainCommand: run', () => {
  it('dry run prints how many rows are waiting and reads no key', async () => {
    const h = harness();
    const code = await runDrainCommand(opts({ mode: 'run' }), h.deps);
    expect(code).toBe(DRAIN_EXIT.done);
    expect(h.calls).toEqual(['summarize']);
    expect(h.out.join('\n')).toContain('waiting: 19');
    expect(h.out.join('\n')).toMatch(/would claim at most 25/);
  });

  it('hands the trimmed key and the project id to every claim', async () => {
    const h = harness({
      key: `${KEY}\r\n`,
      claims: [
        { claimed: true, outcome: 'asked' },
        { claimed: true, outcome: 'waiting' },
      ],
    });
    await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
    expect(h.advance).toHaveBeenCalledTimes(3);
    for (const call of h.advance.mock.calls) {
      expect(call[0]).toEqual(NOW);
      expect(call[1]).toEqual({ apiKey: KEY, projectId: '12345' });
    }
  });

  it('stops at the first claim that finds no row and counts outcomes exactly', async () => {
    const h = harness({
      claims: [
        { claimed: true, outcome: 'asked' },
        { claimed: true, outcome: 'asked' },
        { claimed: true, outcome: 'proven' },
        { claimed: true, outcome: 'waiting' },
        { claimed: true, outcome: 'lost' },
        { claimed: true, outcome: 'closed_no_person_found' },
        { claimed: true, outcome: 'closed_person_absent_events_unverified' },
        { claimed: false },
        { claimed: true, outcome: 'asked' },
      ],
    });
    const code = await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
    expect(code).toBe(DRAIN_EXIT.done);
    expect(h.advance).toHaveBeenCalledTimes(8);
    expect(h.out.join('\n')).toContain(
      [
        'claims made: 7',
        '  asked: 2',
        '  waiting: 1',
        '  proven: 1',
        '  closed no person found: 1',
        '  closed person gone, events unchecked: 1',
        '  lost: 1',
        '  error: 0',
        'stopped: no row was due',
      ].join('\n'),
    );
  });

  it('counts each error class, finishes the run, and exits non-zero', async () => {
    const h = harness({
      claims: [
        { claimed: true, outcome: 'error', errorClass: 'http_5xx' },
        { claimed: true, outcome: 'asked' },
        { claimed: true, outcome: 'error', errorClass: 'http_5xx' },
        { claimed: true, outcome: 'error', errorClass: 'timeout' },
        { claimed: false },
      ],
    });
    const code = await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
    expect(code).toBe(DRAIN_EXIT.failed);
    const text = h.out.join('\n');
    expect(text).toContain('  error: 3');
    expect(text).toContain('    error class http_5xx: 2');
    expect(text).toContain('    error class timeout: 1');
    expect(text).not.toContain('error class http_4xx');
    // The numbers after are still printed.
    expect(text).toContain('queue after');
  });

  it('honours --max', async () => {
    const h = harness({
      claims: Array.from({ length: 10 }, () => ({
        claimed: true as const,
        outcome: 'waiting' as const,
      })),
    });
    await runDrainCommand(opts({ mode: 'run', max: 3, ...APPLY }), h.deps);
    expect(h.advance).toHaveBeenCalledTimes(3);
    expect(h.out.join('\n')).toContain('stopped: reached --max 3');
  });

  it('uses the default of 25 when no max is given', async () => {
    const h = harness({
      claims: Array.from({ length: 40 }, () => ({
        claimed: true as const,
        outcome: 'waiting' as const,
      })),
    });
    await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
    expect(h.advance).toHaveBeenCalledTimes(25);
  });

  it('never makes more than 500 claims even when handed a larger max', async () => {
    const h = harness({
      claims: Array.from({ length: 600 }, () => ({
        claimed: true as const,
        outcome: 'waiting' as const,
      })),
    });
    await runDrainCommand(opts({ mode: 'run', max: 9999, ...APPLY }), h.deps);
    expect(h.advance).toHaveBeenCalledTimes(500);
  });

  it('given a claim function that throws > then it stops with a non-zero code and prints no error text', async () => {
    const h = harness({
      claims: [
        { claimed: true, outcome: 'asked' },
        new Error(`boom ${KEY} ${MEMBER_ID}`),
        { claimed: true, outcome: 'asked' },
      ],
    });
    const code = await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
    expect(code).toBe(DRAIN_EXIT.failed);
    expect(h.advance).toHaveBeenCalledTimes(2);
    expect(everything(h)).not.toContain('boom');
    expect(everything(h)).toContain('claims made: 1');
    expect(everything(h)).toMatch(/stopped: a claim raised an error/);
  });

  it('reports a label it does not know under a fixed one, never as it came', async () => {
    const h = harness({
      claims: [
        { claimed: true, outcome: 'LEAKTEST_label' as never },
        {
          claimed: true,
          outcome: 'error',
          errorClass: 'LEAKTEST_class' as never,
        },
        { claimed: false },
      ],
    });
    const code = await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
    expect(code).toBe(DRAIN_EXIT.failed);
    expect(everything(h)).not.toContain('LEAKTEST');
    // An outcome it does not know is counted as an error of class other.
    expect(everything(h)).toContain('error class other: 2');
  });
});

describe('#6645 > runDrainCommand: nothing secret or identifying is ever printed', () => {
  it('given a claim that throws the key and a member id, and seeded numbers > then no output and no thrown error holds the key, the id, a 24-hex id or a uuid', async () => {
    const thrown: string[] = [];
    const h = harness({
      claims: [
        { claimed: true, outcome: 'asked' },
        new Error(
          `request failed for ${MEMBER_ID} with ${KEY} person ${PERSON_UUID}`,
        ),
      ],
    });
    const spies = [
      jest.spyOn(console, 'log').mockImplementation(() => undefined),
      jest.spyOn(console, 'error').mockImplementation(() => undefined),
      jest.spyOn(console, 'warn').mockImplementation(() => undefined),
    ];
    let code: number | undefined;
    try {
      code = await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
    } catch (error) {
      thrown.push(error instanceof Error ? error.message : String(error));
    }
    const consoleText = spies
      .flatMap((spy) => spy.mock.calls.map((args) => args.join(' ')))
      .join('\n');
    spies.forEach((spy) => spy.mockRestore());

    expect(code).toBe(DRAIN_EXIT.failed);
    const seen = [everything(h), consoleText, ...thrown].join('\n');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen).not.toContain(KEY);
    expect(seen).not.toContain('LEAKTEST');
    expect(seen).not.toContain(MEMBER_ID);
    expect(seen).not.toMatch(/[0-9a-f]{24}/i);
    expect(seen).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
    );
    expect(thrown).toEqual([]);
  });

  it('never prints the key on the success path either', async () => {
    const h = harness({
      claims: [{ claimed: true, outcome: 'proven' }, { claimed: false }],
    });
    await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
    expect(everything(h)).not.toContain('LEAKTEST');
  });
});

const TWO_HOST_LABEL = 'mongo-a:27017,mongo-b:27017/prod';

describe('#6645 > runDrainCommand: the confirm-target comparison is exact', () => {
  it.each([
    ['a prefix of it', 'mongo-a:27017,mongo-b:27017/pro'],
    ['an empty value', ''],
    ['a different letter case', 'MONGO-A:27017,mongo-b:27017/prod'],
    ['a trailing slash', `${TWO_HOST_LABEL}/`],
    ['one host only', 'mongo-a:27017/prod'],
    ['the hosts in the other order', 'mongo-b:27017,mongo-a:27017/prod'],
    ['the URL-encoded form', encodeURIComponent(TWO_HOST_LABEL)],
    [
      'the right hosts with another database',
      'mongo-a:27017,mongo-b:27017/gogocash',
    ],
  ])(
    'given %s > then rearm and run refuse with no call made',
    async (_l, confirmTarget) => {
      for (const mode of ['rearm', 'run'] as const) {
        const h = harness();
        const code = await runDrainCommand(
          opts({ mode, apply: true, confirmTarget, project: '1' }),
          h.deps,
        );
        expect(code).toBe(DRAIN_EXIT.refused);
        expect(h.calls).toEqual([]);
        expect(h.readKey).not.toHaveBeenCalled();
      }
    },
  );

  it('given an empty --confirm-target= on the command line > then it is carried as empty and refused', async () => {
    const parsed = parseDrainArgs(['rearm', '--apply', '--confirm-target=']);
    expect(parsed.ok).toBe(true);
    const h = harness();
    const code = await runDrainCommand(
      (parsed as { options: DrainOptions }).options,
      h.deps,
    );
    expect(code).toBe(DRAIN_EXIT.refused);
    expect(h.calls).toEqual([]);
  });

  it('given the exact label > then it is accepted', async () => {
    const h = harness();
    const code = await runDrainCommand(
      opts({ mode: 'rearm', apply: true, confirmTarget: TWO_HOST_LABEL }),
      h.deps,
    );
    expect(code).toBe(DRAIN_EXIT.done);
    expect(h.port.rearmUnchecked).toHaveBeenCalledTimes(1);
  });
});

describe('#6645 > runDrainCommand: the key only goes to the provider', () => {
  const ALLOWED = ['https://us.posthog.com', 'https://eu.posthog.com'];
  const HOSTILE = [
    'https://attacker.example',
    'http://us.posthog.com',
    'https://us.posthog.com.attacker.example',
    'https://attacker.example/us.posthog.com',
    'https://us.posthog.com@attacker.example',
    'https://us.posthog.com:8443',
    'https://US.posthog.com.',
    'https://posthog.internal',
    ' ',
  ];

  it.each(HOSTILE)(
    'given POSTHOG_HOST %j > then run --apply refuses before the key is read and before any claim, and prints the host it refused',
    async (host) => {
      const resolved = resolvePostHogApiHost(host);
      // The test cannot drift from the service: it is what the service uses.
      expect(ALLOWED).not.toContain(resolved);
      const h = harness({ host });
      const code = await runDrainCommand(
        opts({ mode: 'run', ...APPLY }),
        h.deps,
      );
      expect(code).toBe(DRAIN_EXIT.refused);
      expect(h.readKey).not.toHaveBeenCalled();
      expect(h.advance).not.toHaveBeenCalled();
      expect(h.err.join('\n')).toContain(
        `refused: POSTHOG_HOST resolves to ${resolved}, which is not https://us.posthog.com or https://eu.posthog.com. The key is sent to that host, so it is not read.`,
      );
    },
  );

  it('given POSTHOG_HOST set to an empty string > then run --apply refuses before the key is read', async () => {
    const h = harness({ host: '' });
    const code = await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
    expect(code).toBe(DRAIN_EXIT.refused);
    expect(h.readKey).not.toHaveBeenCalled();
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.err.join('\n')).toMatch(/POSTHOG_HOST is set but empty/);
  });

  it.each([
    [undefined, 'https://us.posthog.com'],
    ['https://us.i.posthog.com', 'https://us.posthog.com'],
    ['https://eu.i.posthog.com', 'https://eu.posthog.com'],
    ['https://us.posthog.com', 'https://us.posthog.com'],
    ['https://eu.posthog.com', 'https://eu.posthog.com'],
    ['https://us.i.posthog.com/', 'https://us.posthog.com'],
    ['https://eu.i.posthog.com/', 'https://eu.posthog.com'],
    ['https://us.posthog.com/', 'https://us.posthog.com'],
    ['https://eu.posthog.com/', 'https://eu.posthog.com'],
  ])(
    'given POSTHOG_HOST %j > then the service uses %s, the check accepts it and the key is read',
    async (host, expected) => {
      expect(resolvePostHogApiHost(host)).toBe(expected);
      const h = harness({
        ...(host === undefined ? {} : { host }),
        claims: [{ claimed: true, outcome: 'asked' }],
      });
      const code = await runDrainCommand(
        opts({ mode: 'run', ...APPLY }),
        h.deps,
      );
      expect(code).toBe(DRAIN_EXIT.done);
      expect(h.readKey).toHaveBeenCalledTimes(1);
      expect(h.out).toContain(`provider host: ${expected}`);
    },
  );

  it('prints the provider host next to the target line for run, dry run and apply, and for no other mode', async () => {
    for (const apply of [false, true]) {
      const h = harness({ host: 'https://eu.i.posthog.com' });
      await runDrainCommand(
        opts({ mode: 'run', ...(apply ? APPLY : {}) }),
        h.deps,
      );
      expect(h.out.slice(0, 2)).toEqual([
        `target: ${CONFIRM}`,
        'provider host: https://eu.posthog.com',
      ]);
    }
    for (const mode of ['status', 'rearm'] as const) {
      const h = harness();
      await runDrainCommand(opts({ mode }), h.deps);
      expect(h.out.join('\n')).not.toContain('provider host');
    }
  });

  it('a dry run with a hostile host prints it and still reads no key', async () => {
    const h = harness({ host: 'https://attacker.example' });
    const code = await runDrainCommand(opts({ mode: 'run' }), h.deps);
    expect(code).toBe(DRAIN_EXIT.done);
    expect(h.out).toContain('provider host: https://attacker.example');
    expect(h.readKey).not.toHaveBeenCalled();
  });

  it('never prints a line break or control character from the host', async () => {
    const h = harness({ host: 'https://attacker.example\nforged: line' });
    await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
    for (const line of [...h.out, ...h.err]) expect(line).not.toMatch(/[\n\r]/);
  });

  it('given the handed-in environment and the process environment name different hosts > then it refuses before the key is read', async () => {
    const h = harness({
      env: { POSTHOG_HOST: 'https://us.posthog.com' },
      processHost: 'https://attacker.example',
    });
    const code = await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
    expect(code).toBe(DRAIN_EXIT.refused);
    expect(h.readKey).not.toHaveBeenCalled();
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.err.join('\n')).toMatch(/differs from the process environment/);
  });

  it('uses the check it is handed, so a test can allow only its own stand-in', async () => {
    const h = harness({
      host: 'http://127.0.0.1:9',
      checkHost: (host) => host === 'http://127.0.0.1:9',
      claims: [{ claimed: true, outcome: 'asked' }],
    });
    expect(await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps)).toBe(
      DRAIN_EXIT.done,
    );
  });
});

describe('#6645 > isProviderApiHost', () => {
  it.each([
    ['https://us.posthog.com', true],
    ['https://eu.posthog.com', true],
    ['https://us.posthog.com/', false],
    ['https://US.posthog.com', false],
    ['https://us.posthog.com:443', false],
    ['https://us.posthog.com/path', false],
    ['https://user@us.posthog.com', false],
    ['https://us.posthog.com?x=1', false],
    ['http://us.posthog.com', false],
    ['https://us.i.posthog.com', false],
    ['https://posthog.com', false],
    ['not a url', false],
    ['', false],
  ])('%j > %s', (host, allowed) => {
    expect(isProviderApiHost(host)).toBe(allowed);
  });
});

describe('#6645 > runDrainCommand: the key is plain printable ASCII', () => {
  it.each([
    ['a non-ASCII letter', 'phx_caf\u00e9'],
    ['a control character', 'phx_\u0001abc'],
    ['a tab', 'phx_\tabc'],
    ['a zero-width space', 'phx_\u200babc'],
  ])(
    'given a key holding %s > then it refuses before any claim and prints none of it',
    async (_l, key) => {
      const h = harness({ key });
      const code = await runDrainCommand(
        opts({ mode: 'run', ...APPLY }),
        h.deps,
      );
      expect(code).toBe(DRAIN_EXIT.refused);
      expect(h.advance).not.toHaveBeenCalled();
      expect(h.err.join('\n')).toContain(
        'refused: the key holds a character outside printable ASCII, so it is not a key.',
      );
      expect(everything(h)).not.toContain('phx_');
    },
  );
});

describe('#6645 > runDrainCommand: repeated provider refusals stop the run', () => {
  const refused = (errorClass: 'http_4xx' | 'http_429') =>
    ({ claimed: true, outcome: 'error', errorClass }) as const;
  const ok = { claimed: true, outcome: 'asked' } as const;
  const many = (n: number) =>
    Array.from(
      { length: n },
      () => ({ claimed: true, outcome: 'waiting' }) as const,
    );

  it('given three refusals in a row > then it stops at three with a non-zero code', async () => {
    const h = harness({
      claims: [
        refused('http_4xx'),
        refused('http_429'),
        refused('http_4xx'),
        ...many(5),
      ],
    });
    const code = await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
    expect(code).toBe(DRAIN_EXIT.failed);
    expect(h.advance).toHaveBeenCalledTimes(3);
    expect(h.out.join('\n')).toContain('stopped: repeated provider refusals');
    expect(h.out.join('\n')).toContain('claims made: 3');
    expect(h.out.join('\n')).toContain('queue after');
  });

  it('given two refusals, a success, then two more > then it does not stop for them', async () => {
    const h = harness({
      claims: [
        refused('http_4xx'),
        refused('http_4xx'),
        ok,
        refused('http_429'),
        refused('http_4xx'),
        { claimed: false },
      ],
    });
    const code = await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
    expect(code).toBe(DRAIN_EXIT.failed);
    expect(h.advance).toHaveBeenCalledTimes(6);
    expect(h.out.join('\n')).toContain('stopped: no row was due');
  });

  it('given http_5xx and timeout errors > then they do not count towards the stop, and they reset it', async () => {
    const run = async (claims: PosthogDeletionClaimResult[]) => {
      const h = harness({ claims });
      await runDrainCommand(opts({ mode: 'run', ...APPLY }), h.deps);
      return h;
    };
    const e = (errorClass: 'http_5xx' | 'timeout') =>
      ({ claimed: true, outcome: 'error', errorClass }) as const;
    const only5xx = await run([
      e('http_5xx'),
      e('timeout'),
      e('http_5xx'),
      e('timeout'),
      { claimed: false },
    ]);
    expect(only5xx.advance).toHaveBeenCalledTimes(5);
    expect(only5xx.out.join('\n')).not.toContain('repeated provider refusals');
    const mixed = await run([
      refused('http_4xx'),
      refused('http_4xx'),
      e('timeout'),
      refused('http_4xx'),
      refused('http_4xx'),
      { claimed: false },
    ]);
    expect(mixed.advance).toHaveBeenCalledTimes(6);
    expect(mixed.out.join('\n')).not.toContain('repeated provider refusals');
  });
});
