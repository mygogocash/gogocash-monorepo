/** One channel's state, mirroring the Nest NotificationPreferenceState shape. */
export type NotificationChannelState = {
  /** The member's stored choice. */
  enabled: boolean;
  /** False when nothing could be delivered even if enabled (e.g. unverified email). */
  available: boolean;
  /** True while the channel has no transport at all. */
  comingSoon: boolean;
};

export type NotificationPreferences = {
  email: NotificationChannelState;
  line: NotificationChannelState;
};

export type NotificationPreferencePatch = {
  email?: boolean;
};

export type NotificationBaseClient = {
  get<TResponse = unknown>(
    path: string,
    options?: MobileApiRequestOptions,
  ): Promise<TResponse>;
  patch<TResponse = unknown>(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    options?: MobileApiRequestOptions,
  ): Promise<TResponse>;
};

const PREFERENCES_PATH = "/notifications/preferences";

/**
 * Fail-safe local default used only when the server has not answered yet.
 * Never assume opted-in: the toggle must not show ON while the backend would
 * refuse to send.
 */
export const notificationPreferencesFallback: NotificationPreferences = {
  email: { enabled: false, available: false, comingSoon: false },
  line: { enabled: false, available: false, comingSoon: true },
};

function coerceChannel(
  raw: unknown,
  fallback: NotificationChannelState
): NotificationChannelState {
  if (!raw || typeof raw !== "object") {
    return fallback;
  }
  const value = raw as Partial<NotificationChannelState>;
  return {
    enabled: value.enabled === true,
    available: value.available === true,
    comingSoon: value.comingSoon === true,
  };
}

/**
 * Normalise an untrusted response into the exact shape the UI switches on, so a
 * partial/legacy payload can never render a toggle as ON by accident.
 */
export function coerceNotificationPreferences(raw: unknown): NotificationPreferences {
  if (!raw || typeof raw !== "object") {
    return notificationPreferencesFallback;
  }
  const value = raw as Partial<NotificationPreferences>;
  return {
    email: coerceChannel(value.email, notificationPreferencesFallback.email),
    line: coerceChannel(value.line, notificationPreferencesFallback.line),
  };
}

export function createNotificationsApi(
  client: NotificationBaseClient,
  expectedIdentity?: MobileSessionIdentity,
) {
  const requestOptions = expectedIdentity
    ? { expectedSessionIdentity: expectedIdentity }
    : undefined;
  return {
    async getPreferences(): Promise<NotificationPreferences> {
      return coerceNotificationPreferences(
        requestOptions
          ? await client.get(PREFERENCES_PATH, requestOptions)
          : await client.get(PREFERENCES_PATH),
      );
    },
    async updatePreferences(
      patch: NotificationPreferencePatch
    ): Promise<NotificationPreferences> {
      return coerceNotificationPreferences(
        requestOptions
          ? await client.patch(PREFERENCES_PATH, patch, undefined, requestOptions)
          : await client.patch(PREFERENCES_PATH, patch),
      );
    },
  };
}
import type { MobileApiRequestOptions } from "@mobile/api/client";
import type { MobileSessionIdentity } from "@mobile/auth/session";
