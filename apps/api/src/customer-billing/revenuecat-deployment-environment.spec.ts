import { isProductionDeployment } from './revenuecat-deployment-environment';

/**
 * Production refuses sandbox RevenueCat purchases (revenuecat.options.ts) and
 * grants production benefits (gogopass-benefits.ts), so "is this production?"
 * must fail toward production whenever the identity is in doubt.
 */
describe('isProductionDeployment', () => {
  describe('Railway names only (today, unchanged)', () => {
    it.each([
      [{ RAILWAY_ENVIRONMENT_NAME: 'production' }, true],
      [{ RAILWAY_ENVIRONMENT_NAME: ' PROD ' }, true],
      [{ RAILWAY_ENVIRONMENT_NAME: 'preview', NODE_ENV: 'production' }, false],
      [{ RAILWAY_ENVIRONMENT_NAME: '  ', NODE_ENV: 'production' }, true],
      [{ NODE_ENV: 'production' }, true],
      [{ NODE_ENV: 'development' }, false],
      [{}, false],
    ])('given %j > then %s', (env, expected) => {
      expect(isProductionDeployment(env)).toBe(expected);
    });
  });

  describe('platform-neutral DEPLOY_ENV (P1 step 3)', () => {
    it('given DEPLOY_ENV=production off Railway > then production, whatever NODE_ENV says', () => {
      expect(
        isProductionDeployment({
          DEPLOY_ENV: 'production',
          NODE_ENV: 'development',
        }),
      ).toBe(true);
    });

    it('given DEPLOY_ENV=preview off Railway > then not production, even with NODE_ENV=production', () => {
      // The container image bakes NODE_ENV=production (apps/api/Dockerfile),
      // so without DEPLOY_ENV every preview container read as production.
      expect(
        isProductionDeployment({
          DEPLOY_ENV: 'preview',
          NODE_ENV: 'production',
        }),
      ).toBe(false);
    });

    it('given DEPLOY_ENV disagreeing with Railway > then production (the strict reading)', () => {
      expect(
        isProductionDeployment({
          DEPLOY_ENV: 'preview',
          RAILWAY_ENVIRONMENT_NAME: 'staging',
          NODE_ENV: 'development',
        }),
      ).toBe(true);
    });
  });
});
