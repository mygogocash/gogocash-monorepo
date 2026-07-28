import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PartnerCredentialService } from './partner-credential.service';

/**
 * Request shape after a successful `PartnerCredentialGuard` pass. Downstream
 * partner-scoped handlers read `req.partner` to know which partner is on
 * the wire — no header re-parsing, no redundant lookup.
 */
export interface AuthenticatedPartnerRequest {
  partner_key: string;
  credential_id: string;
  env: 'sandbox' | 'live';
}

/**
 * The header pair a partner MUST present:
 *
 *   X-Partner-Credential-Id: pk_...
 *   Authorization: Bearer sk_...    (or)  X-Partner-Secret: sk_...
 *
 * `Authorization` is the canonical shape; `X-Partner-Secret` exists for
 * partner runtimes (like some MiniPay-side SDKs) that don't let callers set
 * a custom Authorization header.
 *
 * ## Failure modes
 *
 * - Missing header, malformed header, unknown credential, wrong secret,
 *   revoked credential → **403 Forbidden**. Deliberately not 401: 401
 *   would tell every anonymous scraper "yes, we have a credential-based
 *   API here, keep trying". Every miss looks identical from the outside.
 * - Credential lookup itself fails (Mongo down, network flap) → **503
 *   Service Unavailable**. The partner is allowed to retry — a 5xx never
 *   collapses to "wrong credential" and lock a legitimate caller out.
 *
 * ## Ordering
 *
 * This guard runs BEFORE the rate limiter (unlike admin auth, which is
 * gated by the `AuthAdminGuard`/`RolesGuard` pair). Rate limiting an
 * unauthenticated attacker is worse than useless — burning CPU on scrypt
 * against garbage credentials would let the attacker DoS us with cheap
 * requests. Reject unauth traffic first; rate limit only the ones that
 * successfully identified as a partner.
 */
@Injectable()
export class PartnerCredentialGuard implements CanActivate {
  private readonly logger = new Logger(PartnerCredentialGuard.name);

  constructor(private readonly credentials: PartnerCredentialService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<Record<string, unknown>>();
    const headers = (request['headers'] ?? {}) as Record<string, unknown>;

    const credentialId = readHeader(headers, 'x-partner-credential-id');
    const secret = extractSecret(headers);

    if (!credentialId || !secret) {
      throw new ForbiddenException('Partner credential required.');
    }

    let match: Awaited<ReturnType<PartnerCredentialService['verify']>>;
    try {
      match = await this.credentials.verify(credentialId, secret);
    } catch (error) {
      this.logger.error(
        `Partner credential lookup failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      // Deliberately NOT a 403: a downstream DB flap must not be
      // indistinguishable from a wrong credential, or a legitimate partner
      // could be told "your credential is invalid" during a Mongo outage
      // and rotate a working key out of production.
      throw new ServiceUnavailableException(
        'Partner credential verification is temporarily unavailable.',
      );
    }

    if (!match) {
      throw new ForbiddenException('Partner credential invalid.');
    }

    const attached: AuthenticatedPartnerRequest = {
      partner_key: match.partner_key,
      credential_id: match.credential_id,
      env: match.env,
    };
    request['partner'] = attached;
    return true;
  }
}

function readHeader(
  headers: Record<string, unknown>,
  name: string,
): string | null {
  const raw = headers[name.toLowerCase()];
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? trimmed : null;
  }
  if (Array.isArray(raw) && typeof raw[0] === 'string') {
    const trimmed = raw[0].trim();
    return trimmed ? trimmed : null;
  }
  return null;
}

function extractSecret(headers: Record<string, unknown>): string | null {
  const authHeader = readHeader(headers, 'authorization');
  if (authHeader) {
    const [scheme, token] = authHeader.split(' ');
    if (scheme && token && scheme.toLowerCase() === 'bearer') {
      const trimmed = token.trim();
      if (trimmed) return trimmed;
    }
  }
  return readHeader(headers, 'x-partner-secret');
}
