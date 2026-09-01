import { Platform } from "react-native";

import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";
import {
  exchangeLineAuth,
  getLiffId,
  loadLineSdk,
  type LineProfilePayload,
} from "@mobile/auth/lineLogin";
import {
  captureMobileAuthIntent,
  createAvailableSessionStore,
  isMobileAuthIntentCurrent,
  runMobileAuthTransition,
  type MobileSessionStore,
} from "@mobile/auth/session";

/**
 * LINE's in-app browser (and therefore every LIFF / Mini App webview) tags its
 * user agent with a `Line/<version>` token. Anchored on a word boundary so
 * "Streamline/2.0" and friends do not match.
 */
const LINE_IN_APP_UA = /\bLine\/\d/i;

export function isLineInAppBrowser(
  userAgent: string | undefined | null,
): boolean {
  if (!userAgent) {
    return false;
  }
  return LINE_IN_APP_UA.test(userAgent);
}

/**
 * LINE Mini App / LIFF webview auto-zooms focused inputs under 16px.
 * Pin the viewport scale inside LINE only — regular Safari keeps pinch-zoom.
 */
export const LINE_MINI_APP_VIEWPORT =
  "width=device-width, initial-scale=1, maximum-scale=1, shrink-to-fit=no";

export function lockLineMiniAppViewport(
  userAgent: string | undefined | null = readUserAgent(),
): void {
  if (typeof document === "undefined") {
    return;
  }
  if (!isLineInAppBrowser(userAgent)) {
    return;
  }
  const meta = document.querySelector('meta[name="viewport"]');
  const setAttribute = (
    meta as { setAttribute?: (name: string, value: string) => void } | null
  )?.setAttribute;
  if (typeof setAttribute === "function") {
    setAttribute.call(meta, "content", LINE_MINI_APP_VIEWPORT);
  }
}

function readUserAgent(): string {
  if (typeof navigator === "undefined") {
    return "";
  }
  return navigator.userAgent ?? "";
}

/**
 * Re-runs the silent refresh whenever a backgrounded Mini App comes back to the
 * foreground. Boot-time auto-login covers a relaunch; this covers the tab that
 * stays open past the JWT's lifetime, so the session never appears to time out
 * mid-use. Cheap: `startLineMiniAppAutoLogin` returns before touching the SDK
 * whenever a session is already present.
 *
 * Returns an unsubscribe function; a no-op outside the LINE in-app browser.
 */
export function startLineMiniAppSessionKeepAlive(): () => void {
  const noop = () => {};
  if (Platform.OS !== "web" || typeof document === "undefined") {
    return noop;
  }
  if (!isLineInAppBrowser(readUserAgent())) {
    return noop;
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") {
      void startLineMiniAppAutoLogin();
    }
  };

  document.addEventListener("visibilitychange", onVisibilityChange);
  return () =>
    document.removeEventListener("visibilitychange", onVisibilityChange);
}

/**
 * Silent session refresh for LINE Mini App launches, called at module scope from
 * `app/_layout.tsx` — the LINE counterpart of `startTelegramMiniAppAutoLogin`.
 *
 * Why this exists: the backend JWT is deliberately short-lived (1 day) and LINE
 * users have no Firebase credential, so they were excluded from the Firebase
 * auto-refresh path and got bounced to the login screen roughly daily. Inside the
 * Mini App the LIFF token is already present, so we can silently re-mint a backend
 * session on every launch. The user never sees a login screen again, while the
 * JWT stays short-lived and server-revocable.
 *
 * Guarantees:
 * - Strictly a no-op outside the LINE in-app browser, so the normal web/native app
 *   never pays for the LIFF SDK.
 * - Never starts an interactive `liff.login()` redirect — if LINE has no session,
 *   it gives up and the user sees the normal auth screen.
 * - Never clobbers an existing GoGoCash session.
 * - Never rejects.
 *
 * New users are intentionally NOT auto-registered: the API requires
 * `age_attested` for a first-time LINE registration, which must come from the
 * consent screen, not from a silent background call.
 */
export function startLineMiniAppAutoLogin(options?: {
  apiUrl?: string;
  fetchImpl?: typeof fetch;
  liffId?: string;
  sessionStore?: MobileSessionStore | null;
  userAgent?: string;
}): Promise<boolean> {
  if (Platform.OS !== "web") {
    return Promise.resolve(false);
  }

  const userAgent = options?.userAgent ?? readUserAgent();
  if (!isLineInAppBrowser(userAgent)) {
    return Promise.resolve(false);
  }

  const liffId = (options?.liffId ?? getLiffId()).trim();
  const apiUrl = (
    options?.apiUrl ??
    process.env.EXPO_PUBLIC_API_URL ??
    ""
  ).trim();
  if (!liffId || !apiUrl) {
    return Promise.resolve(false);
  }

  const intentGeneration = captureMobileAuthIntent();
  return (async () => {
    try {
      // Never clobber a session the user already has (including one minted by the
      // interactive flow moments ago). Mirror MiniPay: setSessionIfEmpty closes the
      // TOCTOU window between this empty check and LIFF + /auth/line-login.
      const store =
        options?.sessionStore ?? (await createAvailableSessionStore());
      const existing = await store?.getSession();
      if (existing?.access_token) {
        return false;
      }

      const lineCredential = await runAuthProviderLifecycle(async () => {
        const liff = await loadLineSdk();
        await liff.init({ liffId });
        if (!liff.isLoggedIn()) {
          // No LIFF session to trade. Fail closed — an interactive redirect here
          // would hijack a cold app open.
          return null;
        }

        const accessToken = liff.getAccessToken();
        if (!accessToken) {
          return null;
        }
        const profile = (await liff.getProfile()) as LineProfilePayload;
        return { accessToken, profile };
      });
      if (!lineCredential) {
        return false;
      }

      const { consumePendingReferralId, peekPendingReferralId } =
        await import("@mobile/auth/pendingReferral");
      const referralId = (await peekPendingReferralId()) ?? undefined;
      const session = await exchangeLineAuth({
        accessToken: lineCredential.accessToken,
        apiUrl,
        fetchImpl: options?.fetchImpl,
        profile: lineCredential.profile,
        referralId,
      });
      if (referralId && session.is_new_user === true) {
        await consumePendingReferralId();
      }
      return runMobileAuthTransition(async () => {
        if (!isMobileAuthIntentCurrent(intentGeneration)) {
          return false;
        }
        if (store?.setSessionIfEmpty) {
          return await store.setSessionIfEmpty(session);
        }
        const current = await store?.getSession();
        if (current?.access_token) {
          return false;
        }
        await store?.setSession(session);
        return true;
      });
    } catch {
      // A failed silent refresh must be invisible: the user just lands on the
      // normal auth screen.
      return false;
    }
  })();
}
