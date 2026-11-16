import { reportMaintenancePauseFromResponse } from "@mobile/maintenance/maintenanceWrites";
import { deepLinkRoutes } from "@mobile/config/mobileAppConfig";
import { sanitizeCallbackPath } from "@mobile/auth/routeGuard";

const MOBILE_AUTH_PENDING_KEY = "gogocash.mobile.auth-handoff.v1";
// The local initiator state must survive normal provider login + 2FA. The
// server-minted redemption code remains much shorter lived (2 minutes).
const MOBILE_AUTH_HANDOFF_TTL_MS = 10 * 60 * 1000;
const STATE_PATTERN = /^[0-9a-f]{32}$/i;
const VERIFIER_PATTERN = /^[0-9a-f]{64}$/i;
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

type PendingMobileAuthHandoff = {
  authMode: "login" | "register";
  callbackPath: string;
  expiresAt: number;
  provider: BrowserSocialProviderId;
  state: string;
  verifier: string;
};

type PendingHandoffStore = {
  deleteItemAsync(key: string): Promise<void>;
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
};

let pendingHandoffMutationTail: Promise<void> = Promise.resolve();

function enqueuePendingHandoffMutation<T>(operation: () => Promise<T>): Promise<T> {
  const result = pendingHandoffMutationTail.then(operation, operation);
  pendingHandoffMutationTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function resolvePendingHandoffStore(): Promise<PendingHandoffStore> {
  const secureStore = await import("expo-secure-store");
  if (
    typeof secureStore.getItemAsync !== "function" ||
    typeof secureStore.setItemAsync !== "function" ||
    typeof secureStore.deleteItemAsync !== "function"
  ) {
    throw new Error("SecureStore is unavailable for native authentication.");
  }
  return secureStore;
}

export const BROWSER_SOCIAL_PROVIDER_IDS = [
  "facebook",
  "google",
  "line",
  "telegram",
] as const;

export type BrowserSocialProviderId =
  (typeof BROWSER_SOCIAL_PROVIDER_IDS)[number];

export function isBrowserSocialProviderId(
  value: string,
): value is BrowserSocialProviderId {
  return (BROWSER_SOCIAL_PROVIDER_IDS as readonly string[]).includes(value);
}

/**
 * Builds the Expo-web login URL the native app opens in the system browser.
 * After social login, web mints a one-time code and deep-links back via
 * {@link buildNativeAuthCallbackDeepLink}.
 */
export function buildNativeSocialBrowserLoginUrl(input: {
  authMode: "login" | "register";
  frontendUrl: string;
  provider: BrowserSocialProviderId;
  nativeState: string;
  codeChallenge: string;
  callbackUrl?: string;
}): string {
  const origin = trimTrailingSlash(input.frontendUrl);
  if (!origin) {
    throw new Error("frontendUrl is required for native social browser handoff");
  }
  if (
    !STATE_PATTERN.test(input.nativeState) ||
    !CHALLENGE_PATTERN.test(input.codeChallenge)
  ) {
    throw new Error("Native auth state or PKCE challenge is invalid.");
  }

  const url = new URL(`${origin}/${input.authMode}`);
  url.searchParams.set("provider", input.provider);
  url.searchParams.set("nativeReturn", "1");
  url.searchParams.set("nativeState", input.nativeState);
  url.searchParams.set("codeChallenge", input.codeChallenge);
  url.searchParams.set(
    "callbackUrl",
    sanitizeCallbackPath(input.callbackUrl, "/profile"),
  );
  return url.toString();
}

/**
 * Obtain a server-CSPRNG PKCE attempt, persist its verifier, then build the
 * browser URL. Nothing opens until SecureStore confirms the write.
 */
export async function prepareNativeSocialBrowserLogin(input: {
  apiUrl: string;
  authMode: "login" | "register";
  frontendUrl: string;
  provider: BrowserSocialProviderId;
  callbackUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  secureStore?: PendingHandoffStore;
}): Promise<string> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(
    `${trimTrailingSlash(input.apiUrl)}/auth/mobile/init`,
    {
      headers: { Accept: "application/json" },
      method: "POST",
    },
  );
  reportMaintenancePauseFromResponse(response);
  if (!response.ok) {
    throw new Error("Native auth initialization failed.");
  }
  const body = (await response.json()) as Record<string, unknown>;
  const state = typeof body.state === "string" ? body.state : "";
  const verifier =
    typeof body.code_verifier === "string" ? body.code_verifier : "";
  const codeChallenge =
    typeof body.code_challenge === "string" ? body.code_challenge : "";
  if (
    !STATE_PATTERN.test(state) ||
    !VERIFIER_PATTERN.test(verifier) ||
    !CHALLENGE_PATTERN.test(codeChallenge)
  ) {
    throw new Error("Native auth initialization returned an invalid payload.");
  }

  const callbackPath = sanitizeCallbackPath(input.callbackUrl, "/profile");
  const pending: PendingMobileAuthHandoff = {
    authMode: input.authMode,
    callbackPath,
    expiresAt: (input.now ?? Date.now)() + MOBILE_AUTH_HANDOFF_TTL_MS,
    provider: input.provider,
    state,
    verifier,
  };
  const store = input.secureStore ?? (await resolvePendingHandoffStore());
  await enqueuePendingHandoffMutation(() =>
    store.setItemAsync(MOBILE_AUTH_PENDING_KEY, JSON.stringify(pending)),
  );

  return buildNativeSocialBrowserLoginUrl({
    authMode: input.authMode,
    callbackUrl: callbackPath,
    codeChallenge,
    frontendUrl: input.frontendUrl,
    nativeState: state,
    provider: input.provider,
  });
}

