import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';

import {
  postgresTestSkipReason,
  redactedDriverError,
  registerCleanup,
  startTestPostgres,
} from './local-postgres';

const HOST = 'db.example.invalid';
const USER = 'fake_user';
const PASSWORD = 'fake_pw_9d2f';
const SECRETS = [HOST, USER, PASSWORD];

function driverError(code: string | undefined): Error {
  const error = Object.assign(
    new Error(
      `getaddrinfo ${code} ${HOST} for user "${USER}" password ${PASSWORD}`,
    ),
    { cause: new Error(`${HOST} ${USER} ${PASSWORD}`) },
  );
  return code ? Object.assign(error, { code }) : error;
}

const causeOf = (error: Error): unknown => (error as { cause?: unknown }).cause;

describe('redactedDriverError', () => {
  it.each(['ENOTFOUND', '28P01', undefined])(
    'keeps the step and the code %s, and nothing else of the driver error',
    (code) => {
      const result = redactedDriverError('the step failed', driverError(code));
      for (const text of [result.message, result.stack ?? '']) {
        for (const secret of SECRETS) expect(text).not.toContain(secret);
        expect(text).toContain('the step failed');
        expect(text).toContain(code ?? 'no code');
      }
      expect(causeOf(result)).toBeUndefined();
      expect(JSON.stringify(result)).not.toContain(HOST);
      expect((result as { code?: string }).code).toBe(code);
    },
  );

  it('takes a value that is not an error', () => {
    expect(redactedDriverError('the step failed', 'text').message).toBe(
      'the step failed: no code',
    );
  });
});

describe('registerCleanup', () => {
  const events = ['exit', 'SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  const counts = () => events.map((event) => process.listenerCount(event));

  it('adds its handlers and removes them again', () => {
    const before = counts();
    const guard = registerCleanup(
      () => undefined,
      async () => undefined,
    );
    expect(counts()).toEqual(before.map((count) => count + 1));
    guard.remove();
    expect(counts()).toEqual(before);
  });

  it('does not stack listeners over repeated starts', () => {
    const before = counts();
    for (let round = 0; round < 3; round += 1) {
      registerCleanup(
        () => undefined,
        async () => undefined,
      ).remove();
    }
    expect(counts()).toEqual(before);
  });

  it('runs the cleanup once however often it is called', () => {
    const cleanUp = jest.fn();
    const guard = registerCleanup(cleanUp, async () => undefined);
    guard.cleanUp();
    guard.cleanUp();
    guard.remove();
    expect(cleanUp).toHaveBeenCalledTimes(1);
  });
});

describe('a server address that cannot be reached', () => {
  const saved = process.env.POSTGRES_TEST_URL;
  afterEach(() => {
    if (saved === undefined) delete process.env.POSTGRES_TEST_URL;
    else process.env.POSTGRES_TEST_URL = saved;
  });

  it('fails without the host, the user or the password', async () => {
    // The `.invalid` top-level domain never resolves, so nothing is contacted.
    process.env.POSTGRES_TEST_URL = `postgres://${USER}:${PASSWORD}@${HOST}:5432/x`;
    const server = await startTestPostgres();
    const failures: Error[] = [];
    failures.push(
      await server.createSchema('one').then(
        () => new Error('createSchema worked'),
        (error: Error) => error,
      ),
    );
    const pool = server.newPool();
    failures.push(
      await pool.query('SELECT 1').then(
        () => new Error('query worked'),
        (error: Error) => error,
      ),
    );
    failures.push(
      await pool.connect().then(
        () => new Error('connect worked'),
        (error: Error) => error,
      ),
    );
    for (const failure of failures) {
      for (const text of [failure.message, failure.stack ?? '']) {
        for (const secret of SECRETS) expect(text).not.toContain(secret);
      }
      expect(failure.message).toContain('connecting to the test database');
      expect(causeOf(failure)).toBeUndefined();
    }
    for (const secret of SECRETS) {
      expect(inspect(pool, { depth: 6 })).not.toContain(secret);
    }
    // No schema was made, so `stop` has nothing to connect for.
    await expect(server.stop()).resolves.toBeUndefined();
  }, 30_000);
});

const hasBinaries =
  postgresTestSkipReason({ ...process.env, POSTGRES_TEST_URL: '' }) === null;
const describeServer = hasBinaries ? describe : describe.skip;

describeServer('a throwaway server and a signal', () => {
  it.each(['SIGTERM', 'SIGHUP'] as const)(
    'is removed when the process gets %s',
    async (signal) => {
      const temp = mkdtempSync(path.join(os.tmpdir(), 'pg-signal-test-'));
      try {
        const helper = path.join(__dirname, 'local-postgres.ts');
        const script = `
          const { startTestPostgres } = await import(${JSON.stringify(helper)});
          const server = await startTestPostgres();
          await server.createSchema('signal');
          console.log('ready');
          setInterval(() => undefined, 1000);
        `;
        const child = spawn(
          process.execPath,
          ['--input-type=module', '-e', script],
          {
            env: { ...process.env, TMPDIR: temp, POSTGRES_TEST_URL: '' },
            stdio: ['ignore', 'pipe', 'ignore'],
          },
        );
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('no start')), 40_000);
          child.stdout.on('data', (chunk: Buffer) => {
            if (chunk.toString().includes('ready')) {
              clearTimeout(timer);
              resolve();
            }
          });
          child.once('exit', () => reject(new Error('child ended early')));
        });
        const folders = readdirSync(temp);
        expect(folders).toHaveLength(1);
        const dir = path.join(temp, folders[0]);
        const running = () =>
          spawnSync('ps', ['-axo', 'command'], { encoding: 'utf8' })
            .stdout.split('\n')
            .filter((line) => line.includes(`postgres -D ${dir}`)).length;
        expect(running()).toBeGreaterThan(0);

        const ended = new Promise<string | null>((resolve) =>
          child.once('exit', (_code, received) => resolve(received)),
        );
        child.kill(signal);
        // The process still ends with the signal's own status.
        await expect(ended).resolves.toBe(signal);
        // The postmaster may need a moment to go.
        for (let wait = 0; wait < 50 && running() > 0; wait += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        expect(running()).toBe(0);
        expect(existsSync(dir)).toBe(false);
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    },
    90_000,
  );
});
