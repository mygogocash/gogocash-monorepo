import {
  resolveMobileSessionAccountScope,
  type MobileSession,
} from "@mobile/auth/session";

export function resolvePayoutMethodsSessionScope(
  session: Pick<MobileSession, "_id" | "access_token"> | null | undefined,
): string {
  return resolveMobileSessionAccountScope(session) ?? "anon";
}

export function resolvePayoutMethodsQueryKey(apiUrl: string, sessionScope: string) {
  return ["payout-methods", apiUrl, sessionScope] as const;
}
