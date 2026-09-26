/**
 * Which pages the in-app Learn Center viewer may show.
 *
 * The viewer exists to read GoGoCash guides without leaving the app, so it only
 * loads the guide site (`LEARN_CENTER_ARTICLE_ORIGIN` in @gogocash/brand-shell).
 * Every other page opens in the member's browser instead, where it gets the
 * browser's own address bar, permissions UI and storage.
 *
 * The check parses the string itself rather than using `new URL()`: React
 * Native's global `URL` is a lightweight polyfill, not a WHATWG parser, and can
 * disagree with the WebView about which host a URL names. Anything the strict
 * grammar below does not recognise is refused.
 */
export const GUIDE_SITE_HOST = "gogocash.gitbook.io";
export const GUIDE_SITE_PATH = "/doc";

// Whitespace, control characters and backslashes are stripped or reinterpreted
// by browsers, so the string checked here would not be the URL that loads.
const AMBIGUOUS_URL_CHARACTERS = /[\u0000- \u007f\\]/;
const HTTPS_URL = /^https:\/\/([^/?#]*)([^?#]*)/i;

export function isAllowedGuideUrl(value: unknown): boolean {
  if (typeof value !== "string" || AMBIGUOUS_URL_CHARACTERS.test(value)) {
    return false;
  }
  const match = HTTPS_URL.exec(value);
  if (!match) return false;

  // The authority must be exactly the guide host: no userinfo, no port.
  const [, authority, pathname] = match;
  if (authority.toLowerCase() !== GUIDE_SITE_HOST) return false;

  if (
    pathname !== GUIDE_SITE_PATH &&
    !pathname.startsWith(`${GUIDE_SITE_PATH}/`)
  ) {
    return false;
  }

  // Dot segments (plain or percent-encoded) would resolve outside the guide
  // space once the WebView normalises the path.
  return !pathname.split("/").some((segment) => {
    const decoded = segment.replace(/%2e/gi, ".");
    return decoded === "." || decoded === "..";
  });
}

export type GuideNavigationRequest = {
  url: string;
  /** react-native-webview reports false for iframe loads (iOS only). */
  isTopFrame?: boolean;
};

/**
 * `onShouldStartLoadWithRequest` decision for the guide WebView. Returns true
 * to let the WebView load; otherwise hands http(s) pages to `openExternal`.
 *
 * Sub-frame loads (embeds inside a guide page) keep loading so guides render
 * as authored; only the page the member navigates to is restricted.
 */
export function shouldLoadGuideRequest(
  request: GuideNavigationRequest,
  openExternal: (url: string) => void,
): boolean {
  if (request.isTopFrame === false) return true;
  if (isAllowedGuideUrl(request.url)) return true;

  if (/^https?:\/\//i.test(request.url)) {
    openExternal(request.url);
  }
  return false;
}
