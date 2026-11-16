import { reportMaintenancePauseFromResponse } from "@mobile/maintenance/maintenanceWrites";
import { Platform } from "react-native";

import { readClientBuildHeaders } from "@mobile/api/clientBuildHeader";
import type { BackendLoginResponse } from "@mobile/auth/firebaseLogin";
import { mapLoginResponseToMobileSession } from "@mobile/auth/firebaseLogin";
import {
  readPdpaConsentHeaders,
  type ConsentIdReader,
} from "@mobile/pdpa/consentHeaders";
import type { MobileSession } from "@mobile/auth/session";

export type TelegramAuthPayload = {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
  auth_date: number;
  hash: string;
};

const TELEGRAM_OAUTH_ORIGIN = "https://oauth.telegram.org";
const TELEGRAM_AUTH_PATH = "/auth";
const TELEGRAM_AUTH_RESULT_PATH = "/auth/get";
const TELEGRAM_POPUP_POLL_MS = 100;
const TELEGRAM_POPUP_TIMEOUT_MS = 5 * 60 * 1000;
const GOGOCASH_TELEGRAM_BOT_IDS: Record<string, string> = {
  gogocashappbot: "8471948428",
};

export function getTelegramBotUsername(): string {
  return process.env.EXPO_PUBLIC_TELEGRAM_BOT_USERNAME?.trim() || "";
}

export function getTelegramBotId(): string {
  const configured = process.env.EXPO_PUBLIC_TELEGRAM_BOT_ID?.trim() || "";
  if (configured) {
    return /^\d+$/.test(configured) ? configured : "";
  }

  return GOGOCASH_TELEGRAM_BOT_IDS[getTelegramBotUsername().toLowerCase()] ?? "";
}

export function isTelegramLoginConfigured(): boolean {
  return getTelegramBotId().length > 0;
}

function createTelegramPopupError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

function isTelegramAuthPayload(value: unknown): value is TelegramAuthPayload {
  if (!value || typeof value !== "object") {
    return false;
  }

  const payload = value as Partial<TelegramAuthPayload>;
  return (
    typeof payload.id === "number" &&
    typeof payload.first_name === "string" &&
    typeof payload.auth_date === "number" &&
    typeof payload.hash === "string"
  );
}

async function readTelegramAuthResult(
  botId: string,
  fetchImpl: typeof fetch,
): Promise<TelegramAuthPayload | false> {
  const response = await fetchImpl(
    `${TELEGRAM_OAUTH_ORIGIN}${TELEGRAM_AUTH_RESULT_PATH}`,
    {
      body: new URLSearchParams({ bot_id: botId }).toString(),
      credentials: "include",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Requested-With": "XMLHttpRequest",
      },
      method: "POST",
    },
  );
  if (!response.ok) {
    throw new Error("Telegram login status unavailable");
  }

  const body = (await response.json()) as { user?: unknown };
  return isTelegramAuthPayload(body.user) ? body.user : false;
}

/**
 * Opens Telegram authorization synchronously from the original GoGoCash click.
 * This mirrors Telegram's small popup handshake without eagerly executing its
 * remote widget script on every login-page visit.
 */
