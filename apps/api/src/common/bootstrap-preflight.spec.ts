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
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(Logger, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  function loggedLines(): string[] {
    return logSpy.mock.calls
      .filter(([, context]) => context === 'Bootstrap')
      .map(([message]) => String(message));
  }

  it('given a boot > then logs the scheduler ownership audit line', () => {
    runBootstrapPreflight('api');
    expect(loggedLines()).toEqual(
      expect.arrayContaining([expect.stringContaining('scheduler-ownership')]),
    );
  });

  it('given a boot > then logs the payout validation mode', () => {
    runBootstrapPreflight('api');
    expect(loggedLines()).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^payout-validation mode=(enforce|shadow) config=(unset|empty|known|unrecognized)$/,
        ),
      ]),
    );
  });

  it('given a boot > then logs the Mongo appName the process announces (#3015)', () => {
    runBootstrapPreflight('api');
    expect(loggedLines()).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^mongo app-name=\S+ source=(uri|override|railway|cloudrun|local)$/,
        ),
      ]),
    );
  });

  it('each entry point names itself, so the role check knows which process it guards', () => {
    const read = (file: string) =>
      readFileSync(join(__dirname, '..', file), 'utf8');
    expect(read('main.ts')).toMatch(/runBootstrapPreflight\('api'\);/);
    expect(read('worker.ts')).toMatch(/runBootstrapPreflight\('worker'\);/);
  });

  it('given a boot > then every audit line is a single greppable line', () => {
    runBootstrapPreflight('api');
    const lines = loggedLines();
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines) {
      expect(line).not.toContain('\n');
    }
  });

  /**
   * The cron-ownership boot check (common/process-role.ts): with
   * NEST_PROCESS_ROLE set, a process whose settings contradict its role does
   * not start. Unset, both entry points boot exactly as before.
   */
  describe('NEST_PROCESS_ROLE', () => {
    const NAMES = [
      'NEST_PROCESS_ROLE',
      'CRON_ENABLED',
      'TELEGRAM_POLLER_ENABLED',
      'DEPLOY_ENV',
      'SCHEDULER_OWNER_NAME',
    ] as const;
    const saved: Record<string, string | undefined> = {};

    beforeEach(() => {
      for (const name of NAMES) {
        saved[name] = process.env[name];
        delete process.env[name];
      }
    });

    afterEach(() => {
      for (const name of NAMES) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    });

    it('given no role > then both entry points boot with crons and poller defaults untouched', () => {
      expect(() => runBootstrapPreflight('api')).not.toThrow();
      expect(() => runBootstrapPreflight('worker')).not.toThrow();
    });

    it('given NEST_PROCESS_ROLE=api with the legacy crons on > then refuses before any audit line', () => {
      process.env.NEST_PROCESS_ROLE = 'api';
      process.env.DEPLOY_ENV = 'preview';
      process.env.TELEGRAM_POLLER_ENABLED = 'false';
      expect(() => runBootstrapPreflight('api')).toThrow(
        'NEST_PROCESS_ROLE=api requires CRON_ENABLED=false',
      );
      expect(loggedLines()).toEqual([]);
    });

    it('given NEST_PROCESS_ROLE=api on the worker entry point > then refuses', () => {
      process.env.NEST_PROCESS_ROLE = 'api';
      expect(() => runBootstrapPreflight('worker')).toThrow(
        'does not match the worker entry point',
      );
    });

    it('given a satisfied api role > then boots and the identity line names the role', () => {
      process.env.NEST_PROCESS_ROLE = 'api';
      process.env.DEPLOY_ENV = 'preview';
      process.env.CRON_ENABLED = 'false';
      process.env.TELEGRAM_POLLER_ENABLED = 'false';
      runBootstrapPreflight('api');
      expect(loggedLines()).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^platform-identity .* process_role=api$/),
          expect.stringMatching(/^scheduler-ownership legacy_crons=off /),
        ]),
      );
    });
  });

  /**
   * Migration program P1 step 4: a LEGACY_CRON_DISABLED_JOBS entry that names
   * no job would leave the job it meant running beside its new owner, so the
   * shared preflight refuses to start instead.
   */
  describe('LEGACY_CRON_DISABLED_JOBS', () => {
    const saved = process.env.LEGACY_CRON_DISABLED_JOBS;
    afterEach(() => {
      if (saved === undefined) delete process.env.LEGACY_CRON_DISABLED_JOBS;
      else process.env.LEGACY_CRON_DISABLED_JOBS = saved;
    });

    it('given an unknown id > then refuses to start before any audit line', () => {
      process.env.LEGACY_CRON_DISABLED_JOBS = 'daily_point';
      expect(() => runBootstrapPreflight('api')).toThrow(
        /LEGACY_CRON_DISABLED_JOBS.*daily_point/,
      );
      expect(loggedLines()).toEqual([]);
    });

    it('given known ids > then boots and the ownership line lists them', () => {
      process.env.LEGACY_CRON_DISABLED_JOBS = 'daily_points';
      runBootstrapPreflight('api');
      expect(loggedLines()).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/ legacy_cron_disabled=daily_points$/),
        ]),
      );
    });
  });

  /**
   * Migration program P1 step 3 (common/platform-identity.ts). Both entry
   * points share the check, because the worker runs the jobs whose QA and
   * production guards read the identity.
   */
  describe('platform-neutral deployment identity', () => {
    const NAMES = [
      'DEPLOY_ENV',
      'DEPLOY_REVISION',
      'RAILWAY_ENVIRONMENT_NAME',
      'RAILWAY_GIT_COMMIT_SHA',
    ] as const;
    const saved: Record<string, string | undefined> = {};

    beforeEach(() => {
      for (const name of NAMES) {
        saved[name] = process.env[name];
        delete process.env[name];
      }
    });

    afterEach(() => {
      for (const name of NAMES) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    });

    it('given Railway names only > then no platform-identity line (Railway logs unchanged)', () => {
      process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
      process.env.RAILWAY_GIT_COMMIT_SHA = 'a'.repeat(40);
      runBootstrapPreflight('api');
      expect(
        loggedLines().filter((line) => line.startsWith('platform-identity')),
      ).toEqual([]);
    });

    it('given DEPLOY_ENV and DEPLOY_REVISION > then states which name decided', () => {
      process.env.DEPLOY_ENV = 'preview';
      process.env.DEPLOY_REVISION = 'a'.repeat(40);
      runBootstrapPreflight('api');
      expect(loggedLines()).toEqual(
        expect.arrayContaining([
          'platform-identity env_source=deploy revision_source=deploy scheduler_owner_source=unset expected_scheduler_owner=unset process_role=unset',
        ]),
      );
    });

    it('given a DEPLOY_ENV that disagrees with Railway > then boots and warns once, naming variables only', () => {
      const warnSpy = jest
        .spyOn(Logger, 'warn')
        .mockImplementation(() => undefined);
      try {
        process.env.DEPLOY_ENV = 'preview-secret-looking-value';
        process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
        expect(() => runBootstrapPreflight('api')).not.toThrow();
        const warnings = warnSpy.mock.calls
          .filter(([, context]) => context === 'Bootstrap')
          .map(([message]) => String(message));
        expect(warnings).toEqual([
          expect.stringContaining(
            'DEPLOY_ENV disagrees with RAILWAY_ENVIRONMENT_NAME',
          ),
        ]);
        expect(warnings[0]).not.toContain('preview-secret-looking-value');
        expect(loggedLines()).toEqual(
          expect.arrayContaining([
            expect.stringContaining('scheduler-ownership'),
          ]),
        );
      } finally {
        warnSpy.mockRestore();
      }
    });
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
    'REWARDED_ADS_PERMIT_ISSUANCE_PAUSED',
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

  it('states whether rewarded-ad permit issuance is paused (#3011)', () => {
    runHttpBootstrapPreflight();
    expect(lines(logSpy)).toContain(
      'rewarded-ads permit-issuance=open config=unset',
    );

    logSpy.mockClear();
    process.env.REWARDED_ADS_PERMIT_ISSUANCE_PAUSED = '1';
    runHttpBootstrapPreflight();
    expect(lines(logSpy)).toContain(
      'rewarded-ads permit-issuance=paused config=1',
    );
  });

  it('states inbound-hold and db-shadow switches OFF by default (#3011)', () => {
    runHttpBootstrapPreflight();
    expect(lines(logSpy)).toContain('inbound-hold mode=off config=unset');
    expect(lines(logSpy)).toContain('db-shadow mode=off config=unset');

    logSpy.mockClear();
    process.env.INBOUND_HOLD_ENABLED = '1';
    process.env.DB_SHADOW = 'postgres';
    runHttpBootstrapPreflight();
    expect(lines(logSpy)).toContain('inbound-hold mode=on config=1');
    expect(lines(logSpy)).toContain('db-shadow mode=on config=postgres');
  });

  it('runs from the HTTP entry point only, never the worker', () => {
    const read = (file: string) =>
      readFileSync(join(__dirname, '..', file), 'utf8');
    expect(read('main.ts')).toMatch(/runHttpBootstrapPreflight\(\);/);
    expect(read('worker.ts')).not.toContain('runHttpBootstrapPreflight');
  });

  it('is not part of the shared preflight the worker runs', () => {
    runBootstrapPreflight('worker');
    expect(
      lines(logSpy).filter(
        (line) =>
          line.startsWith('play-integrity') || line.startsWith('rewarded-ads'),
      ),
    ).toEqual([]);
  });
});

