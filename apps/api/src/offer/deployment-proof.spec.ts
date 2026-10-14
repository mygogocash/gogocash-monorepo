import {
  DEPLOYMENT_REVISION_HEADER,
  DEPLOYMENT_REVISION_SCHEMA,
  getDeploymentProofIfAvailable,
  resolveDeploymentProof,
} from './deployment-proof';

describe('resolveDeploymentProof', () => {
  it('uses one stable response-header contract for revision binding', () => {
    expect(DEPLOYMENT_REVISION_HEADER).toBe('X-GoGoCash-Deployment-Revision');
  });

  it.each(['dev', 'staging', 'preview'])(
    'returns the exact Railway %s environment and full deployed revision',
    (environment) => {
      expect(
        resolveDeploymentProof({
          RAILWAY_ENVIRONMENT_NAME: environment,
          RAILWAY_GIT_COMMIT_SHA: 'A'.repeat(40),
        }),
      ).toEqual({
        schema: DEPLOYMENT_REVISION_SCHEMA,
        environment,
        revision: 'a'.repeat(40),
      });
    },
  );

  it.each([
    ['missing revision', { RAILWAY_ENVIRONMENT_NAME: 'dev' }],
    ['missing environment', { RAILWAY_GIT_COMMIT_SHA: 'a'.repeat(40) }],
    [
      'generic fallback pair only',
      { APP_ENV: 'dev', COMMIT_SHA: 'a'.repeat(40) },
    ],
    [
      'alternate generic fallback pair only',
      { GOGOCASH_ENV: 'staging', GIT_COMMIT_SHA: 'a'.repeat(40) },
    ],
    [
      'short revision',
      {
        RAILWAY_ENVIRONMENT_NAME: 'dev',
        RAILWAY_GIT_COMMIT_SHA: 'abc123',
      },
    ],
    [
      'production environment',
      {
        RAILWAY_ENVIRONMENT_NAME: 'production',
        RAILWAY_GIT_COMMIT_SHA: 'a'.repeat(40),
      },
    ],
    [
      'blank Railway values with populated generic fallbacks',
      {
        RAILWAY_ENVIRONMENT_NAME: ' ',
        RAILWAY_GIT_COMMIT_SHA: '',
        APP_ENV: 'dev',
        COMMIT_SHA: 'a'.repeat(40),
      },
    ],
  ])('fails closed for %s', (_label, environment) => {
    let thrown: unknown;
    try {
      resolveDeploymentProof(environment);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      message: 'Deployment proof is unavailable',
    });
    expect((thrown as { getStatus: () => number }).getStatus()).toBe(503);
  });

  it('ignores generic metadata when the exact Railway pair is valid', () => {
    expect(
      resolveDeploymentProof({
        RAILWAY_ENVIRONMENT_NAME: 'dev',
        RAILWAY_GIT_COMMIT_SHA: 'a'.repeat(40),
        APP_ENV: 'production',
        COMMIT_SHA: 'b'.repeat(40),
      }),
    ).toMatchObject({ environment: 'dev', revision: 'a'.repeat(40) });
  });

  /**
   * P1 step 3: a host that is not Railway states the same pair under the
   * platform-neutral names (common/platform-identity.ts). Generic metadata
   * still never counts, and a pair that disagrees with Railway's refuses.
   */
  describe('platform-neutral names (DEPLOY_ENV / DEPLOY_REVISION)', () => {
    it.each(['dev', 'staging', 'preview'])(
      'returns the %s environment and revision a non-Railway host states',
      (environment) => {
        expect(
          resolveDeploymentProof({
            DEPLOY_ENV: environment,
            DEPLOY_REVISION: 'A'.repeat(40),
          }),
        ).toEqual({
          schema: DEPLOYMENT_REVISION_SCHEMA,
          environment,
          revision: 'a'.repeat(40),
        });
      },
    );

    it('accepts both pairs when they agree', () => {
      expect(
        resolveDeploymentProof({
          DEPLOY_ENV: 'preview',
          DEPLOY_REVISION: 'a'.repeat(40),
          RAILWAY_ENVIRONMENT_NAME: 'preview',
          RAILWAY_GIT_COMMIT_SHA: 'a'.repeat(40),
        }),
      ).toMatchObject({ environment: 'preview', revision: 'a'.repeat(40) });
    });

    it.each([
      [
        'a production DEPLOY_ENV',
        { DEPLOY_ENV: 'production', DEPLOY_REVISION: 'a'.repeat(40) },
      ],
      [
        'a DEPLOY_ENV that disagrees with Railway',
        {
          DEPLOY_ENV: 'preview',
          RAILWAY_ENVIRONMENT_NAME: 'production',
          RAILWAY_GIT_COMMIT_SHA: 'a'.repeat(40),
        },
      ],
      [
        'a DEPLOY_REVISION that disagrees with Railway',
        {
          RAILWAY_ENVIRONMENT_NAME: 'preview',
          RAILWAY_GIT_COMMIT_SHA: 'a'.repeat(40),
          DEPLOY_REVISION: 'b'.repeat(40),
        },
      ],
      [
        'a short DEPLOY_REVISION',
        { DEPLOY_ENV: 'preview', DEPLOY_REVISION: 'abc123' },
      ],
    ])('fails closed for %s', (_label, environment) => {
      expect(getDeploymentProofIfAvailable(environment)).toBeNull();
      expect(() => resolveDeploymentProof(environment)).toThrow(
        'Deployment proof is unavailable',
      );
    });
  });

  it('returns no response-header proof for production or invalid Railway metadata', () => {
    expect(
      getDeploymentProofIfAvailable({
        RAILWAY_ENVIRONMENT_NAME: 'production',
        RAILWAY_GIT_COMMIT_SHA: 'a'.repeat(40),
      }),
    ).toBeNull();
    expect(
      getDeploymentProofIfAvailable({
        RAILWAY_ENVIRONMENT_NAME: 'preview',
        RAILWAY_GIT_COMMIT_SHA: 'short',
      }),
    ).toBeNull();
  });
});
