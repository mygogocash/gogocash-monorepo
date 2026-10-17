/**
 * SEC-7 — "sign out everywhere" for Firebase logins.
 *
 * Revocation bumps `session_version`, which every backend JWT carries and the
 * guard compares. A Firebase ID token carries no such number, and gogocash-api
 * holds no Firebase Admin credential (the key is worker-only), so revoking the
 * Firebase refresh tokens is a no-op there. Without this check a device that
 * still held a Firebase login kept passing the guard and could exchange the
 * login for a brand-new backend session.
 *
 * `auth_time` is when that login was made, in whole seconds, and it survives
 * every ID-token refresh. A login made before the account's
 * `sessions_revoked_at` is refused. The comparison is at whole-second
 * granularity, as Firebase's own `checkRevoked` does, so a member who signs
 * straight back in is not bounced by sub-second clock skew.
 */
export function firebaseLoginPredatesRevocation(
  authTime: unknown,
  sessionsRevokedAt: unknown,
): boolean {
  const revokedAtMs =
    sessionsRevokedAt instanceof Date
      ? sessionsRevokedAt.getTime()
      : typeof sessionsRevokedAt === 'string' ||
          typeof sessionsRevokedAt === 'number'
        ? new Date(sessionsRevokedAt).getTime()
        : Number.NaN;
  // Never revoked (or a field we cannot read): nothing to compare against.
  if (!Number.isFinite(revokedAtMs)) return false;
  // Revoked, but the token does not say when its login happened. Firebase
  // always sets auth_time, so this is a malformed token: fail closed.
  if (typeof authTime !== 'number' || !Number.isFinite(authTime)) return true;
  return authTime < Math.floor(revokedAtMs / 1000);
}