/**
 * Migration P1 driver write fence (LEGACY_WRITE_FENCE[_MODE]). The boot check
 * refuses a malformed fence before any audit line, and the describe line
 * appears only when the fence is configured. Saves and restores its own keys.
 */
describe('runBootstrapPreflight LEGACY_WRITE_FENCE', () => {
  const FENCE_KEYS = ['LEGACY_WRITE_FENCE', 'LEGACY_WRITE_FENCE_MODE'] as const;
  let savedFence: Array<[string, string | undefined]> = [];
  let bootLog: jest.SpyInstance;

  beforeEach(() => {
    savedFence = FENCE_KEYS.map((key) => [key, process.env[key]]);
    for (const key of FENCE_KEYS) delete process.env[key];
    bootLog = jest.spyOn(Logger, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    bootLog.mockRestore();
    for (const [key, value] of savedFence) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function bootLines(): string[] {
    return bootLog.mock.calls
      .filter(([, context]) => context === 'Bootstrap')
      .map(([message]) => String(message));
  }

  it('given both unset > then logs no write-fence line and keeps the audit lines', () => {
    runBootstrapPreflight('api');
    expect(
      bootLines().filter((line) => line.startsWith('write-fence ')),
    ).toEqual([]);
    expect(bootLines()).toEqual(
      expect.arrayContaining([expect.stringContaining('scheduler-ownership')]),
    );
  });

  it('given MODE=ENFORCE > then throws before any audit line', () => {
    process.env.LEGACY_WRITE_FENCE = 'countries';
    process.env.LEGACY_WRITE_FENCE_MODE = 'ENFORCE';
    expect(() => runBootstrapPreflight('api')).toThrow('Refusing to start');
    expect(bootLines()).toEqual([]);
  });

  it('given a non-W1 collection with MODE=report > then throws', () => {
    process.env.LEGACY_WRITE_FENCE = 'users';
    process.env.LEGACY_WRITE_FENCE_MODE = 'report';
    expect(() => runBootstrapPreflight('api')).toThrow(
      'unknown collection(s) users',
    );
  });

  it('given a list without a mode > then throws', () => {
    process.env.LEGACY_WRITE_FENCE = 'countries';
    expect(() => runBootstrapPreflight('worker')).toThrow(
      'LEGACY_WRITE_FENCE_MODE must be set',
    );
  });

  it('given report on market_home_layout > then logs the describe line on both entry points', () => {
    process.env.LEGACY_WRITE_FENCE = 'market_home_layout';
    process.env.LEGACY_WRITE_FENCE_MODE = 'report';
    runBootstrapPreflight('api');
    runBootstrapPreflight('worker');
    expect(
      bootLines().filter(
        (line) =>
          line === 'write-fence mode=report collections=market_home_layout',
      ),
    ).toHaveLength(2);
  });
});
