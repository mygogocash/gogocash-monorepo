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

  it.each(['dev', 'staging', 'preview'])(
    'returns the exact Cloudflare Containers %s environment and full deployed revision when CLOUDFLARE_APPLICATION_ID is present',
    (environment) => {
      expect(
        resolveDeploymentProof({
          CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
          CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: environment,
          CLOUDFLARE_GIT_COMMIT_SHA: 'B'.repeat(40),
        }),
      ).toEqual({
        schema: DEPLOYMENT_REVISION_SCHEMA,
        environment,
        revision: 'b'.repeat(40),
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
    [
      'Cloudflare deployment pair without runtime CLOUDFLARE_APPLICATION_ID',
      {
        CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
        CLOUDFLARE_GIT_COMMIT_SHA: 'a'.repeat(40),
      },
    ],
    [
      'Cloudflare deployment pair with blank CLOUDFLARE_APPLICATION_ID',
      {
        CLOUDFLARE_APPLICATION_ID: '   ',
        CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
        CLOUDFLARE_GIT_COMMIT_SHA: 'a'.repeat(40),
      },
    ],
    [
      'Cloudflare Containers production environment',
      {
        CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
        CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'production',
        CLOUDFLARE_GIT_COMMIT_SHA: 'a'.repeat(40),
      },
    ],
    [
      'Cloudflare Containers short revision',
      {
        CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
        CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
        CLOUDFLARE_GIT_COMMIT_SHA: 'abc123',
      },
    ],
    [
      'Cloudflare Containers missing revision',
      {
        CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
        CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
      },
    ],
    [
      'Railway production taking precedence over Cloudflare preview',
      {
        RAILWAY_ENVIRONMENT_NAME: 'production',
        RAILWAY_GIT_COMMIT_SHA: 'a'.repeat(40),
        CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
        CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
        CLOUDFLARE_GIT_COMMIT_SHA: 'b'.repeat(40),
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

  it('gives Railway precedence over Cloudflare Containers metadata when both are valid', () => {
    expect(
      resolveDeploymentProof({
        RAILWAY_ENVIRONMENT_NAME: 'preview',
        RAILWAY_GIT_COMMIT_SHA: 'a'.repeat(40),
        CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
        CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'staging',
        CLOUDFLARE_GIT_COMMIT_SHA: 'b'.repeat(40),
      }),
    ).toMatchObject({ environment: 'preview', revision: 'a'.repeat(40) });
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
