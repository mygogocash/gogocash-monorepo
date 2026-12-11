import { UnauthorizedException } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import jwksRsa from 'jwks-rsa';

import { adminMcpAccessJwtConfig } from './admin-mcp-session';
import { adminWebAccessJwtConfig } from './admin-web-access';

export type AccessJwtIdentity = { email: string };

export type AccessJwtVerifier = (token: string) => Promise<AccessJwtIdentity>;

export type AccessJwtVerifyConfig = {
  jwksUrl: string;
  issuer: string;
  audience: string | [string, ...string[]];
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Extracts a verified human email from a Cloudflare Access payload.
 * Service tokens carry `common_name` and must never mint human web sessions
 * or submit human access requests, even if an `email` field were injected.
 */
export function emailFromAccessPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as { email?: unknown; common_name?: unknown };
  if (
    typeof record.common_name === 'string' &&
    record.common_name.trim().length > 0
  ) {
    return null;
  }
  if (typeof record.email !== 'string') return null;
  const email = record.email.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email) || email.length > 254) return null;
  return email;
}

function rejectAccessJwt(): never {
  throw new UnauthorizedException(
    'Your admin session is no longer valid. Please sign in again.',
  );
}

export function createAccessJwtVerifier(
  config: AccessJwtVerifyConfig,
): AccessJwtVerifier {
  const client = jwksRsa({
    jwksUri: config.jwksUrl,
    cache: true,
    rateLimit: true,
  });

  return (token: string) =>
    new Promise<AccessJwtIdentity>((resolve, reject) => {
      if (!token || token.length > 8192) {
        reject(
          new UnauthorizedException(
            'Your admin session is no longer valid. Please sign in again.',
          ),
        );
        return;
      }
      jwt.verify(
        token,
        (header, callback) => {
          const kid = header.kid;
          if (!kid) {
            callback(new Error('missing kid'));
            return;
          }
          client.getSigningKey(kid, (error, key) => {
            if (error || !key) {
              callback(error ?? new Error('missing signing key'));
              return;
            }
            callback(null, key.getPublicKey());
          });
        },
        {
          algorithms: ['RS256'],
          issuer: config.issuer,
          audience: config.audience,
          maxAge: '24h',
        },
        (error, decoded) => {
          if (error) {
            reject(
              new UnauthorizedException(
                'Your admin session is no longer valid. Please sign in again.',
              ),
            );
            return;
          }
          const email = emailFromAccessPayload(decoded);
          if (!email) {
            reject(
              new UnauthorizedException(
                'Your admin session is no longer valid. Please sign in again.',
              ),
            );
            return;
          }
          resolve({ email });
        },
      );
    });
}

let cachedVerifier: { key: string; verify: AccessJwtVerifier } | null = null;

export const verifyAccessJwtFromEnv: AccessJwtVerifier = async (token) => {
  const config = adminMcpAccessJwtConfig();
  if (!config) {
    rejectAccessJwt();
  }
  const key = `${config.jwksUrl}\n${config.issuer}\n${config.audience}`;
  if (!cachedVerifier || cachedVerifier.key !== key) {
    cachedVerifier = { key, verify: createAccessJwtVerifier(config) };
  }
  return cachedVerifier.verify(token);
};

let cachedWebVerifier: { key: string; verify: AccessJwtVerifier } | null = null;

export const verifyWebAccessJwtFromEnv: AccessJwtVerifier = async (token) => {
  const config = adminWebAccessJwtConfig();
  if (!config) {
    rejectAccessJwt();
  }
  const key = `${config.jwksUrl}\n${config.issuer}\n${config.audiences.join(',')}`;
  if (!cachedWebVerifier || cachedWebVerifier.key !== key) {
    cachedWebVerifier = {
      key,
      verify: createAccessJwtVerifier({
        jwksUrl: config.jwksUrl,
        issuer: config.issuer,
        audience: config.audiences,
      }),
    };
  }
  return cachedWebVerifier.verify(token);
};
