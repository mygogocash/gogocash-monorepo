import { normalizeThaiPhone } from 'src/user/mycashback-claim';

/**
 * #3665 — the number a phone-change must prove before a different number can
 * replace it on the same account.
 *
 * Prefers `verified_phone_e164`. When that field is empty, a stored `mobile`
 * that normalises to E.164 counts too: members who verified a phone before
 * mid-2026 often have the number only in `mobile`, and the Personal
 * Information change-phone sheet already shows that value. Without this
 * fallback they get one code and then the Verify Phone detour, and (while
 * add-phone step-up is off) a different number could land with no proof of
 * the old one.
 *
 * Ambiguous or empty `mobile` values stay empty so the add-phone path still
 * applies. Sign-in lookup is unchanged — it keeps reading
 * `verified_phone_e164` on its own path.
 */
export function currentPhoneOf(user: unknown): string {
  const row = user as {
    verified_phone_e164?: unknown;
    mobile?: unknown;
  } | null;
  const verified =
    typeof row?.verified_phone_e164 === 'string'
      ? row.verified_phone_e164.trim()
      : '';
  if (verified) return verified;
  return normalizeThaiPhone(row?.mobile) ?? '';
}
