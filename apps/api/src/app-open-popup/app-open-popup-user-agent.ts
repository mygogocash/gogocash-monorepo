import type { AppOpenPopupPlatform } from './app-open-popup.contract';

/**
 * #5117 — the platform a public popup request comes from when it sends no
 * `platform` query, read from its User-Agent (founder decision, 6 Nov 2026).
 *
 * App builds installed before the platform filter send no query, so without
 * this a web-only "download the app" popup would keep reaching them. React
 * Native's default User-Agent names the native HTTP stack:
 *
 * - `Mozilla/` is a browser (Safari, Chrome, LINE and other in-app browsers):
 *   no platform, so every active popup, as before.
 * - `CFNetwork` or `Darwin/` is the iOS app, e.g.
 *   `GoGoCash/50 CFNetwork/1568 Darwin/25.0.0`.
 * - `okhttp` is the Android app, e.g. `okhttp/4.12.0`.
 * - Anything else, or no User-Agent: no platform, so every active popup.
 *
 * An explicit `platform` query always wins; the caller applies this only when
 * the query is absent. Pure and silent: nothing is logged per request.
 */
export function appOpenPopupPlatformFromUserAgent(
  userAgent: unknown,
): AppOpenPopupPlatform | undefined {
  if (typeof userAgent !== 'string' || userAgent === '') return undefined;
  if (userAgent.includes('Mozilla/')) return undefined;
  if (userAgent.includes('CFNetwork') || userAgent.includes('Darwin/')) {
    return 'ios';
  }
  if (userAgent.includes('okhttp')) return 'android';
  return undefined;
}