function parsePendingMobileAuthHandoff(
  raw: string | null,
): PendingMobileAuthHandoff | null {
  try {
    const value = raw ? (JSON.parse(raw) as Partial<PendingMobileAuthHandoff>) : null;
    const state = value?.state;
    const verifier = value?.verifier;
    const provider = value?.provider;
    const authMode = value?.authMode;
    const expiresAt = value?.expiresAt;
    if (
      !value ||
      (authMode !== "login" && authMode !== "register") ||
      typeof state !== "string" ||
      !STATE_PATTERN.test(state) ||
      typeof verifier !== "string" ||
      !VERIFIER_PATTERN.test(verifier) ||
      typeof provider !== "string" ||
      !isBrowserSocialProviderId(provider) ||
      typeof expiresAt !== "number" ||
      !Number.isFinite(expiresAt)
    ) {
      return null;
    }
    return {
      authMode,
      callbackPath: sanitizeCallbackPath(value.callbackPath, "/profile"),
      expiresAt,
      provider,
      state,
      verifier,
    };
  } catch {
    return null;
  }
}

export async function requirePendingMobileAuthHandoff(
  state: string,
  options: {
    now?: () => number;
    secureStore?: PendingHandoffStore;
  } = {},
): Promise<PendingMobileAuthHandoff> {
  if (!STATE_PATTERN.test(state)) {
    throw new Error("Native auth callback state is invalid.");
  }
  const store = options.secureStore ?? (await resolvePendingHandoffStore());
  return enqueuePendingHandoffMutation(async () => {
    const pending = parsePendingMobileAuthHandoff(
      await store.getItemAsync(MOBILE_AUTH_PENDING_KEY),
    );
    if (!pending || pending.expiresAt <= (options.now ?? Date.now)()) {
      await store.deleteItemAsync(MOBILE_AUTH_PENDING_KEY);
      throw new Error("Native auth attempt is missing or expired.");
    }
    if (pending.state !== state) {
      throw new Error("Native auth callback did not originate on this device.");
    }
    return pending;
  });
}

export async function consumePendingMobileAuthHandoff(
  state: string,
  options: { secureStore?: PendingHandoffStore } = {},
): Promise<void> {
  const store = options.secureStore ?? (await resolvePendingHandoffStore());
  await enqueuePendingHandoffMutation(async () => {
    const pending = parsePendingMobileAuthHandoff(
      await store.getItemAsync(MOBILE_AUTH_PENDING_KEY),
    );
    if (!pending || pending.state !== state) {
      throw new Error("A newer native auth attempt replaced this callback.");
    }
    await store.deleteItemAsync(MOBILE_AUTH_PENDING_KEY);
  });
}

/** Logout teardown: invalidate every browser callback initiated by this app. */
export async function clearPendingMobileAuthHandoff(
  options: { secureStore?: PendingHandoffStore } = {},
): Promise<void> {
  const store = options.secureStore ?? (await resolvePendingHandoffStore());
  await enqueuePendingHandoffMutation(() =>
    store.deleteItemAsync(MOBILE_AUTH_PENDING_KEY),
  );
}

/** Deep link the web login uses after minting a handoff code. */
export function buildNativeAuthCallbackDeepLink(input: {
  code: string;
  state: string;
  callbackUrl?: string;
}): string {
  const url = new URL(deepLinkRoutes.authCallback);
  url.searchParams.set("code", input.code);
  url.searchParams.set("state", input.state);
  url.searchParams.set(
    "callbackUrl",
    sanitizeCallbackPath(input.callbackUrl, "/profile"),
  );
  return url.toString();
}

/**
 * Mint a one-time handoff code with the backend JWT just issued by social login.
 */
export async function mintMobileAuthHandoff(input: {
  apiUrl: string;
  accessToken: string;
  codeChallenge: string;
  nativeState: string;
  fetchImpl?: typeof fetch;
}): Promise<{ code: string; state: string }> {
  if (
    !STATE_PATTERN.test(input.nativeState) ||
    !CHALLENGE_PATTERN.test(input.codeChallenge)
  ) {
    throw new Error("Mobile auth handoff parameters are invalid.");
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(
    `${trimTrailingSlash(input.apiUrl)}/auth/mobile/handoff`,
    {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        code_challenge: input.codeChallenge,
        state: input.nativeState,
      }),
      method: "POST",
    },
  );

  reportMaintenancePauseFromResponse(response);
  if (!response.ok) {
    throw new Error("Mobile auth handoff mint failed.");
  }

  const body = (await response.json()) as { code?: unknown; state?: unknown };
  if (
    typeof body.code !== "string" ||
    typeof body.state !== "string" ||
    !/^[0-9a-f]{64}$/i.test(body.code) ||
    !STATE_PATTERN.test(body.state) ||
    body.state !== input.nativeState
  ) {
    throw new Error("Mobile auth handoff mint returned an invalid payload.");
  }

  return { code: body.code, state: body.state };
}

function trimTrailingSlash(value: string): string {
  return value.trim().replace(/\/+$/, "");
}
