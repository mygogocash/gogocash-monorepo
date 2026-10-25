import { UnauthorizedException } from '@nestjs/common';

/*
 * Security decision 15 (2026-10-25). Production still accepts tokens from the
 * staging Firebase project (FIREBASE_SECONDARY_PROJECT_ID), and anyone holding
 * a staging key can mint a token for any uid. So a staging token may sign in
 * only as the account whose stored uid is that exact value. These helpers hold
 * that rule, its refusal, and a log line that carries no identifiers.
 */

/*
 * A real Firebase uid is 28 alphanumerics. Every production uid matches (all
 * 727, measured 2026-10-25), so this refuses no real member. The ids the backend
 * builds from public data (`email_<address>`, `telegram_<id>`, `minipay:<wallet>`,
 * `line_<id>`, `deleted:<id>`) never match, so a staging key cannot forge one.
 */
const REAL_FIREBASE_UID = /^[A-Za-z0-9]{28}$/;

export function isLinkableSecondaryLogin(decoded: {
  uid?: unknown;
  firebase?: { sign_in_provider?: unknown };
}): boolean {
  const provider = decoded.firebase?.sign_in_provider;
  return (
    typeof decoded.uid === 'string' &&
    REAL_FIREBASE_UID.test(decoded.uid) &&
    typeof provider === 'string' &&
    provider !== 'custom' &&
    provider !== 'anonymous'
  );
}

/**
 * The refusal for a staging token that cannot sign in. The stable `code` lets
 * the app ask for an update instead of retrying.
 */
export function secondaryLoginRefused(): UnauthorizedException {
  return new UnauthorizedException({
    code: 'APP_UPDATE_REQUIRED',
    message:
      "Sign-in isn't available in this version of the app. Please update GoGoCash from the store, then try again.",
  });
}

/**
 * One greppable line per staging sign-in, so the secondary project can be
 * retired once its use reaches zero. It never carries a uid, phone or email:
 * the provider and the account id appear only when they match a strict shape.
 */
export function secondaryLoginLogLine(input: {
  path: 'sign_in' | 'guard';
  outcome: 'allowed' | 'refused';
  reason?: 'unlinked' | 'unlinkable_uid';
  provider?: unknown;
  userId?: unknown;
}): string {
  const provider =
    typeof input.provider === 'string' && /^[a-z.]+$/.test(input.provider)
      ? input.provider
      : '-';
  const userId = String(input.userId);
  const user = /^[0-9a-f]{24}$/.test(userId) ? userId : '-';
  return `firebase_secondary_login path=${input.path} outcome=${input.outcome} reason=${input.reason ?? '-'} provider=${provider} user=${user}`;
}
