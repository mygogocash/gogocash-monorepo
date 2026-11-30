import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';

import {
  runBootstrapPreflight,
  runHttpBootstrapPreflight,
} from './bootstrap-preflight';

/**
 * Pins the audit lines to the SHARED preflight rather than to one entry point.
 *
 * The placement is the property under test: src/worker.ts owns the withdrawal
 * crons, so an audit line added only to src/main.ts would describe the HTTP
 * service while the worker ran the very jobs the line exists to account for.
 * Both lines are also greppable single lines by contract — ops reads them out
 * of Railway deploy logs.
 */
describe('runBootstrapPreflight', () => {
  const ENV_KEYS = [
    'NODE_ENV',
    'RAILWAY_ENVIRONMENT_NAME',
    'DATA_STORE',
    'POSTGRES_PRODUCTION_ENABLED',
    'POSTGRES_URL',
    'CRON_ENABLED',
    'FIREBASE_PROJECT_ID',
    'FIREBASE_SERVICE_ACCOUNT_JSON',
  ] as const;
  const saved: Record<string, string | undefined> = {};
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    // HTTP API default for these unit tests: cron owner gate must not fire.
    process.env.CRON_ENABLED = 'false';
    logSpy = jest.spyOn(Logger, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    logSpy.mockRestore();
  });

  function loggedLines(): string[] {
    return logSpy.mock.calls
      .filter(([, context]) => context === 'Bootstrap')
      .map(([message]) => String(message));
  }

  it('given a boot > then logs the scheduler ownership audit line', () => {
    runBootstrapPreflight();
    expect(loggedLines()).toEqual(
      expect.arrayContaining([expect.stringContaining('scheduler-ownership')]),
    );
  });

  it('given a boot > then logs the payout validation mode', () => {
    runBootstrapPreflight();
    expect(loggedLines()).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^payout-validation mode=(enforce|shadow) config=(unset|empty|known|unrecognized)$/,
        ),
      ]),
    );
  });

  it('given DATA_STORE unset > then logs mongo default and allows boot', () => {
    runBootstrapPreflight();
    expect(loggedLines()).toEqual(
      expect.arrayContaining([
        'data-store store=mongo postgres_production=off',
      ]),
    );
  });

  it('given production with DATA_STORE=postgres and switch off > then refuses boot', () => {
    process.env.NODE_ENV = 'production';
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://pguser:pgpass@pg.example.com:5432/app?sslmode=require';
    expect(() => runBootstrapPreflight()).toThrow(
      /POSTGRES_PRODUCTION_ENABLED/,
    );
  });

  it('given a boot > then every audit line is a single greppable line', () => {
    runBootstrapPreflight();
    const lines = loggedLines();
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines) {
      expect(line).not.toContain('\n');
    }
  });

  it('given the cron owner lacks FIREBASE_SERVICE_ACCOUNT_JSON > then still boots (money crons must run)', () => {
    delete process.env.CRON_ENABLED;
    process.env.FIREBASE_PROJECT_ID = 'gogocash-production';
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    expect(() => runBootstrapPreflight()).not.toThrow();
    expect(loggedLines()).toEqual(
      expect.arrayContaining([expect.stringContaining('scheduler-ownership')]),
    );
  });

  it('given the cron owner has FIREBASE_SERVICE_ACCOUNT_JSON > then allows boot', () => {
    delete process.env.CRON_ENABLED;
    process.env.FIREBASE_PROJECT_ID = 'gogocash-production';
    // Presence only — never a real key. project_id is not validated at boot.
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON =
      '{"project_id":"gogocash-production"}';
    expect(() => runBootstrapPreflight()).not.toThrow();
  });

  it('given GOOGLE_APPLICATION_CREDENTIALS alone on the cron owner > then still boots (erasure soft-skips, not boot-exits)', () => {
    delete process.env.CRON_ENABLED;
    process.env.FIREBASE_PROJECT_ID = 'gogocash-production';
    process.env.GOOGLE_APPLICATION_CREDENTIALS = '/secrets/missing.json';
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    expect(() => runBootstrapPreflight()).not.toThrow();
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  });
});

