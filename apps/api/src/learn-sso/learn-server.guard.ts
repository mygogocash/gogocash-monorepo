import { timingSafeEqual } from 'crypto';

import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import { resolveHostedLearnEnvironment } from './learn-sso-environment';

export const LEARN_SERVER_HEADER = 'x-learn-server-secret';
const LOCAL_SECRET = 'local-learn-sso-server-secret';

export function configuredLearnServerSecret(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configured = env.LEARN_SSO_SERVER_SECRET?.trim();
  if (
    resolveHostedLearnEnvironment(env) ||
    env.NODE_ENV?.trim().toLowerCase() === 'production'
  ) {
    if (!configured || configured.length < 32) {
      throw new Error(
        'LEARN_SSO_SERVER_SECRET must be at least 32 characters in hosted environments.',
      );
    }
    return configured;
  }
  return configured || LOCAL_SECRET;
}

@Injectable()
export class LearnServerGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{
      headers?: Record<string, string | string[] | undefined>;
    }>();
    const raw = request.headers?.[LEARN_SERVER_HEADER];
    const presented = (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? '';
    // A missing or unresolvable server secret is our misconfiguration, not the
    // caller's failure to authenticate. Surfacing it as 401 makes the CMS treat
    // it as an expired user session and delete valid Learn cookies.
    let expected: string;
    try {
      expected = configuredLearnServerSecret();
    } catch {
      throw new ServiceUnavailableException(
        'Learn Center sign-in is temporarily unavailable.',
      );
    }
    // 403, not 401: this credential identifies the calling *server*, not an end
    // user. A 401 here is indistinguishable from "this member's session
    // expired", which makes the CMS delete every reader's session cookie during
    // a secret rotation. LearnSessionGuard owns 401.
    if (!this.safeEqual(presented, expected)) {
      throw new ForbiddenException('Learn server authentication failed.');
    }
    return true;
  }

  private safeEqual(left: string, right: string): boolean {
    const leftBuffer = Buffer.from(left);
    const rightBuffer = Buffer.from(right);
    return (
      leftBuffer.length === rightBuffer.length &&
      timingSafeEqual(leftBuffer, rightBuffer)
    );
  }
}
