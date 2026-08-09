/**
 * Runtime config. Staging is the default on purpose: this app is dark, and a
 * build that silently pointed at production would be the worst kind of default.
 */
const STAGING_API = "https://api-staging.gogocash.co";

/*
 * EXPO_PUBLIC_ADMIN_NATIVE_ENABLED USED TO LIVE HERE, AND WAS REMOVED.
 *
 * It read like a second kill switch beside the API's
 * ADMIN_NATIVE_SESSION_ENABLED, and it was never called by anything. Wiring it
 * up would not have helped: EXPO_PUBLIC_* is inlined by Metro at BUILD time, so
 * on a native binary the value cannot be changed without shipping a new build.
 * A switch that needs an EAS build and a store review is not a switch you can
 * throw during an incident.
 *
 * The API flag is the real one — server-side, exact-string "true", and it 404s
 * both native session routes the moment it is unset. Keeping a decorative
 * second layer is worse than having one, because it reads as defence in depth
 * in a security review.
 */

export function resolveApiBaseUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  const configured = env.EXPO_PUBLIC_API_URL?.trim();
  return (configured || STAGING_API).replace(/\/+$/, "");
}
