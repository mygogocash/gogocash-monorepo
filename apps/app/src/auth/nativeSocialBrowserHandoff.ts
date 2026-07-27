import { deepLinkRoutes } from "@mobile/config/mobileAppConfig";
import { sanitizeCallbackPath } from "@mobile/auth/routeGuard";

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
  frontendUrl: string;
  provider: BrowserSocialProviderId;
  callbackUrl?: string;
}): string {
  const origin = trimTrailingSlash(input.frontendUrl);
  if (!origin) {
    throw new Error("frontendUrl is required for native social browser handoff");
  }

  const url = new URL(`${origin}/login`);
  url.searchParams.set("provider", input.provider);
  url.searchParams.set("nativeReturn", "1");
  url.searchParams.set(
    "callbackUrl",
    sanitizeCallbackPath(input.callbackUrl, "/profile"),
  );
  return url.toString();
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
  fetchImpl?: typeof fetch;
}): Promise<{ code: string; state: string }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(
    `${trimTrailingSlash(input.apiUrl)}/auth/mobile/handoff`,
    {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json",
      },
      method: "POST",
    },
  );

  if (!response.ok) {
    throw new Error("Mobile auth handoff mint failed.");
  }

  const body = (await response.json()) as { code?: unknown; state?: unknown };
  if (
    typeof body.code !== "string" ||
    typeof body.state !== "string" ||
    !/^[0-9a-f]{64}$/i.test(body.code) ||
    !/^[0-9a-f]{32}$/i.test(body.state)
  ) {
    throw new Error("Mobile auth handoff mint returned an invalid payload.");
  }

  return { code: body.code, state: body.state };
}

function trimTrailingSlash(value: string): string {
  return value.trim().replace(/\/+$/, "");
}
