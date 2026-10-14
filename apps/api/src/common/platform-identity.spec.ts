import {
  describeDeployIdentityConflicts,
  describePlatformIdentity,
  deployEnvironmentLabel,
  deployRevisionLabel,
  resolveDeployEnvironment,
  resolveDeployRevision,
  resolveExpectedSchedulerOwner,
  resolveNestProcessRole,
  resolveSchedulerOwnerName,
} from './platform-identity';

const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);

/**
 * P1 step 3: DEPLOY_ENV and DEPLOY_REVISION are the platform-neutral names for
 * what Railway injects as RAILWAY_ENVIRONMENT_NAME and RAILWAY_GIT_COMMIT_SHA.
 * Every reader keeps its own normalization, so the helper hands back the raw
 * value of the variable that decided, and a host with only the Railway names
 * must read exactly what it read before this module existed.
 */
describe('resolveDeployEnvironment', () => {
  it.each([
    ['unset', {}, undefined],
    ['blank', { RAILWAY_ENVIRONMENT_NAME: '' }, ''],
    ['whitespace', { RAILWAY_ENVIRONMENT_NAME: '  ' }, '  '],
    ['padded', { RAILWAY_ENVIRONMENT_NAME: ' preview ' }, ' preview '],
    ['mixed case', { RAILWAY_ENVIRONMENT_NAME: 'Production' }, 'Production'],
  ])(
    'given only RAILWAY_ENVIRONMENT_NAME %s > then returns the raw Railway value untouched',
    (_label, env, expected) => {
      expect(resolveDeployEnvironment(env).value).toBe(expected);
    },
  );

  it('given only DEPLOY_ENV > then DEPLOY_ENV decides, raw', () => {
    expect(resolveDeployEnvironment({ DEPLOY_ENV: ' preview ' })).toEqual({
      value: ' preview ',
      source: 'deploy',
    });
  });

  it('given a blank DEPLOY_ENV > then it counts as unset and the Railway value decides', () => {
    expect(
      resolveDeployEnvironment({
        DEPLOY_ENV: '   ',
        RAILWAY_ENVIRONMENT_NAME: 'production',
      }),
    ).toEqual({ value: 'production', source: 'railway' });
    expect(resolveDeployEnvironment({ DEPLOY_ENV: '' })).toEqual({
      value: undefined,
      source: 'unset',
    });
  });

  it('given both names agreeing > then the Railway value is returned as before', () => {
    expect(
      resolveDeployEnvironment({
        DEPLOY_ENV: 'preview',
        RAILWAY_ENVIRONMENT_NAME: ' preview',
      }),
    ).toEqual({ value: ' preview', source: 'both' });
  });

  it.each([
    ['different names', 'preview', 'production'],
    ['a case-only difference', 'Production', 'production'],
  ])(
    'given %s > then a conflict with no value, so every reader fails closed',
    (_label, deploy, railway) => {
      expect(
        resolveDeployEnvironment({
          DEPLOY_ENV: deploy,
          RAILWAY_ENVIRONMENT_NAME: railway,
        }),
      ).toEqual({ value: undefined, source: 'conflict' });
    },
  );

  it('never reads generic fallbacks (APP_ENV, NODE_ENV, RAILWAY_ENVIRONMENT)', () => {
    expect(
      resolveDeployEnvironment({
        APP_ENV: 'staging',
        NODE_ENV: 'production',
        RAILWAY_ENVIRONMENT: 'preview',
      }),
    ).toEqual({ value: undefined, source: 'unset' });
  });
});

describe('resolveDeployRevision', () => {
  it('given only RAILWAY_GIT_COMMIT_SHA > then returns it raw', () => {
    expect(
      resolveDeployRevision({
        RAILWAY_GIT_COMMIT_SHA: ` ${SHA.toUpperCase()}`,
      }),
    ).toEqual({ value: ` ${SHA.toUpperCase()}`, source: 'railway' });
  });

  it('given only DEPLOY_REVISION > then DEPLOY_REVISION decides', () => {
    expect(resolveDeployRevision({ DEPLOY_REVISION: SHA })).toEqual({
      value: SHA,
      source: 'deploy',
    });
  });

  it('given the two disagreeing > then a conflict with no value', () => {
    expect(
      resolveDeployRevision({
        DEPLOY_REVISION: SHA,
        RAILWAY_GIT_COMMIT_SHA: OTHER_SHA,
      }),
    ).toEqual({ value: undefined, source: 'conflict' });
  });

  it('never reads COMMIT_SHA, GIT_COMMIT_SHA or GITHUB_SHA', () => {
    expect(
      resolveDeployRevision({
        COMMIT_SHA: SHA,
        GIT_COMMIT_SHA: SHA,
        GITHUB_SHA: SHA,
      }),
    ).toEqual({ value: undefined, source: 'unset' });
  });
});

