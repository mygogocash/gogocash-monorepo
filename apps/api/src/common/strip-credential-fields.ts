/**
 * Query/body keys that must never be persisted with a conversion.
 *
 * Affiliate postbacks authenticate via `?token=<shared secret>` (a
 * vendor-fixed GET format we cannot change) and mappers store the whole
 * payload in `Conversion.raw` for audit. Without this strip, every conversion
 * row holds the live secret at rest. Keys are matched case-insensitively
 * because the vendor controls casing.
 *
 * Deliberately a name denylist, unlike `sanitiseLogUrl` (which blacks out
 * every query value name-agnostically): `raw` exists so ops can audit a
 * conversion, and blacking out every value would destroy that (`aff_sub`,
 * `sale_amount`, `payout`, etc. must stay readable). That trade-off makes
 * this list the residual risk here — a new vendor auth param arriving under
 * an unlisted name (e.g. `hmac`, `apikey`, `client_secret`) would persist at
 * rest silently. Add it here the moment a vendor introduces one.
 */
const CREDENTIAL_FIELD_KEYS = new Set(['token', 'secret', 'key', 'signature']);

/** Return a shallow copy of `input` with credential field names removed. */
export function stripCredentialFields<T extends Record<string, unknown>>(
  input: T,
): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!CREDENTIAL_FIELD_KEYS.has(key.toLowerCase())) {
      out[key] = value;
    }
  }
  return out as T;
}
