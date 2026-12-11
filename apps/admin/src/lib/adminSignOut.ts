import {
  CLOUDFLARE_ACCESS_LOGOUT_PATH,
  shouldUseAccessLogout,
} from "@/lib/cloudflareAccessSso";
import { clearAllRecentRecords } from "@/redesign/frame/recentPaletteRecords";

export type AdminSignOutDependencies = {
  directApi: boolean;
  revokeDirectSession(): Promise<void>;
  revokeBffSession(): Promise<void>;
  nextAuthSignOut(): Promise<void>;
  clearMockSession(): void;
  redirectToSignIn(): void;
};

export type HostAwareSignOutInput = {
  hostname: string;
  directApi: boolean;
  revokeDirectSession(): Promise<void>;
  revokeBffSession(): Promise<void>;
  nextAuthSignOut: (options: {
    callbackUrl?: string;
    redirect?: boolean;
  }) => Promise<unknown>;
  clearMockSession(): void;
  navigate: (url: string) => void;
};

/**
 * Shared sign-out runner for both FrameProfileMenu and UserDropdown: revokes
 * the Nest session and routes operators on Cloudflare Access hosts through
 * `/cdn-cgi/access/logout` so Google/Passkey SSO does not immediately re-login.
 */
export async function performHostAwareAdminSignOut(
  input: HostAwareSignOutInput,
): Promise<void> {
  const useAccessLogout = shouldUseAccessLogout(input.hostname);
  await performAdminSignOut({
    directApi: input.directApi,
    revokeDirectSession: input.revokeDirectSession,
    revokeBffSession: input.revokeBffSession,
    nextAuthSignOut: async () => {
      if (useAccessLogout) {
        await input.nextAuthSignOut({ redirect: false });
        input.navigate(CLOUDFLARE_ACCESS_LOGOUT_PATH);
        return;
      }
      await input.nextAuthSignOut({ callbackUrl: "/signin" });
    },
    clearMockSession: input.clearMockSession,
    redirectToSignIn: () => {
      input.navigate(
        useAccessLogout ? CLOUDFLARE_ACCESS_LOGOUT_PATH : "/signin",
      );
    },
  });
}

/**
 * Drops the mock-mode marker. A browser that blocks site data throws on
 * `localStorage` (#5705, review round 1 L4); the server session is already
 * revoked by then, so the throw must not stop the cookie clear or the
 * redirect and show "sign out failed" for a sign-out that worked.
 */
function clearMockSessionSafely(dependencies: AdminSignOutDependencies) {
  try {
    dependencies.clearMockSession();
  } catch {
    /* site data blocked: there is no mock marker to clear */
  }
}

/**
 * Select the logout contract that matches the login transport.
 *
 * Both transports revoke their authoritative server credential before the UI
 * discards local state or redirects. If revocation is uncertain, every local
 * signal is left intact so the operator sees an honest retryable failure.
 */
export async function performAdminSignOut(
  dependencies: AdminSignOutDependencies,
): Promise<void> {
  if (dependencies.directApi) {
    await dependencies.revokeDirectSession();
    clearMockSessionSafely(dependencies);
    clearAllRecentRecords();
    dependencies.redirectToSignIn();
    return;
  }

  await dependencies.revokeBffSession();
  clearMockSessionSafely(dependencies);
  clearAllRecentRecords();
  await dependencies.nextAuthSignOut();
}