export function requestTelegramLogin(
  botId = getTelegramBotId(),
  fetchImpl: typeof fetch = fetch,
): Promise<TelegramAuthPayload> {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return Promise.reject(
      new Error("Telegram login currently supports Expo web only."),
    );
  }
  if (!/^\d+$/.test(botId)) {
    return Promise.reject(new Error("Telegram login is not configured"));
  }

  const authUrl = new URL(TELEGRAM_AUTH_PATH, TELEGRAM_OAUTH_ORIGIN);
  authUrl.searchParams.set("bot_id", botId);
  authUrl.searchParams.set("origin", window.location.origin);
  authUrl.searchParams.set("return_to", window.location.href);

  const width = 550;
  const height = 470;
  const popupScreen = window.screen as Screen & {
    availLeft?: number;
    availTop?: number;
  };
  const left =
    Math.max(0, (popupScreen.width - width) / 2) +
    (popupScreen.availLeft || 0);
  const top =
    Math.max(0, (popupScreen.height - height) / 2) +
    (popupScreen.availTop || 0);
  let popup: Window | null = null;
  try {
    popup = window.open(
      authUrl.toString(),
      `telegram_oauth_bot${botId}`,
      `width=${width},height=${height},left=${left},top=${top},status=0,location=0,menubar=0,toolbar=0`,
    );
  } catch {
    // Some privacy extensions throw instead of returning null.
  }
  if (!popup) {
    return Promise.reject(
      createTelegramPopupError(
        "Telegram login popup was blocked",
        "auth/popup-blocked",
      ),
    );
  }

  try {
    popup.focus();
  } catch {
    // Focus is progressive enhancement; the popup handshake still works.
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let closePoll: number | null = null;
    let timeout: number | null = null;

    const cleanup = () => {
      window.removeEventListener("message", onMessage);
      if (closePoll !== null) {
        window.clearInterval(closePoll);
      }
      if (timeout !== null) {
        window.clearTimeout(timeout);
      }
    };
    const finish = (user: TelegramAuthPayload | false) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (!user) {
        reject(
          createTelegramPopupError(
            "Popup closed",
            "auth/popup-closed-by-user",
          ),
        );
        return;
      }
      resolve(user);
    };
    const fail = (error: unknown) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(
        error instanceof Error
          ? error
          : new Error("Telegram login failed"),
      );
    };
    const onMessage = (event: MessageEvent) => {
      if (
        event.origin !== TELEGRAM_OAUTH_ORIGIN ||
        event.source !== popup
      ) {
        return;
      }

      let data: unknown = event.data;
      if (typeof data === "string") {
        try {
          data = JSON.parse(data);
        } catch {
          return;
        }
      }
      const result = data as { event?: unknown; result?: unknown };
      if (result?.event !== "auth_result") {
        return;
      }
      if (result.result === false) {
        finish(false);
        return;
      }
      if (!isTelegramAuthPayload(result.result)) {
        fail(new Error("Telegram returned an invalid auth payload"));
        return;
      }
      finish(result.result);
    };

    window.addEventListener("message", onMessage);
    closePoll = window.setInterval(() => {
      if (!popup.closed || settled) {
        return;
      }
      window.clearInterval(closePoll ?? undefined);
      closePoll = null;
      void readTelegramAuthResult(botId, fetchImpl).then(finish, fail);
    }, TELEGRAM_POPUP_POLL_MS);
    timeout = window.setTimeout(() => {
      try {
        popup.close();
      } catch {
        // The timeout still settles the local auth operation.
      }
      fail(
        createTelegramPopupError(
          "Telegram login timed out",
          "auth/popup-timeout",
        ),
      );
    }, TELEGRAM_POPUP_TIMEOUT_MS);
  });
}

export async function exchangeTelegramAuth({
  ageAttested,
  apiUrl,
  fetchImpl = fetch,
  getConsentId,
  payload,
  referralId,
  termsEvidence,
}: {
  /** Thai majority attestation — sibling field; API strips it before HMAC. */
  ageAttested?: boolean;
  apiUrl: string;
  fetchImpl?: typeof fetch;
  getConsentId?: ConsentIdReader;
  payload: TelegramAuthPayload;
  /**
   * Pending invite code. Sibling field — the API strips it before HMAC.
   * Omit rather than send empty; a present key is meaningful.
   */
  referralId?: string;
  termsEvidence?: import("@mobile/legal/registrationTermsEvidence").RegistrationTermsEvidence;
}): Promise<MobileSession> {
  const baseUrl = apiUrl.replace(/\/+$/, "");
  const consentHeaders = await readPdpaConsentHeaders(getConsentId);
  const response = await fetchImpl(`${baseUrl}/auth/log-in/telegram`, {
    // Telegram signs the widget fields only. `age_attested` / `referral_id`
    // are GoGoCash siblings the API excludes from HMAC verification.
    body: JSON.stringify({
      ...payload,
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
  const body = (await response.json().catch(() => ({}))) as BackendLoginResponse & {
    message?: string;
  };
  if (!response.ok) {
    throw new Error(body?.message || `Telegram login failed with status ${response.status}.`);
  }

  return mapLoginResponseToMobileSession(body);
}
