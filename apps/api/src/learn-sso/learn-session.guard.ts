import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

import { LearnCredentialLimiter } from './learn-credential-limiter';
import { LearnSsoService } from './learn-sso.service';

export const LEARN_SESSION_HEADER = 'x-learn-session';
const LEARN_CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;

@Injectable()
export class LearnSessionGuard implements CanActivate {
  private readonly limiter = new LearnCredentialLimiter({
    failureMax: 4,
    failureWindowMs: 60_000,
    sessionMax: 60,
    sessionWindowMs: 60_000,
  });

  constructor(private readonly learnSso: LearnSsoService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      headers?: Record<string, string | string[] | undefined>;
      learnSession?: unknown;
    }>();
    const headerValue = request.headers?.[LEARN_SESSION_HEADER];
    const token = (
      Array.isArray(headerValue) ? headerValue[0] : headerValue
    )?.trim();
    const scope = context.getHandler().name || 'learn-session';

    if (!token) {
      this.limiter.assertCredentialAllowed('', scope);
      this.limiter.recordCredentialFailure('', scope);
      throw new UnauthorizedException(
        'Your Learn Center session is missing. Please sign in again.',
      );
    }

    this.limiter.assertCredentialAllowed(token, scope);
    if (
      !LEARN_CREDENTIAL_PATTERN.test(token) ||
      !this.learnSso.isIssuedSessionCredential(token)
    ) {
      this.limiter.recordCredentialFailure(token, scope);
      throw new UnauthorizedException(
        'Your Learn Center session has expired. Please sign in again.',
      );
    }

    const session = await this.learnSso.resolveSession(token);
    if (!session) {
      this.limiter.recordCredentialFailure(token, scope);
      throw new UnauthorizedException(
        'Your Learn Center session has expired. Please sign in again.',
      );
    }

    this.limiter.clearCredentialFailures(token, scope);
    this.limiter.consumeAuthenticated(session.id, scope);
    request.learnSession = session;
    return true;
  }
}
