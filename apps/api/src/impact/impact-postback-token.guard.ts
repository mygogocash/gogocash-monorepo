import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'crypto';
import { Request } from 'express';

/**
 * #3111 slice 2: shared-secret guard for the Impact order notice route
 * (GET/POST /impact/postback). Impact must send the configured secret in the
 * `token` query parameter of the notification URL set in its portal.
 *
 * FAIL-CLOSED: if `IMPACT_POSTBACK_SECRET` is unset or empty, every request is
 * rejected, so an unconfigured deploy never accepts an unsigned notice. Same
 * shape as AccesstradePostbackTokenGuard.
 */
@Injectable()
export class ImpactPostbackTokenGuard implements CanActivate {
  private readonly logger = new Logger(ImpactPostbackTokenGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const expected = process.env.IMPACT_POSTBACK_SECRET;
    if (!expected || expected.length === 0) {
      // Fail closed but keep the real cause server-side; clients get generic copy.
      this.logger.error(
        'Postback rejected: IMPACT_POSTBACK_SECRET is not configured.',
      );
      throw new UnauthorizedException({
        message:
          'This service is temporarily unavailable. Please try again later.',
      });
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

    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException({ message: 'Invalid postback token' });
    }
    return true;
  }
}
