import { PassThrough } from 'node:stream';

import {
  runDrainScript,
  type DrainConnection,
  type DrainScriptIo,
} from '../../scripts/posthog-deletion-drain';
import type { KeyInput } from './posthog-deletion-drain.key-input';

/*
 * #6645 step 4b: the script is a thin shell round the command module. It
 * parses the arguments, reads MONGO_URI, connects, wires standard input and
 * output and sets the exit code. These cases run its own path with a fake
 * connection, so none of them reaches a database or the provider.
 */

const KEY = 'phx_LEAKTEST_0123456789';
const URI = 'mongodb://dbuser:s3cretpass@mongo-a:27017,mongo-b:27017/prod?x=1';
const CONFIRM = 'mongo-a:27017,mongo-b:27017/prod';

function setup(
  over: {
    env?: Record<string, string | undefined>;
    stdin?: string;
    connectError?: Error;
  } = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const advance = jest.fn(async () => ({ claimed: false as const }));
  const close = jest.fn(async () => undefined);
  const connection: DrainConnection = {
    port: {
      summarize: jest.fn(async () => ({
        waiting: {
          count: 4,
          oldestRequestedAt: null,
          olderThan14Days: 0,
          withErrors: 0,
          asked: 1,
          notAsked: 3,
          withoutRequestedAt: 0,
        },
        closed: {
          proven: 0,
          noPersonFound: 0,
          personAbsentEventsUnverified: 0,
          unchecked: 0,
        },
        failed: 0,
        other: 0,
      })),
      countRearmable: jest.fn(async () => ({ failed: 0, closedUnchecked: 0 })),
      rearmUnchecked: jest.fn(async () => ({ failed: 0, closedUnchecked: 0 })),
    },
    advance,
    close,
  };
  const connect = jest.fn(async (_uri: string) => {
    if (over.connectError) throw over.connectError;
    return connection;
  });
  const stdin = new PassThrough();
  if (over.stdin !== undefined) stdin.end(over.stdin);
  const io: DrainScriptIo = {
    env: over.env ?? { MONGO_URI: URI },
    stdin: stdin as KeyInput,
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    connect,
  };
  return { io, out, err, connect, advance, close, connection };
}

describe('#6645 > posthog-deletion-drain script', () => {
  it('given no arguments > then it prints the usage, exits non-zero and does not connect', async () => {
    const s = setup();
    const code = await runDrainScript([], s.io);
    expect(code).not.toBe(0);
    expect(s.connect).not.toHaveBeenCalled();
    const text = [...s.out, ...s.err].join('\n');
    expect(text).toContain('Usage:');
    expect(text).toContain('docs/runbooks/posthog-deletion-drain.md');
  });

  it('given --help > then it prints the usage, exits 0 and does not connect', async () => {
    const s = setup();
    expect(await runDrainScript(['--help'], s.io)).toBe(0);
    expect(s.connect).not.toHaveBeenCalled();
    expect(s.out.join('\n')).toContain('Usage:');
  });

  it('given a --key argument > then it refuses without connecting and without echoing the value', async () => {
    const s = setup();
    const code = await runDrainScript(['run', '--apply', `--key=${KEY}`], s.io);
    expect(code).not.toBe(0);
    expect(s.connect).not.toHaveBeenCalled();
    expect([...s.out, ...s.err].join('\n')).not.toContain('LEAKTEST');
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['not a mongodb string', 'postgres://u:p@host/db'],
  ])(
    'given MONGO_URI %s > then it refuses without connecting',
    async (_l, v) => {
      const s = setup({ env: { MONGO_URI: v } });
      const code = await runDrainScript(['status'], s.io);
      expect(code).not.toBe(0);
      expect(s.connect).not.toHaveBeenCalled();
      expect([...s.out, ...s.err].join('\n')).not.toContain('postgres://');
    },
  );

  it('given a status run > then it prints the target without the credentials and closes the connection', async () => {
    const s = setup();
    const code = await runDrainScript(['status'], s.io);
    expect(code).toBe(0);
    expect(s.connect).toHaveBeenCalledWith(URI);
    const text = [...s.out, ...s.err].join('\n');
    expect(text).toContain(`target: ${CONFIRM}`);
    expect(text).not.toContain('dbuser');
    expect(text).not.toContain('s3cretpass');
    expect(s.close).toHaveBeenCalledTimes(1);
  });

  it('given run --apply with the key piped in > then the claims get that key and nothing prints it', async () => {
    const s = setup({
      env: { MONGO_URI: URI, POSTHOG_PROJECT_ID: '321' },
      stdin: `${KEY}\n`,
    });
    const code = await runDrainScript(
      ['run', '--apply', `--confirm-target=${CONFIRM}`],
      s.io,
    );
    expect(code).toBe(0);
    expect(s.advance).toHaveBeenCalledTimes(1);
    expect(s.advance.mock.calls[0]).toEqual([
      expect.any(Date),
      { apiKey: KEY, projectId: '321' },
    ]);
    expect([...s.out, ...s.err].join('\n')).not.toContain('LEAKTEST');
    expect(s.close).toHaveBeenCalledTimes(1);
  });

  it('given run --apply while POSTHOG_PERSONAL_API_KEY is set > then it refuses and still closes the connection', async () => {
    const s = setup({
      env: {
        MONGO_URI: URI,
        POSTHOG_PROJECT_ID: '321',
        POSTHOG_PERSONAL_API_KEY: 'phx_STORED',
      },
      stdin: `${KEY}\n`,
    });
    const code = await runDrainScript(
      ['run', '--apply', `--confirm-target=${CONFIRM}`],
      s.io,
    );
    expect(code).not.toBe(0);
    expect(s.advance).not.toHaveBeenCalled();
    expect([...s.out, ...s.err].join('\n')).not.toContain('phx_STORED');
    expect(s.close).toHaveBeenCalledTimes(1);
  });

  it('given a connection that fails with the string in its message > then it prints a fixed sentence', async () => {
    const s = setup({ connectError: new Error(`bad auth for ${URI}`) });
    const code = await runDrainScript(['status'], s.io);
    expect(code).not.toBe(0);
    const text = [...s.out, ...s.err].join('\n');
    expect(text).not.toContain('s3cretpass');
    expect(text).not.toContain('dbuser');
  });
  it('given POSTHOG_HOST naming another host > then the script refuses run --apply before reading the key, with no flag to loosen it', async () => {
    const saved = process.env.POSTHOG_HOST;
    process.env.POSTHOG_HOST = 'https://attacker.example';
    try {
      const s = setup({
        env: {
          MONGO_URI: URI,
          POSTHOG_PROJECT_ID: '321',
          POSTHOG_HOST: 'https://attacker.example',
        },
        stdin: `${KEY}\n`,
      });
      const code = await runDrainScript(
        ['run', '--apply', `--confirm-target=${CONFIRM}`],
        s.io,
      );
      expect(code).not.toBe(0);
      expect(s.advance).not.toHaveBeenCalled();
      const text = [...s.out, ...s.err].join('\n');
      expect(text).toContain('provider host: https://attacker.example');
      expect(text).toContain('refused: POSTHOG_HOST resolves to');
      expect(text).not.toContain('LEAKTEST');
      expect(s.close).toHaveBeenCalledTimes(1);
    } finally {
      if (saved === undefined) delete process.env.POSTHOG_HOST;
      else process.env.POSTHOG_HOST = saved;
    }
  });
});
