import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';

import type { PlayIntegrityRemediation } from './play-integrity-verdict';

/*
 * Client-facing error codes and copy. The codes are allowlisted in
 * SanitisedExceptionFilter; the messages are pinned by error-copy-sweep.spec.ts
 * and must stay plain language — no provider or configuration names.
 */
export const PLAY_INTEGRITY_REQUIRED = 'PLAY_INTEGRITY_REQUIRED';
export const PLAY_INTEGRITY_FAILED = 'PLAY_INTEGRITY_FAILED';
export const PLAY_INTEGRITY_UNAVAILABLE = 'PLAY_INTEGRITY_UNAVAILABLE';

export const PLAY_INTEGRITY_UNVERIFIED_MESSAGE =
  "We couldn't verify this device. Update Google Play and try again.";
export const PLAY_INTEGRITY_UNAVAILABLE_MESSAGE =
  'Device verification is temporarily unavailable. Please try again in a few minutes.';

export function playIntegrityFailedException(
  remediation?: PlayIntegrityRemediation,
): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    code: PLAY_INTEGRITY_FAILED,
    message: PLAY_INTEGRITY_UNVERIFIED_MESSAGE,
    ...(remediation ? { remediation } : {}),
  });
}

export function playIntegrityRequiredException(): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    code: PLAY_INTEGRITY_REQUIRED,
    message: PLAY_INTEGRITY_UNVERIFIED_MESSAGE,
  });
}

export function playIntegrityUnavailableException(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    statusCode: 503,
    code: PLAY_INTEGRITY_UNAVAILABLE,
    message: PLAY_INTEGRITY_UNAVAILABLE_MESSAGE,
  });
}
