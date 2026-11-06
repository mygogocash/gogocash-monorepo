import type { AppOpenPopupPlatform } from './app-open-popup.contract';

/**
 * #5117 — the platform a public popup request comes from when it sends no
 * `platform` query, read from its User-Agent (founder decision, 6 Nov 2026).
 *
 * App builds installed before the platform filter send no query, so without
 * this a web-only "download the app" popup would keep reaching them. The app
 * sets no User-Agent of its own, so React Native's default is what arrives.
 * First match wins:
 *
 * - `Mozilla/` is a browser (Safari, Chrome, LINE and other in-app browsers):
 *   no platform, so every active popup, as before.
 * - `CFNetwork` or `Darwin/` is the iOS app, e.g.
 *   `GoGoCash/50 CFNetwork/1568 Darwin/25.0.0`.
 * - The whole string `GoGoCash/<versionName>` (e.g. `GoGoCash/1.0.12`) is the
 *   Android app. React Native 0.88's `MainReactPackage` builds
 *   `NetworkingModule(reactContext)` with no user agent
 *   (node_modules/react-native/ReactAndroid/src/main/java/com/facebook/react/shell/MainReactPackage.kt:126),
 *   so it derives `<app label>/<versionName>` from the label with every
 *   non-token character dropped
 *   (node_modules/react-native/ReactAndroid/src/main/java/com/facebook/react/modules/network/NetworkingModule.kt:1067-1104:
 *   `createDefaultUserAgent` at 1067, `createDefaultUserAgentInternal` at
 *   1086, `return "$appName/$version"` at 1104). The label is `GoGoCash`
 *   (`appIdentity.displayName`, apps/app/app.config.js:17). The anchors
 *   keep `GoGoCash/1.0.12 extra` and `NotGoGoCash/1.0` out. iOS strings carry
 *   CFNetwork, so they never reach this rule.
 * - `okhttp` is an older Android build, whose React Native sent OkHttp's own
 *   default, e.g. `okhttp/4.12.0`.
 * - Anything else, or no User-Agent: no platform, so every active popup.
 *
 * An explicit `platform` query always wins; the caller applies this only when
 * the query is absent. Pure and silent: nothing is logged per request.
 */
// The version part allows every header-token character the sanitiser keeps
// (RFC 7231 tchar), so a version name with build metadata such as
// `1.0.14+52` still reads as the app.
const ANDROID_APP_USER_AGENT = /^GoGoCash\/[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

export function appOpenPopupPlatformFromUserAgent(
  userAgent: unknown,
): AppOpenPopupPlatform | undefined {
  if (typeof userAgent !== 'string' || userAgent === '') return undefined;
  if (userAgent.includes('Mozilla/')) return undefined;
  if (userAgent.includes('CFNetwork') || userAgent.includes('Darwin/')) {
    return 'ios';
  }
  if (userAgent.includes('okhttp') || ANDROID_APP_USER_AGENT.test(userAgent)) {
    return 'android';
  }
  return undefined;
}
