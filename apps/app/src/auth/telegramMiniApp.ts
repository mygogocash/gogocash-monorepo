import { reportMaintenancePauseFromResponse } from "@mobile/maintenance/maintenanceWrites";
import { Platform } from "react-native";

import { readClientBuildHeaders } from "@mobile/api/clientBuildHeader";
import type { BackendLoginResponse } from "@mobile/auth/firebaseLogin";
import { mapLoginResponseToMobileSession } from "@mobile/auth/firebaseLogin";
import {
  readPdpaConsentHeaders,
  type ConsentIdReader,
} from "@mobile/pdpa/consentHeaders";
import type { MobileSession, MobileSessionStore } from "@mobile/auth/session";
import {
  captureMobileAuthIntent,
  createAvailableSessionStore,
  isMobileAuthIntentCurrent,
  runMobileAuthTransition,
} from "@mobile/auth/session";

/**
 * Telegram Mini App (Web App) auto-login.
 *
 * When the customer web app is opened from the bot, Telegram loads this origin in
 * a WebView and passes signed launch params. `initData` is a query string whose
 * HMAC the API verifies with the WebAppData-keyed secret
 * (`POST /auth/log-in/telegram-miniapp`), so the user is already authenticated by
 * Telegram — no OTP or Login Widget needed.
 *
 * The raw bytes are part of the signature: never re-order, re-encode or pre-parse
 * `initData` before sending it.
 */
const TELEGRAM_WEB_APP_SDK_URL = "https://telegram.org/js/telegram-web-app.js";

/** Telegram's launch params arrive in the URL fragment before the SDK parses them. */
const TELEGRAM_LAUNCH_PARAM = "tgWebAppData";

type TelegramWebApp = {
  initData?: string;
  ready?: () => void;
  expand?: () => void;
};

function getTelegramWebApp(): TelegramWebApp | null {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return null;
  }

  const telegram = (
    window as unknown as {
      Telegram?: { WebApp?: TelegramWebApp };
    }
  ).Telegram;

  return telegram?.WebApp ?? null;
}

/** Notify Telegram native client that WebApp is ready and expand to full viewport height. */
export function initializeTelegramWebAppViewport(): void {
  const webApp = getTelegramWebApp();
  if (webApp) {
    try {
      webApp.ready?.();
      webApp.expand?.();
    } catch {
      // Ignore viewport init errors in non-standard webview environments
    }
  }
}

/**
 * Safe browser href. React Native defines `window` without `location`, so
 * default-param `window.location.href` crashes native boot.
 */
function readBrowserHref(): string {
  if (typeof window === "undefined") {
    return "";
  }

  try {
    const href = window.location?.href;
    return typeof href === "string" ? href : "";
  } catch {
    return "";
  }
}

/** Raw `tgWebAppData` value from the launch fragment (or query, older clients). */
function readLaunchParamInitData(href: string): string {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return "";
  }

  // The fragment is itself a query string: #tgWebAppData=...&tgWebAppVersion=...
  const fragment = url.hash.startsWith("#") ? url.hash.slice(1) : url.hash;
  const fromFragment = new URLSearchParams(fragment).get(TELEGRAM_LAUNCH_PARAM);
  if (fromFragment) {
    return fromFragment;
  }

  return url.searchParams.get(TELEGRAM_LAUNCH_PARAM) ?? "";
}

/**
 * True when this page is being rendered inside Telegram. Checks the SDK first,
 * then the launch fragment so detection also works before the SDK has loaded.
 */
export function isTelegramMiniAppLaunch(href?: string): boolean {
  if (Platform.OS !== "web") {
    return false;
  }

  if ((getTelegramWebApp()?.initData ?? "").length > 0) {
    return true;
  }

  return readLaunchParamInitData(href ?? readBrowserHref()).length > 0;
}

/**
 * The signed `initData` query string for this launch, or "" when absent. Prefers
 * the SDK's value (already decoded by Telegram) and falls back to the fragment.
 */
export function readTelegramMiniAppInitData(href?: string): string {
  if (Platform.OS !== "web") {
    return "";
  }

  const fromSdk = getTelegramWebApp()?.initData ?? "";
  if (fromSdk.length > 0) {
    return fromSdk;
  }

  return readLaunchParamInitData(href ?? readBrowserHref());
}