/**
 * Metadata labels (log, trace and analytics-event labels) never gate behaviour,
 * so they never fail closed. The Railway name wins when set, then the DEPLOY_*
 * name, then the raw Railway value exactly as it is: a host with no DEPLOY_*
 * name reads what it read before, and a conflict keeps Railway's value.
 */
describe('deployEnvironmentLabel', () => {
  it.each([
    ['padded', ' Production ', ' Production '],
    ['mixed case', 'Staging', 'Staging'],
  ])(
    'given only RAILWAY_ENVIRONMENT_NAME (%s) > then returns the raw Railway value',
    (_label, railway, expected) => {
      expect(
        deployEnvironmentLabel({ RAILWAY_ENVIRONMENT_NAME: railway }),
      ).toBe(expected);
    },
  );

  it('given only DEPLOY_ENV > then returns it raw', () => {
    expect(deployEnvironmentLabel({ DEPLOY_ENV: ' preview ' })).toBe(
      ' preview ',
    );
  });

  it('given both names equal once trimmed > then returns the Railway value raw', () => {
    expect(
      deployEnvironmentLabel({
        DEPLOY_ENV: 'preview',
        RAILWAY_ENVIRONMENT_NAME: ' preview',
      }),
    ).toBe(' preview');
  });

  it.each([
    ['different names', 'preview', 'production'],
    ['a case-only difference', 'Production', 'production'],
  ])(
    'given %s > then keeps the Railway value, never a blank label',
    (_label, deploy, railway) => {
      expect(
        deployEnvironmentLabel({
          DEPLOY_ENV: deploy,
          RAILWAY_ENVIRONMENT_NAME: railway,
        }),
      ).toBe(railway);
    },
  );

  it.each([
    ['an empty', ''],
    ['a whitespace', '  '],
  ])(
    'given %s Railway name and DEPLOY_ENV > then DEPLOY_ENV decides',
    (_label, railway) => {
      expect(
        deployEnvironmentLabel({
          DEPLOY_ENV: 'preview',
          RAILWAY_ENVIRONMENT_NAME: railway,
        }),
      ).toBe('preview');
    },
  );

  it('given a blank DEPLOY_ENV and no Railway name > then nothing is set', () => {
    expect(deployEnvironmentLabel({ DEPLOY_ENV: '   ' })).toBeUndefined();
  });

  it('given neither name > then undefined', () => {
    expect(deployEnvironmentLabel({})).toBeUndefined();
  });

  it.each([
    ['an empty', ''],
    ['a whitespace', '  '],
  ])(
    'given %s Railway name and no DEPLOY_ENV > then the blank Railway value, raw, as before',
    (_label, railway) => {
      expect(
        deployEnvironmentLabel({ RAILWAY_ENVIRONMENT_NAME: railway }),
      ).toBe(railway);
    },
  );

  it('never reads generic fallbacks (APP_ENV, NODE_ENV, RAILWAY_ENVIRONMENT)', () => {
    expect(
      deployEnvironmentLabel({
        APP_ENV: 'staging',
        NODE_ENV: 'production',
        RAILWAY_ENVIRONMENT: 'preview',
      }),
    ).toBeUndefined();
  });
});

describe('deployRevisionLabel', () => {
  it('given only RAILWAY_GIT_COMMIT_SHA (padded, mixed case) > then returns it raw', () => {
    expect(
      deployRevisionLabel({ RAILWAY_GIT_COMMIT_SHA: ` ${SHA.toUpperCase()}` }),
    ).toBe(` ${SHA.toUpperCase()}`);
  });

  it('given only DEPLOY_REVISION > then returns it', () => {
    expect(deployRevisionLabel({ DEPLOY_REVISION: SHA })).toBe(SHA);
  });

  it('given both equal once trimmed > then returns the Railway value raw', () => {
    expect(
      deployRevisionLabel({
        DEPLOY_REVISION: SHA,
        RAILWAY_GIT_COMMIT_SHA: ` ${SHA}`,
      }),
    ).toBe(` ${SHA}`);
  });

  it('given both different > then keeps the Railway value, never a blank label', () => {
    expect(
      deployRevisionLabel({
        DEPLOY_REVISION: SHA,
        RAILWAY_GIT_COMMIT_SHA: OTHER_SHA,
      }),
    ).toBe(OTHER_SHA);
  });

  it('given a blank Railway SHA and DEPLOY_REVISION > then DEPLOY_REVISION decides', () => {
    expect(
      deployRevisionLabel({
        DEPLOY_REVISION: SHA,
        RAILWAY_GIT_COMMIT_SHA: '',
      }),
    ).toBe(SHA);
  });

  it('given neither name > then undefined', () => {
    expect(deployRevisionLabel({})).toBeUndefined();
  });

  it('given a blank Railway SHA and no DEPLOY_REVISION > then the blank value, raw, as before', () => {
    expect(deployRevisionLabel({ RAILWAY_GIT_COMMIT_SHA: ' ' })).toBe(' ');
  });

  it('never reads COMMIT_SHA, GIT_COMMIT_SHA or GITHUB_SHA', () => {
    expect(
      deployRevisionLabel({
        COMMIT_SHA: SHA,
        GIT_COMMIT_SHA: SHA,
        GITHUB_SHA: SHA,
      }),
    ).toBeUndefined();
  });
});

