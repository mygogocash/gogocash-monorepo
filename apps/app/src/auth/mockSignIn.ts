import { getMobileEnv, isProductionMobileEnv } from "@mobile/config/env";
import type { MobileSession } from "./session";

/**
 * Local-only "Sign in with mock account", mirroring the admin app's quick
 * access. This is an AUTHENTICATION BYPASS, so it fails closed on every axis:
 * the flag is opt-in (never the `resolveFeatureEnabled` helper, which treats an
 * unset value as enabled), the credential must be supplied by the environment
 * rather than source, the build must not be production, and the API must be a
 * loopback or private-network host so staging and preview deploys are excluded
 * too. Any single guard is sufficient to disable the button.
 */
export type MockSignInConfig = {
  readonly apiUrl: string;
  readonly enabledFlag: string | undefined;
  readonly production: boolean;
  readonly token: string | undefined;
};

/** Loopback plus the RFC1918 ranges a device on the dev LAN would use. */
function isLocalApiHost(url: string): boolean {
  let hostname: string;
  try {
    ({ hostname } = new URL(url));
  } catch {
    return false;
  }
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
  if (hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]") {
    return true;
  }
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  return false;
}

export function resolveMockSignInEnabled(config: MockSignInConfig): boolean {
  if (config.enabledFlag !== "1") return false;
  if (!config.token?.trim()) return false;
  if (config.production) return false;
  return isLocalApiHost(config.apiUrl);
}

function readMockToken(): string | undefined {
  return process.env.EXPO_PUBLIC_MOCK_SESSION_TOKEN?.trim() || undefined;
}

export function isMockSignInEnabled(): boolean {
  const env = getMobileEnv();
  return resolveMockSignInEnabled({
    apiUrl: env.apiUrl,
    enabledFlag: process.env.EXPO_PUBLIC_ENABLE_MOCK_SIGN_IN,
    production: isProductionMobileEnv(env),
    token: readMockToken(),
  });
}

/**
 * The session the button installs. Returns null whenever the guards fail, so a
 * caller that skipped `isMockSignInEnabled()` still cannot mint one.
 */
export function buildMockSession(): MobileSession | null {
  if (!isMockSignInEnabled()) return null;
  const token = readMockToken();
  if (!token) return null;
  return {
    _id: process.env.EXPO_PUBLIC_MOCK_SESSION_USER_ID?.trim() || "mock-user",
    email:
      process.env.EXPO_PUBLIC_MOCK_SESSION_EMAIL?.trim() ||
      "mock@localhost.test",
    username:
      process.env.EXPO_PUBLIC_MOCK_SESSION_USERNAME?.trim() || "Mock Account",
    access_token: token,
    provider: "mock_local",
    region: process.env.EXPO_PUBLIC_MOCK_SESSION_REGION?.trim() || "TH",
  } as MobileSession;
}
