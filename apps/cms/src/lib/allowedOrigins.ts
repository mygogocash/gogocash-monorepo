/**
 * CORS / CSRF allowlist for the Learn CMS.
 *
 * The Learn hub, landing site, and customer app call the Payload REST API from
 * the browser, so each consuming origin must be allowed per environment. The
 * preview environment (main -> preview -> production promote chain) is included
 * so a preview Learn deploy (e.g. preview-learn.gogocash.co) is not CORS-blocked.
 * `PAYLOAD_CORS_ORIGINS` (comma-separated) lets a new environment add origins
 * without a code change.
 */
export const DEFAULT_CMS_ORIGINS = [
  'https://learn.gogocash.co',
  'https://gogocash.co',
  'https://www.gogocash.co',
  'https://beta.gogocash.co',
  // Preview environment.
  'https://preview.gogocash.co',
  'https://preview-learn.gogocash.co',
  'http://localhost:3000',
  'http://localhost:3002',
] as const

export function buildAllowedOrigins(
  env: Record<string, string | undefined> = {},
): string[] {
  const extra = (env.PAYLOAD_CORS_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)

  return [...new Set([...DEFAULT_CMS_ORIGINS, ...extra])]
}
