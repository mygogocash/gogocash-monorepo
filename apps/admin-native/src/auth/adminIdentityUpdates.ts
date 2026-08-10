/**
 * Identity-only bridge from the API client into React session state.
 *
 * Tokens deliberately cannot cross this boundary. They stay in SecureStore and
 * inside the API client; listeners receive only the fields the UI needs for
 * routing, role controls, and the advisory native-write switch.
 */
export type AdminIdentity = {
  _id: string;
  role: string;
  writesEnabled: boolean;
};

export type AdminIdentityListener = (identity: AdminIdentity | null) => void;

export type AdminIdentityUpdates = {
  publish(identity: AdminIdentity | null): void;
  subscribe(listener: AdminIdentityListener): () => void;
};

export function createAdminIdentityUpdates(): AdminIdentityUpdates {
  const listeners = new Set<AdminIdentityListener>();

  return {
    publish(identity) {
      // Clone exactly three fields. Even a JavaScript caller that passes an
      // object with token-shaped extras cannot leak them to React listeners.
      const safeIdentity = identity
        ? {
            _id: identity._id,
            role: identity.role,
            writesEnabled: identity.writesEnabled === true,
          }
        : null;
      for (const listener of listeners) {
        // A broken view must not turn a successful token rotation into an auth
        // failure for every request sharing this client.
        try {
          listener(safeIdentity);
        } catch {
          // React will report its own render error through its boundary.
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const sharedAdminIdentityUpdates = createAdminIdentityUpdates();