/**
 * Play Integrity (default OFF) guards HTTP money routes only, so its audit
 * lines belong to the HTTP entry point. The worker serves no routes and holds
 * no decoder key: a line there would describe a guard that never runs, and the
 * decoder alarm would fire as a false error on every worker boot.
 */
describe('runHttpBootstrapPreflight', () => {
  const ENV_KEYS = [
    'PLAY_INTEGRITY_MODE',
    'PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON',
    'PLAY_INTEGRITY_GCP_PROJECT_ID',
    'PLAY_INTEGRITY_BLOCK_SIGNALS',
  ] as const;
  const saved: Record<string, string | undefined> = {};
  let logSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    logSpy = jest.spyOn(Logger, 'log').mockImplementation(() => undefined);
    errorSpy = jest.spyOn(Logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    logSpy.mockRestore();
    errorSpy.mockRestore();
  });

  const lines = (spy: jest.SpyInstance) =>
    spy.mock.calls
      .filter(([, context]) => context === 'Bootstrap')
      .map(([message]) => String(message));

  it('given a default boot > then states Play Integrity is off, with no error line', () => {
    runHttpBootstrapPreflight();
    expect(lines(logSpy)).toEqual(
      expect.arrayContaining([
        'play-integrity mode=off config=unset decoder=unconfigured',
        'play-integrity block-signals=none unrecognized=0',
      ]),
    );
    expect(lines(errorSpy)).toEqual([]);
  });

  it.each(['enforce', 'require'])(
    'given mode=%s with no decoder key > then an error line, and boot continues',
    (mode) => {
      process.env.PLAY_INTEGRITY_MODE = mode;
      expect(() => runHttpBootstrapPreflight()).not.toThrow();
      expect(lines(errorSpy)).toEqual([
        expect.stringContaining(
          `play-integrity decoder unconfigured while mode=${mode}`,
        ),
      ]);
    },
  );

  it('given shadow with no decoder key > then no error line (shadow never blocks)', () => {
    process.env.PLAY_INTEGRITY_MODE = 'shadow';
    runHttpBootstrapPreflight();
    expect(lines(errorSpy)).toEqual([]);
  });

  it('never echoes a raw mode, block-signal or key value', () => {
    process.env.PLAY_INTEGRITY_MODE = 'enfroce-typo-raw';
    process.env.PLAY_INTEGRITY_BLOCK_SIGNALS =
      'PLAY_PROTECT_HIGH_RISK,made-up-raw-signal';
    process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON = '{not json raw-key-text';
    runHttpBootstrapPreflight();
    const written = JSON.stringify([logSpy.mock.calls, errorSpy.mock.calls]);
    expect(written).toContain(
      'play-integrity mode=shadow config=unrecognized decoder=unconfigured',
    );
    expect(written).toContain(
      'play-integrity block-signals=PLAY_PROTECT_HIGH_RISK unrecognized=1',
    );
    expect(written).not.toContain('enfroce-typo-raw');
    expect(written).not.toContain('made-up-raw-signal');
    expect(written).not.toContain('raw-key-text');
  });

  it('every line it writes is a single greppable line', () => {
    process.env.PLAY_INTEGRITY_MODE = 'require';
    runHttpBootstrapPreflight();
    for (const line of [...lines(logSpy), ...lines(errorSpy)]) {
      expect(line).not.toContain('\n');
    }
  });

  it('runs from the HTTP entry point only, never the worker', () => {
    const read = (file: string) =>
      readFileSync(join(__dirname, '..', file), 'utf8');
    expect(read('main.ts')).toMatch(/runHttpBootstrapPreflight\(\);/);
    expect(read('worker.ts')).not.toContain('runHttpBootstrapPreflight');
  });

  it('is not part of the shared preflight the worker runs', () => {
    runBootstrapPreflight();
    expect(
      lines(logSpy).filter((line) => line.startsWith('play-integrity')),
    ).toEqual([]);
  });
});
