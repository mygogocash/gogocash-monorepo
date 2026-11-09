import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Request } from 'express';

import {
  requireSharedSecret,
  sharedSecretMatches,
} from './shared-secret-token';

/**
 * Shared-secret guard for server-to-server / AI-integration endpoints (V-5:
 * POST /involve/create-affiliate-ai). The caller must send the configured key
 * in the `x-api-key` header.
 *
 * FAIL-CLOSED: if `INVOLVE_AI_API_KEY` is unset, empty or only spaces, every
 * request is rejected — a deploy that forgets the secret leaves the route
 * locked rather than wide open (the original vulnerability). The cause is
 * logged once per process (#5862 W-2). The key is compared with the trimmed
 * secret as SHA-256 digests (`sharedSecretMatches`), so neither the time taken
 * nor a length check leaks the key or its length.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly logger = new Logger(ApiKeyGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const expected = requireSharedSecret(
      'INVOLVE_AI_API_KEY',
      this.logger,
      'Request',
    );
    const req = context.switchToHttp().getRequest<Request>();
    const provided = req.header('x-api-key') ?? '';
    if (!sharedSecretMatches(provided, expected)) {
      throw new UnauthorizedException({ message: 'Invalid API key' });
    }
    return true;
  }
}
