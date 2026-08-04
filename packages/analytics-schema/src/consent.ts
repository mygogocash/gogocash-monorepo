/**
 * Consent purpose vocabulary — canonical schema codes plus read-time
 * normalization for legacy purposeCode strings still stored in append-only
 * PdpaConsent rows. Never rewrite stored purposeCode; normalize on read only.
 */

export const CONSENT_PURPOSES = [
  "essential",
  "product_analytics",
  "session_replay",
  "marketing_analytics",
] as const;

export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

/**
 * Legacy uppercase purpose codes written by the cookie banner / older API
 * callers. Mapping is intentional, not a pure rename:
 * `CASHBACK_TRACKING → essential` (contract necessity to pay cashback).
 */
export const LEGACY_PURPOSE_CODE_MAP: Readonly<
  Record<string, ConsentPurpose>
> = {
  CASHBACK_TRACKING: "essential",
  ANALYTICS_TRACKING: "product_analytics",
  MARKETING_ANALYTICS: "marketing_analytics",
};

const CANONICAL_PURPOSE_SET: ReadonlySet<string> = new Set(CONSENT_PURPOSES);

/**
 * Read-time normalize a stored or requested purpose code to the schema's
 * `ConsentPurpose`. Returns null for unknown codes. Does not mutate storage.
 */
export function normalizeConsentPurpose(
  code: string,
): ConsentPurpose | null {
  const trimmed = code.trim();
  if (!trimmed) return null;
  if (CANONICAL_PURPOSE_SET.has(trimmed)) {
    return trimmed as ConsentPurpose;
  }
  return LEGACY_PURPOSE_CODE_MAP[trimmed] ?? null;
}

/**
 * Every purposeCode string that resolves to `canonical` — the canonical
 * value plus any legacy aliases. Used for Mongo `$in` lookups at read time.
 */
export function purposeCodeAliases(canonical: ConsentPurpose): string[] {
  const aliases = Object.entries(LEGACY_PURPOSE_CODE_MAP)
    .filter(([, mapped]) => mapped === canonical)
    .map(([legacy]) => legacy);
  return [canonical, ...aliases];
}

/**
 * Events the server may capture under legitimate interest without a
 * product_analytics grant (security / integrity / consent audit). Used by
 * the server consent gate (C1/C3) — defined here so the vocabulary is shared.
 */
export const LEGITIMATE_INTEREST_EVENTS: ReadonlySet<string> = new Set([
  "login_failed",
  "consent_banner_shown",
  "consent_granted",
  "consent_denied",
  "consent_revoked",
  "data_export_requested",
  "data_deletion_requested",
  "conversion_orphaned",
  "involve_xtra_sync",
  // #1465 — MUST stay here. This event reports a consent-gate denial; if the
  // gate could deny it, the denial would emit another one and recurse.
  "analytics_consent_suppressed",
]);
