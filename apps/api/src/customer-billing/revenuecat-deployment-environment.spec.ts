import {
  isProductionDeployment,
  readTrustedDeploymentEnvironment,
  readTrustedDeploymentRevision,
} from './revenuecat-deployment-environment';
import { createRevenueCatOptions } from './revenuecat.options';

describe('revenuecat-deployment-environment', () => {
  describe('readTrustedDeploymentEnvironment', () => {
    it('returns trimmed lowercase RAILWAY_ENVIRONMENT_NAME when present', () => {
      expect(
        readTrustedDeploymentEnvironment({
          RAILWAY_ENVIRONMENT_NAME: ' Preview ',
        }),
      ).toBe('preview');
    });

    it('returns trimmed lowercase CLOUDFLARE_DEPLOYMENT_ENVIRONMENT only when CLOUDFLARE_APPLICATION_ID is present', () => {
      expect(
        readTrustedDeploymentEnvironment({
          CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
          CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: ' PREVIEW ',
        }),
      ).toBe('preview');
    });

    it('ignores CLOUDFLARE_DEPLOYMENT_ENVIRONMENT when CLOUDFLARE_APPLICATION_ID is missing or blank', () => {
      expect(
        readTrustedDeploymentEnvironment({
          CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
        }),
      ).toBeUndefined();
      expect(
        readTrustedDeploymentEnvironment({
          CLOUDFLARE_APPLICATION_ID: '   ',
          CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
        }),
      ).toBeUndefined();
    });

    it('gives Railway precedence when both Railway and Cloudflare markers exist', () => {
      expect(
        readTrustedDeploymentEnvironment({
          RAILWAY_ENVIRONMENT_NAME: 'production',
          CLOUDFLARE_APPLICATION_ID: 'app-1',
          CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
        }),
      ).toBe('production');
    });
  });

  describe('isProductionDeployment', () => {
    it('identifies Cloudflare Containers preview as non-production even under NODE_ENV=production', () => {
      expect(
        isProductionDeployment({
          NODE_ENV: 'production',
          CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
          CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
        }),
      ).toBe(false);
    });

    it.each(['production', 'prod', ' PRODUCTION '])(
      'identifies Cloudflare Containers %p as production even when NODE_ENV=development',
      (cfEnv) => {
        expect(
          isProductionDeployment({
            NODE_ENV: 'development',
            CLOUDFLARE_APPLICATION_ID: 'app-1',
            CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: cfEnv,
          }),
        ).toBe(true);
      },
    );

    it('fails closed as production when NODE_ENV=production and CLOUDFLARE_APPLICATION_ID is missing', () => {
      expect(
        isProductionDeployment({
          NODE_ENV: 'production',
          CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
        }),
      ).toBe(true);
    });

    it('fails closed as production when NODE_ENV=production on Cloudflare Containers with unset CLOUDFLARE_DEPLOYMENT_ENVIRONMENT', () => {
      expect(
        isProductionDeployment({
          NODE_ENV: 'production',
          CLOUDFLARE_APPLICATION_ID: 'app-1',
        }),
      ).toBe(true);
    });

    it.each(['production-v2', 'prod-eu', 'canary', 'unknown'])(
      'fails closed as production for unknown Cloudflare environment %p and blocks RevenueCat sandbox',
      (unknownEnv) => {
        const env = {
          NODE_ENV: 'production',
          CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
          CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: unknownEnv,
          REVENUECAT_ACCEPTED_ENVIRONMENT: 'sandbox',
        };
        expect(isProductionDeployment(env)).toBe(true);
        expect(() => createRevenueCatOptions(env)).toThrow(
          /sandbox.*production|production.*sandbox/i,
        );
      },
    );

    it.each(['production-v2', 'prod-eu', 'canary'])(
      'fails closed as production for unknown Railway environment %p',
      (unknownEnv) => {
        expect(
          isProductionDeployment({
            NODE_ENV: 'production',
            RAILWAY_ENVIRONMENT_NAME: unknownEnv,
          }),
        ).toBe(true);
      },
    );
  });

  describe('readTrustedDeploymentRevision', () => {
    it('returns RAILWAY_GIT_COMMIT_SHA first, or CLOUDFLARE_GIT_COMMIT_SHA only with CLOUDFLARE_APPLICATION_ID', () => {
      expect(
        readTrustedDeploymentRevision({
          RAILWAY_GIT_COMMIT_SHA: '  abc123  ',
          CLOUDFLARE_APPLICATION_ID: 'app-1',
          CLOUDFLARE_GIT_COMMIT_SHA: 'def456',
        }),
      ).toBe('abc123');
      expect(
        readTrustedDeploymentRevision({
          CLOUDFLARE_APPLICATION_ID: 'app-1',
          CLOUDFLARE_GIT_COMMIT_SHA: '  def456  ',
        }),
      ).toBe('def456');
      expect(
        readTrustedDeploymentRevision({
          CLOUDFLARE_GIT_COMMIT_SHA: 'def456',
        }),
      ).toBeUndefined();
    });
  });
});
