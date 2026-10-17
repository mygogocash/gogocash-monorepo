/**
 * Build-time switch for the admin panel's in-page WebMCP tools.
 *
 * Fail-closed, like the customer site's EXPO_PUBLIC_ENABLE_WEBMCP: only the
 * literal "1" registers tools. The tools hand redacted admin data to whatever
 * agent the operator's browser runs, so a typo or "true" must keep them off.
 *
 * The default reads the literal `process.env.NEXT_PUBLIC_ENABLE_WEBMCP`
 * expression on purpose: Next inlines NEXT_PUBLIC_* only where that exact
 * expression appears, so it must be declared as a Dockerfile ARG too.
 */
export function isAdminWebMcpEnabled(
  value: string | undefined = process.env.NEXT_PUBLIC_ENABLE_WEBMCP,
): boolean {
  return value === "1";
}
