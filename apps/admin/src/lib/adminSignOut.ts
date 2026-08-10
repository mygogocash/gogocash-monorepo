export type AdminSignOutDependencies = {
  directApi: boolean;
  revokeDirectSession(): Promise<void>;
  revokeBffSession(): Promise<void>;
  nextAuthSignOut(): Promise<void>;
  clearMockSession(): void;
  redirectToSignIn(): void;
};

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
    dependencies.clearMockSession();
    dependencies.redirectToSignIn();
    return;
  }

  await dependencies.revokeBffSession();
  dependencies.clearMockSession();
  await dependencies.nextAuthSignOut();
}
