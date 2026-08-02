let authProviderLifecycleTail: Promise<void> = Promise.resolve();
let activeAuthProviderLifecycleLease: AuthProviderLifecycleLease | null = null;

export type AuthProviderLifecycleLease = {
  readonly id: symbol;
};

/**
 * Serialize mutations of process-wide authentication SDK state.
 *
 * Google Sign-In, RNFB Auth, and Firebase Web Auth each expose a singleton
 * credential store. Login and logout must not mutate those singletons at the
 * same time, or an older account's teardown can sign out a newer account after
 * its provider login succeeds. Keep backend exchanges and session persistence
 * outside this queue so a slow API cannot block explicit logout.
 */
export function runAuthProviderLifecycle<T>(
  operation: (lease: AuthProviderLifecycleLease) => Promise<T> | T,
  existingLease?: AuthProviderLifecycleLease,
): Promise<T> {
  if (existingLease) {
    if (existingLease !== activeAuthProviderLifecycleLease) {
      return Promise.reject(
        new Error("The auth provider lifecycle lease is no longer active."),
      );
    }
    try {
      return Promise.resolve(operation(existingLease));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  const run = async () => {
    const lease: AuthProviderLifecycleLease = {
      id: Symbol("auth-provider-lifecycle"),
    };
    activeAuthProviderLifecycleLease = lease;
    try {
      return await operation(lease);
    } finally {
      if (activeAuthProviderLifecycleLease === lease) {
        activeAuthProviderLifecycleLease = null;
      }
    }
  };
  const result = authProviderLifecycleTail.then(run, run);
  authProviderLifecycleTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
