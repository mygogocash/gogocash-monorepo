import { GUARDS_METADATA, HEADERS_METADATA } from '@nestjs/common/constants';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';

import { LearnSessionGuard } from './learn-session.guard';
import { LearnServerGuard } from './learn-server.guard';
import { LearnSsoController } from './learn-sso.controller';

describe('LearnSsoController security contract', () => {
  function guardsFor(method: keyof LearnSsoController) {
    return Reflect.getMetadata(
      GUARDS_METADATA,
      LearnSsoController.prototype[method],
    );
  }

  it('authenticates the customer before charging the authorize rate budget', () => {
    expect(guardsFor('authorize')).toEqual([FirebaseAuthGuard, RateLimitGuard]);
  });

  it('keeps Learn credentials on a dedicated guard for profile and revoke', () => {
    expect(guardsFor('profile')).toEqual([LearnServerGuard, LearnSessionGuard]);
    expect(guardsFor('revoke')).toEqual([LearnServerGuard, LearnSessionGuard]);
    expect(guardsFor('profile')).not.toContain(FirebaseAuthGuard);
  });

  it('authenticates CMS calls without charging a shared-IP bucket', () => {
    expect(guardsFor('exchange')).toEqual([LearnServerGuard]);
    expect(guardsFor('consumeLogout')).toEqual([FirebaseAuthGuard]);
    expect(
      Reflect.getMetadata(
        RATE_LIMIT_KEY,
        LearnSsoController.prototype.exchange,
      ),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(RATE_LIMIT_KEY, LearnSsoController.prototype.profile),
    ).toBeUndefined();
  });

  it.each(['authorize', 'exchange', 'consumeLogout'] as const)(
    'marks %s credential responses no-store',
    (method) => {
      expect(
        Reflect.getMetadata(
          HEADERS_METADATA,
          LearnSsoController.prototype[method],
        ),
      ).toEqual(
        expect.arrayContaining([
          { name: 'Cache-Control', value: 'no-store' },
          { name: 'Pragma', value: 'no-cache' },
        ]),
      );
    },
  );
});
