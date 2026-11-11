import { clearAllRecentRecords } from "@/redesign/frame/recentPaletteRecords";

export type AdminSignOutDependencies = {
  directApi: boolean;
  revokeDirectSession(): Promise<void>;
  revokeBffSession(): Promise<void>;
  nextAuthSignOut(): Promise<void>;
  clearMockSession(): void;
  redirectToSignIn(): void;
};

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
