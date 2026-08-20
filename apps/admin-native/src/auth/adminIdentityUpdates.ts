/**
 * Identity-only bridge from the API client into React session state.
 *
 * Tokens deliberately cannot cross this boundary. They stay in SecureStore and
 * inside the API client; listeners receive only the fields the UI needs for
 * routing, role controls, and the advisory native-write switch.
 */
import type { AdminCountrySet, AdminGeoScope } from "@admin/auth/adminGeoScope";

export type AdminIdentity = {
  _id: string;
  role: string;
  writesEnabled: boolean;
  scope?: AdminGeoScope;
  countrySet?: AdminCountrySet;
};

export type AdminIdentityListener = (identity: AdminIdentity | null) => void;

export type AdminIdentityUpdates = {
  publish(identity: AdminIdentity | null): void;
  subscribe(listener: AdminIdentityListener): () => void;
};

function cloneScope(scope: AdminGeoScope): AdminGeoScope {
  return {
    kind: scope.kind,
    ...(scope.regionIds ? { regionIds: [...scope.regionIds] } : {}),
    ...(scope.countryCodes ? { countryCodes: [...scope.countryCodes] } : {}),
  };
}

function cloneCountrySet(countrySet: AdminCountrySet): AdminCountrySet {
  return countrySet === "all" ? "all" : [...countrySet];
}

export function createAdminIdentityUpdates(): AdminIdentityUpdates {
  const listeners = new Set<AdminIdentityListener>();

  return {
    publish(identity) {
      // Clone identity fields only. Even a JavaScript caller that passes an
      // object with token-shaped extras cannot leak them to React listeners.
      // Scope stays in memory — it is never written to SecureStore.
      const safeIdentity = identity
        ? {
            _id: identity._id,
            role: identity.role,
            writesEnabled: identity.writesEnabled === true,
            ...(identity.scope ? { scope: cloneScope(identity.scope) } : {}),
            ...(identity.countrySet !== undefined
              ? { countrySet: cloneCountrySet(identity.countrySet) }
              : {}),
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