describe('describeDeployIdentityConflicts', () => {
  it('given today’s Railway env (no DEPLOY_* names) > then nothing to report', () => {
    expect(
      describeDeployIdentityConflicts({
        RAILWAY_ENVIRONMENT_NAME: 'production',
        RAILWAY_GIT_COMMIT_SHA: SHA,
      }),
    ).toBeNull();
    expect(describeDeployIdentityConflicts({})).toBeNull();
  });

  it('given agreeing or Railway-free names > then nothing to report', () => {
    expect(
      describeDeployIdentityConflicts({
        DEPLOY_ENV: 'preview',
        DEPLOY_REVISION: SHA,
        RAILWAY_ENVIRONMENT_NAME: 'preview',
        RAILWAY_GIT_COMMIT_SHA: SHA,
      }),
    ).toBeNull();
    expect(
      describeDeployIdentityConflicts({
        DEPLOY_ENV: 'preview',
        DEPLOY_REVISION: SHA,
      }),
    ).toBeNull();
  });

  it('given a disagreement > then one warning line, naming the variables and never their values', () => {
    const line = describeDeployIdentityConflicts({
      DEPLOY_ENV: 'preview-secret-looking-value',
      RAILWAY_ENVIRONMENT_NAME: 'production',
      DEPLOY_REVISION: SHA,
      RAILWAY_GIT_COMMIT_SHA: OTHER_SHA,
    });
    expect(line).toContain(
      'DEPLOY_ENV disagrees with RAILWAY_ENVIRONMENT_NAME',
    );
    expect(line).toContain(
      'DEPLOY_REVISION disagrees with RAILWAY_GIT_COMMIT_SHA',
    );
    expect(line).toContain('identity readers fail closed');
    expect(line).not.toContain('\n');
    expect(line).not.toContain('preview-secret-looking-value');
    expect(line).not.toContain('production');
    expect(line).not.toContain(SHA);
    expect(line).not.toContain(OTHER_SHA);
  });
});

describe('describePlatformIdentity', () => {
  it('given none of the new names > then no boot line at all (Railway logs stay byte-identical)', () => {
    expect(
      describePlatformIdentity({
        RAILWAY_ENVIRONMENT_NAME: 'production',
        RAILWAY_GIT_COMMIT_SHA: SHA,
        RAILWAY_SERVICE_NAME: 'gogocash-api',
        CRON_ENABLED: 'false',
      }),
    ).toBeNull();
  });

  it('given a new name > then one greppable line of sources, never a value', () => {
    const line = describePlatformIdentity({
      DEPLOY_ENV: 'preview',
      DEPLOY_REVISION: SHA,
    });
    expect(line).toBe(
      'platform-identity env_source=deploy revision_source=deploy scheduler_owner_source=unset expected_scheduler_owner=unset process_role=unset',
    );
    expect(line).not.toContain(SHA);
  });

  it('given a disagreement > then the line names the conflict', () => {
    expect(
      describePlatformIdentity({
        DEPLOY_ENV: 'preview',
        RAILWAY_ENVIRONMENT_NAME: 'production',
      }),
    ).toBe(
      'platform-identity env_source=conflict revision_source=unset scheduler_owner_source=unset expected_scheduler_owner=unset process_role=unset',
    );
  });

  it('given only the scheduler owner names > then the line reports them, never the names', () => {
    const line = describePlatformIdentity({
      SCHEDULER_OWNER_NAME: 'gogocash-nest-worker-preview',
      SCHEDULER_EXPECTED_OWNER_NAME: 'gogocash-nest-worker-preview',
      RAILWAY_ENVIRONMENT_NAME: 'preview',
    });
    expect(line).toBe(
      'platform-identity env_source=railway revision_source=unset scheduler_owner_source=owner_name expected_scheduler_owner=set process_role=unset',
    );
    expect(line).not.toContain('gogocash-nest-worker-preview');
  });
});

