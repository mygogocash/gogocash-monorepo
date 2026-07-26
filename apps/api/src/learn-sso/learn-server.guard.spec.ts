import {
  ExecutionContext,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  configuredLearnServerSecret,
  LEARN_SERVER_HEADER,
  LearnServerGuard,
} from './learn-server.guard';

function context(headers: Record<string, string> = {}) {
  return {
    switchToHttp: () => ({ getRequest: () => ({ headers }) }),
  } as ExecutionContext;
}

describe('LearnServerGuard', () => {
  const prior = {
    appEnv: process.env.APP_ENV,
    nodeEnv: process.env.NODE_ENV,
    secret: process.env.LEARN_SSO_SERVER_SECRET,
  };

  afterEach(() => {
    process.env.APP_ENV = prior.appEnv;
    process.env.NODE_ENV = prior.nodeEnv;
    process.env.LEARN_SSO_SERVER_SECRET = prior.secret;
  });

  it('uses a timing-safe server credential before any Learn database guard', () => {
    process.env.LEARN_SSO_SERVER_SECRET = 's'.repeat(32);
    const guard = new LearnServerGuard();
    expect(
      guard.canActivate(context({ [LEARN_SERVER_HEADER]: 's'.repeat(32) })),
    ).toBe(true);
    expect(() =>
      guard.canActivate(context({ [LEARN_SERVER_HEADER]: 'x'.repeat(32) })),
    ).toThrow(ForbiddenException);
  });

  it('fails closed when a hosted environment has no strong shared secret', () => {
    process.env.APP_ENV = 'preview';
    delete process.env.LEARN_SSO_SERVER_SECRET;
    expect(() => configuredLearnServerSecret()).toThrow(
      'LEARN_SSO_SERVER_SECRET must be at least 32 characters',
    );
  });

  it('never falls back to the public local secret under NODE_ENV production', () => {
    delete process.env.APP_ENV;
    process.env.NODE_ENV = 'production';
    delete process.env.LEARN_SSO_SERVER_SECRET;
    expect(() => configuredLearnServerSecret()).toThrow(
      'LEARN_SSO_SERVER_SECRET must be at least 32 characters',
    );
  });

  it('reports a misconfigured secret as 503, not as a caller authentication failure', () => {
    process.env.APP_ENV = 'preview';
    delete process.env.LEARN_SSO_SERVER_SECRET;
    const guard = new LearnServerGuard();

    expect(() =>
      guard.canActivate(context({ [LEARN_SERVER_HEADER]: 's'.repeat(32) })),
    ).toThrow(ServiceUnavailableException);
  });

  it('reports an unrecognized hosted environment as 503 instead of a raw 500', () => {
    delete process.env.APP_ENV;
    process.env.RAILWAY_ENVIRONMENT_NAME = 'dev';
    const guard = new LearnServerGuard();

    expect(() =>
      guard.canActivate(context({ [LEARN_SERVER_HEADER]: 's'.repeat(32) })),
    ).toThrow(ServiceUnavailableException);
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
  });
});
