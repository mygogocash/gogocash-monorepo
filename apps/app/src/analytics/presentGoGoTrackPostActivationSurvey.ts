/**
 * Node / `tsc` fallback. Metro resolves `.web.ts` / `.native.ts`.
 * Keep this module free of posthog-js so gototrack unit tests stay node-only.
 */
export function presentGoGoTrackPostActivationSurvey(): void {
  return;
}
