import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, timingSafeEqual } from 'crypto';
import { Request } from 'express';

import { isImpactEnabled } from './impact.provider';

const UNAVAILABLE =
  'This service is temporarily unavailable. Please try again later.';

/**
 * #5862 W-2: the shortest secret the startup check stays quiet for. A shorter
 * one is still accepted (refusing it could drop live notices while nobody can
 * see the production value); the check only warns, once.
 */
export const IMPACT_POSTBACK_SECRET_MIN_LENGTH = 32;

/**
 * #3111 slice 2: the notice route is open only with the Impact order intake
 * switch (exactly `true`) and the founder's Impact gate (credentials plus
 * `IMPACT_ACTIVE_CONTRACT_GATE=1`) on this service. Read on every notice, so
 * unsetting `ENABLE_IMPACT_CONVERSION_INGESTION` closes the route at once.
 */
export function isImpactNoticeRouteOpen(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    env.ENABLE_IMPACT_CONVERSION_INGESTION === 'true' && isImpactEnabled(env)
  );
}

/** The configured secret, trimmed; empty when unset or only spaces. */
function configuredSecret(env: NodeJS.ProcessEnv = process.env): string {
  return env.IMPACT_POSTBACK_SECRET?.trim() ?? '';
}

/** Once per process, so anonymous hits cannot flood the alerts. */
let unsetSecretLogged = false;
let shortSecretLogged = false;

/** Test seam: forget what was logged. */
export function resetImpactPostbackGuardLogsForTests(): void {
  unsetSecretLogged = false;
  shortSecretLogged = false;
}

/**
 * #3111 slice 2: shared-secret guard for the Impact order notice route
 * (GET/POST /impact/postback). Impact must send the configured secret in the
 * `token` query parameter of the notification URL set in its portal.
 *
 * Order (#5862 W-2):
 * 1. The route switch (`isImpactNoticeRouteOpen`): closed answers 503 and the
 *    token is never read, so a disabled route says it is disabled.
 * 2. FAIL-CLOSED: if `IMPACT_POSTBACK_SECRET` is unset, empty or only spaces,
 *    every request is refused with 401, so an unconfigured deploy never
 *    accepts an unsigned notice. The cause is logged once per process at warn
 *    level, never on every anonymous request.
 * 3. The token is compared with the trimmed secret as SHA-256 digests through
 *    `timingSafeEqual`, so neither the comparison time nor a length check
 *    tells a caller anything about the secret.
 *
 * At startup a configured secret shorter than 32 characters is logged once as
 * a warning (never the value or its length) and still accepted.
 */
@Injectable()
export class ImpactPostbackTokenGuard implements CanActivate, OnModuleInit {
  private readonly logger = new Logger(ImpactPostbackTokenGuard.name);

  onModuleInit(): void {
    const secret = configuredSecret();
    if (
      secret.length > 0 &&
      secret.length < IMPACT_POSTBACK_SECRET_MIN_LENGTH &&
      !shortSecretLogged
    ) {
      shortSecretLogged = true;
      this.logger.warn(
        `impact_postback_secret_short: IMPACT_POSTBACK_SECRET is shorter than ${IMPACT_POSTBACK_SECRET_MIN_LENGTH} characters; replace it with a longer random value in the Impact portal and on this service.`,
      );
    }
  }

  canActivate(context: ExecutionContext): boolean {
    if (!isImpactNoticeRouteOpen()) {
      throw new ServiceUnavailableException({ message: UNAVAILABLE });
    }

    const expected = configuredSecret();
    if (!expected) {
      // Fail closed but keep the real cause server-side; clients get generic copy.
      if (!unsetSecretLogged) {
        unsetSecretLogged = true;
        this.logger.warn(
          'Postback rejected: IMPACT_POSTBACK_SECRET is not configured.',
        );
      }
      throw new UnauthorizedException({ message: UNAVAILABLE });
    }

    const req = context.switchToHttp().getRequest<Request>();
    const tokenQuery = req.query.token;
    let provided = '';
    if (typeof tokenQuery === 'string') {
      provided = tokenQuery;
    } else if (Array.isArray(tokenQuery)) {
      const first = tokenQuery[0];
      provided = typeof first === 'string' ? first : '';
    }

    const digest = (value: string) =>
      createHash('sha256').update(value).digest();
    if (!provided || !timingSafeEqual(digest(provided), digest(expected))) {
      throw new UnauthorizedException({ message: 'Invalid postback token' });
    }
    return true;
  }
}
