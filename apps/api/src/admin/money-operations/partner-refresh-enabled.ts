/**
 * #4955 — fail-closed kill switch for admin partner-refresh *apply*.
 * Preview always works (read-only). Only the literal `1` allows apply.
 */
export const ADMIN_PARTNER_REFRESH_APPLY_ENABLED_ENV =
  'ADMIN_PARTNER_REFRESH_APPLY_ENABLED';

export function isAdminPartnerRefreshApplyEnabled(
  raw: string | undefined = process.env[
    ADMIN_PARTNER_REFRESH_APPLY_ENABLED_ENV
  ],
): boolean {
  return raw === '1';
}
