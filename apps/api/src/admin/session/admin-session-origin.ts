import { isProductionDeployment } from 'src/customer-billing/revenuecat-deployment-environment';

/**
 * Which browser origins may exchange the admin refresh cookie for an access
 * token.
 *
 * This is NOT redundant with CORS or with the cookie's SameSite attribute, and
 * the reasoning matters because both look like they already cover it:
 *
 *  - CORS runs `credentials: true` over an allowlist that deliberately includes
 *    CUSTOMER origins (app.gogocash.co and friends — main.ts:100-149), because
 *    the customer app is a legitimate credentialed caller of other routes.
 *  - `SameSite=Strict` blocks cross-SITE requests. `app.gogocash.co` and
 *    `admin.gogocash.co` are the SAME site, so it does not apply between them.
 *
 * `/admin/session/refresh` returns an admin access token in a readable body.
 * Without this check, script on the customer app could call it with
 * `credentials: 'include'`, the browser would attach the cookie, CORS would
 * approve the origin, and the response would hand over an admin session. An XSS
 * on the customer app would escalate to admin.
 *
 * Matching is on the parsed HOSTNAME, never a substring: `admin.gogocash.co`
 * and `admin.gogocash.co.evil.example` differ only in a suffix, and
 * `includes('admin.')` would accept both.
 */
const ADMIN_HOST_PREFIX = 'admin';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/**
 * A production API pairs with exactly one admin origin. The non-production
 * admin hosts (admin-staging, admin-preview, admin-ai-test) are the same site
 * as api.gogocash.co and sit in the one credentialed CORS allowlist every
 * environment uses, so the Strict refresh cookie rides their requests too.
 * Accepting them on production would let script on a pre-release build read a
 * production admin token.
 */
const PRODUCTION_ADMIN_HOSTS = new Set(['admin.gogocash.co']);

export function isAdminSessionOrigin(
  origin: string | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = String(origin ?? '').trim();
  if (!raw) return false;

  let hostname: string;
  try {
    hostname = new URL(raw).hostname.toLowerCase();
  } catch {
    // A malformed or non-URL Origin ('null' for opaque origins, for instance)
    // is refused rather than parsed leniently.
    return false;
  }
  if (!hostname) return false;
  if (isProductionDeployment(env)) return PRODUCTION_ADMIN_HOSTS.has(hostname);
  if (LOCAL_HOSTS.has(hostname)) return true;

  // Label-wise, so `notadmin.gogocash.co` and `admin.gogocash.co.evil.example`
  // both fail: the FIRST label must be exactly `admin` or start with `admin-`,
  // and the host must sit under a gogocash.co domain.
  const labels = hostname.split('.');
  const first = labels[0];
  const isAdminLabel =
    first === ADMIN_HOST_PREFIX || first.startsWith(`${ADMIN_HOST_PREFIX}-`);
  if (!isAdminLabel) return false;

  return hostname.endsWith('.gogocash.co');
}
