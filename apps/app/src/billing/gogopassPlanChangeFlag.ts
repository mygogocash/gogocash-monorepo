/**
 * In-app GoGoPass plan change (brief section 9, slice B3): monthly <-> yearly
 * from the /membership manage view, in the store that sold the subscription.
 *
 * Fail-CLOSED, the opposite of featureFlags.ts's default-on contract: only the
 * literal "1" enables it. An omitted EAS env or Docker ARG is `undefined`, and
 * that must never open a store sheet that changes what a paying member is
 * billed. It also needs `isGoGoPassEnabled()`, a native store client and the
 * server's `planChange.allowed` before anything shows.
 *
 * Integration: pin "0" on every eas.json profile and both web Dockerfiles, and
 * add the name to FAIL_CLOSED in expo-public-enable-flags.test.ts if this
 * moves into featureFlags.ts.
 */
export function resolveGoGoPassPlanChangeEnabled(
  value: string | undefined,
): boolean {
  return value === "1";
}

export function isGoGoPassPlanChangeEnabled(): boolean {
  return resolveGoGoPassPlanChangeEnabled(
    process.env.EXPO_PUBLIC_ENABLE_GOGOPASS_PLAN_CHANGE,
  );
}
