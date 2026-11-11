/**
 * Build-time switch for "Add a screenshot" in Report this problem (#5710 E4).
 *
 * Fail-closed, like NEXT_PUBLIC_ENABLE_WEBMCP (`lib/webmcp/flag.ts`): only the
 * literal "1" offers the capture, so unset, "0", "true" or a typo keep it off.
 * It stays off until the PDPA question is answered and the screenshot method
 * is chosen (review of #6098, H1). It is not an ARG in `apps/admin/Dockerfile`,
 * so a value set on Railway never reaches the build: turning it on is a
 * reviewed change, and it goes with `PROBLEM_REPORT_LARGE_BODY=1` on the API.
 *
 * The default reads the literal `process.env.NEXT_PUBLIC_ENABLE_MASKED_CAPTURE`
 * expression on purpose: Next inlines NEXT_PUBLIC_* only where that exact
 * expression appears.
 */
export function isMaskedCaptureEnabled(
  value: string | undefined = process.env.NEXT_PUBLIC_ENABLE_MASKED_CAPTURE,
): boolean {
  return value === "1";
}
