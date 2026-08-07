/**
 * Whether the mock admin password (1234) is accepted without a real API check.
 * - Real API configured (NEXT_PUBLIC_API_URL set): never allowed.
 * - Local dev: allowed.
 * - Staging / internal servers: set ALLOW_MOCK_ADMIN_PASSWORD=true.
 * - Firebase static export: NEXT_PUBLIC_FIREBASE_STATIC=1 at build time (internal review builds).
 */
import { isAdminApiConfigured } from "@/lib/adminApiMode";

/**
 * Read explicitly rather than as `process.env` so a client component can pass
 * the handful of values Next inlines into the browser bundle. The sign-in page
 * decides whether to OFFER the mock button from this same function, because
 * offering one the server then refuses is indistinguishable, to an operator,
 * from the login being broken.
 */
export type MockAdminAuthEnv = {
  ALLOW_MOCK_ADMIN_PASSWORD?: string;
  NEXT_PUBLIC_API_URL?: string;
  NODE_ENV?: string;
  NEXT_PUBLIC_FIREBASE_STATIC?: string;
};

export function isMockAdminPasswordAllowed(
  env: MockAdminAuthEnv = process.env,
): boolean {
  // Explicit opt-in wins (e.g. an internal-test env where both a real API
  // URL and a mock-auth shortcut are desired). Must be set deliberately.
  if (env.ALLOW_MOCK_ADMIN_PASSWORD === "true") return true;
  // Real API is the source of truth — never bypass with mock password.
  if (isAdminApiConfigured(env.NEXT_PUBLIC_API_URL)) return false;
  if (env.NODE_ENV === "development") return true;
  if (env.NEXT_PUBLIC_FIREBASE_STATIC === "1") return true;
  return false;
}
