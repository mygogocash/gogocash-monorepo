import { resolveLineLoginOrigin } from "@mobile/auth/canonicalWebOrigin";
import { isLineInAppBrowser } from "@mobile/auth/lineMiniApp";

/**
 * Facebook Login (and other OAuth popups) cannot complete inside an embedded
 * browser. Meta refuses Facebook Login from in-app webviews; LINE's LIFF
 * webview is one of those. The Profile "Link with Facebook" path used
 * `signInWithPopup`, which dies here and used to surface the generic
 * "couldn't finish that just now" toast (#2112 follow-up, IMG_1890).
 *
 * Inside LINE we first try `liff.openWindow({ external: true })` so Safari can
 * finish the link. Other in-app browsers get `window.open`. If the breakout
 * cannot start, refuse before the Firebase popup and tell the member to open
 * Safari or Chrome.
 *
 * Anchored LINE matcher lives in `isLineInAppBrowser`. The others are the
 * common WebView tokens Facebook/Instagram/TikTok inject.
 */
const OTHER_IN_APP_BROWSER_UA =
  /FBAN|FBAV|FB_IAB|Instagram|Twitter|TikTok|BytedanceWebview/i;

/** Same destination as LINE_AUTH_DEFAULT_POST_LINK_PATH. The Facebook Link row. */
export const SOCIAL_LINK_EXTERNAL_BROWSER_PATH = "/profile/info";

export class SocialLinkInAppBrowserError extends Error {
  readonly code = "IN_APP_BROWSER";

  constructor(
    message = "This sign-in method can't finish in this browser. Open GoGoCash in Safari or Chrome, sign in, then tap Link again.",
  ) {
    super(message);
    this.name = "SocialLinkInAppBrowserError";
  }
}

/**
 * Breakout to Safari/Chrome started. Profile maps this to `redirecting` so the
 * in-app-browser toast does not fire while the external browser is opening.
 */
export class SocialLinkExternalBrowserRedirectStartedError extends Error {
  constructor() {
    super("Opening an external browser to finish this sign-in");
    this.name = "SocialLinkExternalBrowserRedirectStartedError";
  }
}

export function isRestrictedInAppBrowser(
  userAgent: string | null | undefined,
): boolean {
  if (!userAgent) {
    return false;
  }
  return (
    isLineInAppBrowser(userAgent) || OTHER_IN_APP_BROWSER_UA.test(userAgent)
  );
}

export function resolveSocialLinkExternalBrowserHref(currentHref: string): string {
  const origin = resolveLineLoginOrigin(currentHref);
  return `${origin}${SOCIAL_LINK_EXTERNAL_BROWSER_PATH}`;
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

type LiffWindowOpener = {
  init?: (config: { liffId: string }) => Promise<void>;
  openWindow?: (params: { url: string; external?: boolean }) => void;
};

export type OpenSocialLinkInExternalBrowserDeps = {
  href?: string;
  userAgent?: string;
  getLiffId?: () => string;
  loadLiff?: () => Promise<LiffWindowOpener>;
  windowOpen?:
    | ((url: string, target?: string, features?: string) => unknown)
    | null;
};

/**
 * Open Profile in Safari/Chrome so Facebook Login can finish outside the
 * webview. Returns true when a breakout was started; false when the caller
 * should fall back to the in-app-browser toast.
 */
export async function openSocialLinkInExternalBrowser(
  deps: OpenSocialLinkInExternalBrowserDeps = {},
): Promise<boolean> {
  const href =
    deps.href ??
    (typeof window !== "undefined" ? window.location.href : "");
  if (!href) {
    return false;
  }

  let url: string;
  try {
    url = resolveSocialLinkExternalBrowserHref(href);
  } catch {
    return false;
  }

  return openUrlInExternalBrowser(url, deps);
}

/**
 * Open one exact URL outside the embedded browser, LIFF first and `window.open`
 * second. Split out of `openSocialLinkInExternalBrowser` so the sign-up screen
 * can reuse the same escape hatch without inheriting the Profile destination it
 * resolves — the two flows need different landing pages but identical breakout
 * mechanics (#2205).
 */
export async function openUrlInExternalBrowser(
  url: string,
  deps: Omit<OpenSocialLinkInExternalBrowserDeps, "href"> = {},
): Promise<boolean> {
  if (!isSafeHttpUrl(url)) {
    return false;
  }

  const userAgent =
    deps.userAgent ??
    (typeof navigator !== "undefined" ? navigator.userAgent : "");

  if (isLineInAppBrowser(userAgent)) {
    try {
      const loadLiff =
        deps.loadLiff ??
        (async () => {
          const { loadLineSdk } = await import("@mobile/auth/lineLogin");
          return loadLineSdk();
        });
      const readLiffId =
        deps.getLiffId ??
        (await import("@mobile/auth/lineLogin")).getLiffId;
      const liff = await loadLiff();
      const liffId = readLiffId();
      if (liffId && typeof liff.init === "function") {
        try {
          await liff.init({ liffId });
        } catch {
          // Already initialized on this page (Mini App auto-login).
        }
      }
      if (typeof liff.openWindow === "function") {
        liff.openWindow({ url, external: true });
        return true;
      }
    } catch {
      // Fall through to window.open.
    }
  }

  const windowOpen =
    deps.windowOpen === undefined
      ? typeof window !== "undefined" && typeof window.open === "function"
        ? window.open.bind(window)
        : null
      : deps.windowOpen;
  if (!windowOpen) {
    return false;
  }
  try {
    const popup = windowOpen(url, "_blank", "noopener,noreferrer");
    return popup != null;
  } catch {
    return false;
  }
}

const FIREBASE_POPUP_UNUSABLE_CODES = new Set([
  "auth/popup-blocked",
  "auth/operation-not-supported-in-this-environment",
]);

export function isFirebasePopupUnusableCode(code: string): boolean {
  return FIREBASE_POPUP_UNUSABLE_CODES.has(code);
}