/** Inject telegram-web-app.js once; resolves false when it cannot be loaded. */
export function loadTelegramWebAppSdk(): Promise<boolean> {
  if (Platform.OS !== "web" || typeof document === "undefined") {
    return Promise.resolve(false);
  }

  if (getTelegramWebApp()) {
    initializeTelegramWebAppViewport();
    return Promise.resolve(true);
  }

  const existing = document.querySelector(
    `script[src="${TELEGRAM_WEB_APP_SDK_URL}"]`,
  );
  if (existing) {
    initializeTelegramWebAppViewport();
    return Promise.resolve(Boolean(getTelegramWebApp()));
  }

  return new Promise<boolean>((resolve) => {
    const script = document.createElement("script");
    script.src = TELEGRAM_WEB_APP_SDK_URL;
    script.async = true;
    script.onload = () => {
      initializeTelegramWebAppViewport();
      resolve(Boolean(getTelegramWebApp()));
    };
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

/**
 * Trade the signed `initData` for a GoGoCash session. `initData` is forwarded
 * verbatim — the API's HMAC is computed over these exact bytes.
 */
export async function exchangeTelegramMiniAppAuth({
  ageAttested,
  apiUrl,
  fetchImpl = fetch,
  getConsentId,
  initData,
  referralId,
  termsEvidence,
}: {
  /** Thai majority attestation — required by the API for new Mini App accounts. */
  ageAttested?: boolean;
  apiUrl: string;
  fetchImpl?: typeof fetch;
  getConsentId?: ConsentIdReader;
  initData: string;
  referralId?: string;
  termsEvidence?: import("@mobile/legal/registrationTermsEvidence").RegistrationTermsEvidence;
}): Promise<MobileSession> {
  const trimmed = initData.trim();
  if (!trimmed) {
    throw new Error("Missing Telegram Mini App initData.");
  }

  const baseUrl = apiUrl.replace(/\/+$/, "");
  const consentHeaders = await readPdpaConsentHeaders(getConsentId);
  const response = await fetchImpl(`${baseUrl}/auth/log-in/telegram-miniapp`, {
    body: JSON.stringify({
      initData: trimmed,
      ...(ageAttested === true ? { age_attested: true } : {}),
      ...(ageAttested === true && termsEvidence ? termsEvidence : {}),
      ...(referralId?.trim() ? { referral_id: referralId.trim() } : {}),
    }),
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...consentHeaders,
      // #5364 — the API logs the build's platform and version per sign-in.
      ...readClientBuildHeaders(),
    },
    method: "POST",
  });

  reportMaintenancePauseFromResponse(response);
  const body = (await response
    .json()
    .catch(() => ({}))) as BackendLoginResponse & {
    message?: string;
  };
  if (!response.ok) {
    throw new Error(
      body?.message ||
        `Telegram Mini App login failed with status ${response.status}.`,
    );
  }

  return mapLoginResponseToMobileSession(body);
}

/**
 * Fire-and-forget auto-login for a Telegram Mini App launch, called at module
 * scope from `app/_layout.tsx` (same pattern as the staging-alias and LINE-return
 * redirects).
 *
 * Strictly a no-op unless this is a real Mini App launch, so it cannot affect the
 * normal web/native app. Never rejects: a failed exchange just leaves the user on
 * the standard auth screen. `setSessionIfEmpty` / `setSession` fire
 * `notifyMobileSessionChange()`, so the auth guard picks the session up reactively
 * — no reload, and the signed launch fragment is left untouched for the Telegram
 * SDK (theme/viewport).
 */
export function startTelegramMiniAppAutoLogin(options?: {
  apiUrl?: string;
  fetchImpl?: typeof fetch;
  href?: string;
  sessionStore?: MobileSessionStore | null;
}): Promise<boolean> {
  if (Platform.OS !== "web") {
    return Promise.resolve(false);
  }

  const href = options?.href ?? readBrowserHref();

  if (!isTelegramMiniAppLaunch(href)) {
    return Promise.resolve(false);
  }

  // Ensure viewport expands immediately when Mini App is launched
  initializeTelegramWebAppViewport();
  void loadTelegramWebAppSdk();

  const initData = readTelegramMiniAppInitData(href);
  const apiUrl = (
    options?.apiUrl ??
    process.env.EXPO_PUBLIC_API_URL ??
    ""
  ).trim();
  if (!initData || !apiUrl) {
    return Promise.resolve(false);
  }

  const intentGeneration = captureMobileAuthIntent();
  return (async () => {
    try {
      // Never clobber an existing session (e.g. a returning Mini App user).
      // Mirror MiniPay/LINE: setSessionIfEmpty closes the TOCTOU between the
      // empty check and the auth exchange.
      const store =
        options?.sessionStore ?? (await createAvailableSessionStore());
      const existing = await store?.getSession();
      if (existing?.access_token) {
        return false;
      }

      const { consumePendingReferralId, peekPendingReferralId } =
        await import("@mobile/auth/pendingReferral");
      const referralId = (await peekPendingReferralId()) ?? undefined;
      const session = await exchangeTelegramMiniAppAuth({
        apiUrl,
        fetchImpl: options?.fetchImpl,
        initData,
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
      // Fall through to the normal auth screen.
      return false;
    }
  })();
}
