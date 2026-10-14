import { assertNestProcessRole } from './process-role';

/**
 * The cron-ownership boot check (migration program P1, amendment A1.20).
 * The legacy money crons have no lock and run unless CRON_ENABLED is the
 * literal 'false', so an API process started without it would double-run them
 * beside the worker. NEST_PROCESS_ROLE lets a deployment declare what each
 * process is, and the shared preflight then refuses to start a process whose
 * settings contradict its role. Unset, nothing is checked.
 */
const API_OK = {
  NEST_PROCESS_ROLE: 'api',
  CRON_ENABLED: 'false',
  TELEGRAM_POLLER_ENABLED: 'false',
  DEPLOY_ENV: 'preview',
};

const WORKER_OK = {
  NEST_PROCESS_ROLE: 'worker',
  SCHEDULER_OWNER_NAME: 'gogocash-nest-worker-preview',
  DEPLOY_ENV: 'preview',
};

function refusal(
  entryPoint: 'api' | 'worker',
  env: Record<string, string | undefined>,
): string {
  try {
    assertNestProcessRole(entryPoint, env);
  } catch (error) {
    return (error as Error).message;
  }
  return '';
}

describe('assertNestProcessRole', () => {
  describe('inert by default', () => {
    it.each([
      {},
      { NEST_PROCESS_ROLE: '' },
      { NEST_PROCESS_ROLE: '   ' },
      // Today's Railway gogocash-api-preview: crons on (unset), poller on.
      { RAILWAY_ENVIRONMENT_NAME: 'preview' },
      { CRON_ENABLED: 'true', TELEGRAM_POLLER_ENABLED: 'true' },
    ])(
      'given no role (%j) > then never refuses, on either entry point',
      (env) => {
        expect(() => assertNestProcessRole('api', env)).not.toThrow();
        expect(() => assertNestProcessRole('worker', env)).not.toThrow();
      },
    );
  });

  it.each(['web', 'API', ' api', 'api ', 'worker,api', 'cron'])(
    'given the unknown role %j > then refuses, naming the two literals',
    (role) => {
      expect(refusal('api', { ...API_OK, NEST_PROCESS_ROLE: role })).toMatch(
        /NEST_PROCESS_ROLE must be the literal api or worker/,
      );
    },
  );

  it('given a role that is not this entry point > then refuses on both sides', () => {
    expect(refusal('worker', API_OK)).toMatch(
      /NEST_PROCESS_ROLE=api does not match the worker entry point \(dist\/worker\)/,
    );
    expect(refusal('api', WORKER_OK)).toMatch(
      /NEST_PROCESS_ROLE=worker does not match the api entry point \(dist\/main\)/,
    );
  });

  describe('api role', () => {
    it('given both switches exactly false and a deployment environment > then starts', () => {
      expect(() => assertNestProcessRole('api', API_OK)).not.toThrow();
      expect(() =>
        assertNestProcessRole('api', {
          ...API_OK,
          DEPLOY_ENV: undefined,
          RAILWAY_ENVIRONMENT_NAME: 'production',
        }),
      ).not.toThrow();
    });

    it.each([
      [
        'CRON_ENABLED unset (legacy crons default on)',
        { CRON_ENABLED: undefined },
      ],
      ['CRON_ENABLED=true', { CRON_ENABLED: 'true' }],
      [
        'CRON_ENABLED=FALSE (only the literal false stops them)',
        { CRON_ENABLED: 'FALSE' },
      ],
      ['CRON_ENABLED=" false"', { CRON_ENABLED: ' false' }],
    ])(
      'given %s > then refuses, naming CRON_ENABLED=false',
      (_label, override) => {
        const message = refusal('api', { ...API_OK, ...override });
        expect(message).toContain('CRON_ENABLED=false');
        expect(message).not.toContain('TELEGRAM_POLLER_ENABLED=false');
      },
    );

    it.each([
      ['unset', undefined],
      ['true', 'true'],
      ['False', 'False'],
    ])(
      'given TELEGRAM_POLLER_ENABLED %s > then refuses, naming it',
      (_label, value) => {
        expect(
          refusal('api', { ...API_OK, TELEGRAM_POLLER_ENABLED: value }),
        ).toContain('TELEGRAM_POLLER_ENABLED=false');
      },
    );

    it('given both wrong > then names both in one refusal, never their values', () => {
      const message = refusal('api', {
        ...API_OK,
        CRON_ENABLED: 'yes-please-value',
        TELEGRAM_POLLER_ENABLED: 'on-value',
      });
      expect(message).toBe(
        'Refusing to start: NEST_PROCESS_ROLE=api requires CRON_ENABLED=false, TELEGRAM_POLLER_ENABLED=false.',
      );
      expect(message).not.toMatch(/yes-please-value|on-value/);
    });

    it('given no deployment environment at all > then refuses, naming DEPLOY_ENV', () => {
      expect(refusal('api', { ...API_OK, DEPLOY_ENV: undefined })).toContain(
        'DEPLOY_ENV (or RAILWAY_ENVIRONMENT_NAME)',
      );
    });
  });

  describe('worker role (not held to the API rule)', () => {
    it('given crons on and an owner name > then starts, with the poller either way', () => {
      expect(() => assertNestProcessRole('worker', WORKER_OK)).not.toThrow();
      expect(() =>
        assertNestProcessRole('worker', {
          ...WORKER_OK,
          CRON_ENABLED: 'true',
          TELEGRAM_POLLER_ENABLED: 'true',
        }),
      ).not.toThrow();
      expect(() =>
        assertNestProcessRole('worker', {
          NEST_PROCESS_ROLE: 'worker',
          RAILWAY_SERVICE_NAME: 'gogocash-worker',
          RAILWAY_ENVIRONMENT_NAME: 'production',
        }),
      ).not.toThrow();
    });

    it('given crons on and no owner name > then refuses: it would run the money crons without a heartbeat', () => {
      expect(
        refusal('worker', { ...WORKER_OK, SCHEDULER_OWNER_NAME: undefined }),
      ).toContain('SCHEDULER_OWNER_NAME (or RAILWAY_SERVICE_NAME)');
      expect(
        refusal('worker', {
          ...WORKER_OK,
          SCHEDULER_OWNER_NAME: 'not a token',
        }),
      ).toContain('SCHEDULER_OWNER_NAME (or RAILWAY_SERVICE_NAME)');
    });

    it('given crons off > then needs no owner name', () => {
      expect(() =>
        assertNestProcessRole('worker', {
          ...WORKER_OK,
          SCHEDULER_OWNER_NAME: undefined,
          CRON_ENABLED: 'false',
        }),
      ).not.toThrow();
    });

    it('given no deployment environment at all > then refuses, naming DEPLOY_ENV', () => {
      expect(
        refusal('worker', { ...WORKER_OK, DEPLOY_ENV: undefined }),
      ).toContain('DEPLOY_ENV (or RAILWAY_ENVIRONMENT_NAME)');
    });
  });
});
