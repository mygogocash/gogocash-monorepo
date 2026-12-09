import { BadRequestException } from '@nestjs/common';

// eslint-disable-next-line no-control-regex -- intentionally rejects ASCII control chars in redirect targets
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const ALLOWED_REDIRECT_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * Validates that a sponsor redirect target is an explicit http/https URL
 * free of ASCII control characters (CRLF/header-injection or javascript:/data: schemes).
 */
export function assertSafeHttpRedirectUrl(rawUrl: string): URL {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) {
    throw new BadRequestException({
      code: 'SPONSOR_UNSAFE_REDIRECT_TARGET',
      message: 'Sponsor destination URL must be an http or https URL.',
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BadRequestException({
      code: 'SPONSOR_UNSAFE_REDIRECT_TARGET',
      message: 'Sponsor destination URL must be an http or https URL.',
    });
  }
  if (!ALLOWED_REDIRECT_PROTOCOLS.has(parsed.protocol)) {
    throw new BadRequestException({
      code: 'SPONSOR_UNSAFE_REDIRECT_TARGET',
      message: 'Sponsor destination URL must be an http or https URL.',
    });
  }
  return parsed;
}