/**
 * Migration program P1 step 2: the legacy-cron heartbeat is keyed by an owner
 * name. SCHEDULER_OWNER_NAME is the name any host sets; RAILWAY_SERVICE_NAME
 * stays the fallback, read exactly as before, so a Railway service that sets
 * nothing beats under the same document it always did.
 */
describe('resolveSchedulerOwnerName', () => {
  it.each([
    ['nothing set', {}, { name: '', source: 'unset' }],
    [
      'only RAILWAY_SERVICE_NAME (unchanged, trimmed, unvalidated)',
      { RAILWAY_SERVICE_NAME: ' gogocash worker ' },
      { name: 'gogocash worker', source: 'railway' },
    ],
    [
      'only SCHEDULER_OWNER_NAME',
      { SCHEDULER_OWNER_NAME: ' gogocash-nest-worker-preview ' },
      { name: 'gogocash-nest-worker-preview', source: 'owner_name' },
    ],
    [
      'both (SCHEDULER_OWNER_NAME wins)',
      {
        SCHEDULER_OWNER_NAME: 'gogocash-nest-worker',
        RAILWAY_SERVICE_NAME: 'gogocash-worker',
      },
      { name: 'gogocash-nest-worker', source: 'owner_name' },
    ],
    [
      'a blank SCHEDULER_OWNER_NAME (unset, so Railway decides)',
      { SCHEDULER_OWNER_NAME: '  ', RAILWAY_SERVICE_NAME: 'gogocash-worker' },
      { name: 'gogocash-worker', source: 'railway' },
    ],
  ])('given %s > then %j', (_label, env, expected) => {
    expect(resolveSchedulerOwnerName(env)).toEqual(expected);
  });

  it.each([
    'gogocash worker',
    'worker/1',
    'x'.repeat(129),
    'name\nwith-newline',
  ])(
    'given an invalid SCHEDULER_OWNER_NAME %j > then no name at all, never the Railway fallback',
    (raw) => {
      expect(
        resolveSchedulerOwnerName({
          SCHEDULER_OWNER_NAME: raw,
          RAILWAY_SERVICE_NAME: 'gogocash-worker',
        }),
      ).toEqual({ name: '', source: 'invalid' });
    },
  );
});

describe('resolveExpectedSchedulerOwner', () => {
  it.each([
    [{}, undefined],
    [{ SCHEDULER_EXPECTED_OWNER_NAME: '   ' }, undefined],
    [{ SCHEDULER_EXPECTED_OWNER_NAME: ' gogocash-worker ' }, 'gogocash-worker'],
    // Never derived from this service's own names: the watcher is not the owner.
    [
      { RAILWAY_SERVICE_NAME: 'gogocash-api', SCHEDULER_OWNER_NAME: 'x' },
      undefined,
    ],
  ])('given %j > then %j', (env, expected) => {
    expect(resolveExpectedSchedulerOwner(env)).toBe(expected);
  });
});

/**
 * The cron-ownership boot check's role (common/process-role.ts): the literal
 * `api` or `worker`; blank counts as unset, and anything else is invalid,
 * which the boot check refuses.
 */
describe('resolveNestProcessRole', () => {
  it.each([
    [{}, 'unset'],
    [{ NEST_PROCESS_ROLE: '  ' }, 'unset'],
    [{ NEST_PROCESS_ROLE: 'api' }, 'api'],
    [{ NEST_PROCESS_ROLE: 'worker' }, 'worker'],
    [{ NEST_PROCESS_ROLE: 'web' }, 'invalid'],
    [{ NEST_PROCESS_ROLE: ' api' }, 'invalid'],
  ])('given %j > then %s', (env, expected) => {
    expect(resolveNestProcessRole(env)).toBe(expected);
  });

  it('given a role > then the boot line reports it', () => {
    expect(
      describePlatformIdentity({
        NEST_PROCESS_ROLE: 'api',
        RAILWAY_ENVIRONMENT_NAME: 'preview',
      }),
    ).toBe(
      'platform-identity env_source=railway revision_source=unset scheduler_owner_source=unset expected_scheduler_owner=unset process_role=api',
    );
  });
});
