import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Request } from 'express';

import {
  firstQueryValue,
  requireSharedSecret,
  sharedSecretMatches,
} from '../common/shared-secret-token';

/**
 * Shared-secret guard for Accesstrade GET/POST postbacks. The caller must send
 * the configured secret in the `token` query parameter.
 *
 * FAIL-CLOSED: if `ACCESSTRADE_POSTBACK_SECRET` is unset, empty or only spaces,
 * every request is refused, so an unconfigured deploy cannot accept unsigned
 * postbacks; the cause is logged once per process (#5862 W-2). The token is
 * compared with the trimmed secret as SHA-256 digests (`sharedSecretMatches`),
 * so no length check tells a caller the secret's length. A short configured
 * secret is still accepted: these are live partner postbacks.
 */
@Injectable()
export class AccesstradePostbackTokenGuard implements CanActivate {
  private readonly logger = new Logger(AccesstradePostbackTokenGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const expected = requireSharedSecret(
      'ACCESSTRADE_POSTBACK_SECRET',
      this.logger,
    );

    const req = context.switchToHttp().getRequest<Request>();
    const provided = firstQueryValue(req.query.token);
    if (!sharedSecretMatches(provided, expected)) {
      throw new UnauthorizedException({ message: 'Invalid postback token' });
    }
    return true;
  }
}
