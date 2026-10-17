export const FLASH_SALE_ENABLED_ENV = 'FLASH_SALE_ENABLED';

/**
 * Server kill switch for the public Flash Sale read (plan D10, 2026-09-27).
 *
 * Ships dark: only the literal string `"1"` turns it on, so an unset, blank or
 * "true" value leaves `GET /flash-sale/current` answering the flag-off body
 * `{ status: 'none', serverNow, campaign: null }`. Read per request, so flipping
 * the env is a runtime brake with no redeploy. Admin routes stay reachable
 * while it is off, so a campaign can be seeded before launch.
 */
export function isFlashSaleEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[FLASH_SALE_ENABLED_ENV] === '1';
}
