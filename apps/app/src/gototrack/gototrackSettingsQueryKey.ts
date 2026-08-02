import {
  resolveMobileSessionAccountScope,
  type MobileSession,
} from "@mobile/auth/session";

export function resolveGoGoTrackSettingsSessionScope(
  session: Pick<MobileSession, "_id" | "access_token"> | null | undefined,
): string {
  return resolveMobileSessionAccountScope(session) ?? "anon";
}

export function resolveGoGoTrackSettingsQueryKey(apiUrl: string, sessionScope: string) {
  return ["gototrack-settings", apiUrl, sessionScope] as const;
}

export function resolveGoGoTrackSettingsOverrideQueryKey(apiToken: object) {
  return ["gototrack-settings", "override", apiToken] as const;
}
