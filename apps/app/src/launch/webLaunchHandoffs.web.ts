import { redirectWebAliasToCanonicalHost } from "@mobile/auth/canonicalWebOrigin";
import { redirectLineAuthReturnToCallbackRoute } from "@mobile/auth/lineLogin";
import {
  lockLineMiniAppViewport,
  startLineMiniAppAutoLogin,
  startLineMiniAppSessionKeepAlive,
} from "@mobile/auth/lineMiniApp";
import { startMiniPaySiweAutoLogin } from "@mobile/auth/minipaySiwe";
import { startTelegramMiniAppAutoLogin } from "@mobile/auth/telegramMiniApp";
import { startImageDownloadDeterrent } from "@mobile/security/imageDownloadDeterrent";

/**
 * Web-only launch handoffs, run once at module scope from `app/_layout.tsx`
 * before the first render. Every one of them is a no-op on iOS and Android, so
 * native resolves `webLaunchHandoffs.native.ts` instead and this file adds none
 * of these modules to native startup. The two redirects must stay first: they can navigate
 * away before any auth surface or SDK initializes.
 */
export function startWebLaunchHandoffs(): void {
  // Alias hosts share this service but not provider registration/localStorage
  // with the app host. Canonicalize before auth UI or SDK initialization.
  redirectWebAliasToCanonicalHost();

  // LINE often returns to the LIFF Endpoint URL (`/`) with OAuth params instead
  // of our `/auth/line-callback` handoff — capture + re-route before the shell
  // treats it as a normal home visit.
  redirectLineAuthReturnToCallbackRoute();

  // Telegram Mini App launches carry signed initData in the URL fragment. Trade
  // it for a GoGoCash session so opening the app from the bot lands signed in
  // instead of on the auth screen. No-op (and never throws) outside a Mini App
  // launch; the session store notifies the auth guard, so no reload is needed.
  void startTelegramMiniAppAutoLogin();

  // LINE Mini App launches already carry a LIFF session. Trade it for a backend
  // session so opening from LINE lands signed in — and keep doing so on
  // refocus, so the deliberately short-lived JWT never surfaces as a "session
  // timeout". No-op (and never throws) outside the LINE in-app browser.
  void startLineMiniAppAutoLogin();
  startLineMiniAppSessionKeepAlive();
  lockLineMiniAppViewport();

  // MiniPay injects ethereum.isMiniPay. Trade a SIWE signature for a GoGoCash
  // session so opening the app inside MiniPay lands signed in. No-op outside
  // MiniPay; never clobbers an existing session.
  void startMiniPaySiweAutoLogin();

  // Image download deterrent (founder request 2026-07-22): swallow right-click
  // "Save image" + drag-to-save on every image. Moved out of an inline
  // `public/index.html` <script> so the web CSP can drop `'unsafe-inline'` from
  // script-src (#1264). No pre-hydration ordering constraint.
  startImageDownloadDeterrent();
}

