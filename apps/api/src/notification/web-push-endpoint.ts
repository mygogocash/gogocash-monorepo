/**
 * #5862 W-5: the hosts a web push endpoint may name.
 *
 * The endpoint comes from the browser's `PushSubscription` (apps/app
 * `src/push/webPush.ts`, the standard Push API with our VAPID key), so it is
 * always on the push service of the member's browser. Once VAPID keys are
 * set, the API posts to whatever endpoint a row holds; any other host would
 * let a member make the API send requests where they choose (a blind SSRF).
 *
 * - Chrome, Chromium-based browsers (Opera, Samsung Internet, Brave, Edge on
 *   Android): Firebase Cloud Messaging, `fcm.googleapis.com`.
 * - Firefox: Mozilla autopush, `updates.push.services.mozilla.com`.
 * - Safari (macOS, and iOS home-screen web apps): `web.push.apple.com`, and
 *   any other host under `push.apple.com`.
 * - Edge on Windows: Windows Push Notification Services, regional hosts under
 *   `notify.windows.com`.
 */
const EXACT_HOSTS: ReadonlySet<string> = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
]);

/** A host under one of these (the leading dot keeps out the bare name). */
const HOST_SUFFIXES: readonly string[] = [
  '.push.apple.com',
  '.notify.windows.com',
];

/**
 * The web adapter's reason for a row whose endpoint is refused here; the
 * dispatcher marks such a row so it is not tried on every send (#5862 L5).
 */
export const WEB_PUSH_ENDPOINT_NOT_ALLOWED = 'endpoint_not_allowed';

/**
 * True only for an https URL on a browser push service host, on the default
 * port, with no user name or password. An IP literal, `localhost`, any other
 * host, another port, or a value that is not a URL is refused: no IP literal
 * or single-label name can equal or end with one of the listed names.
 */
export function isAllowedWebPushEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== 'string') return false;
  let url: URL;
  try {
    url = new URL(endpoint.trim());
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.username !== '' || url.password !== '') return false;
  // The URL parser drops the default port, so an explicit :443 reads as ''.
  if (url.port !== '') return false;
  const host = url.hostname.toLowerCase();
  if (EXACT_HOSTS.has(host)) return true;
  return HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}
