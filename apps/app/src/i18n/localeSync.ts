import type { MobileApiRequestOptions } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import { getMobileEnv } from "@mobile/config/env";
import type { Locale } from "@mobile/i18n/locales";

/**
 * Push the member's language choice to the API so the SERVER can render copy in
 * it — notification bodies and emails are composed server-side, where the
 * client's `gogocash.locale` is invisible.
 *
 * Best-effort and silent by design. The language picker has already applied the
 * change locally and persisted it; a failed sync means the next server-rendered
 * message is English, which is a degraded translation rather than a broken flow.
 * It must never throw into a language switch or block a sign-in.
 */
const LOCALE_PATH = "/user/locale";

type LocaleSyncClient = {
  patch<TResponse = unknown>(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<TResponse>;
};

type LocaleSyncDependencies = {
  getClient: (apiUrl: string) => Promise<LocaleSyncClient | null>;
  getSession: () => Promise<Record<string, unknown> | null>;
  getEnv: () => { apiUrl: string; accountDataSource: string };
};

const defaultDependencies: LocaleSyncDependencies = {
  getClient: (apiUrl) =>
    getSharedMobileApiClient(apiUrl) as Promise<LocaleSyncClient | null>,
  getSession: async () => {
    const store = await getSharedSessionStore();
    return (await store?.getSession()) as Record<string, unknown> | null;
  },
  getEnv: () => getMobileEnv() as { apiUrl: string; accountDataSource: string },
};

/**
 * Last value successfully written, keyed by the token that wrote it.
 *
 * Keyed by token rather than by locale alone so the dedupe cannot suppress the
 * sign-in write: signing in as a different member re-sends even when the locale
 * did not change, which is exactly the case where the server holds no value yet.
 */
let lastSynced: { token: string; locale: Locale } | null = null;

export function resetUserLocaleSyncForTests(): void {
  lastSynced = null;
}

/**
 * Sync `locale` to `PATCH /user/locale`.
 *
 * Resolves `true` only when the server actually accepted the write, so a caller
 * can distinguish "persisted" from "skipped or failed" without catching.
 * Resolves `false` — never throws — when there is no API URL, no usable session
 * (a signed-out visitor has no account to write to), no client, or the request
 * fails.
 */
export async function syncUserLocale(
  locale: Locale,
  dependencies: Partial<LocaleSyncDependencies> = {},
): Promise<boolean> {
  const deps = { ...defaultDependencies, ...dependencies };
  try {
    const env = deps.getEnv();
    if (!env.apiUrl) {
      return false;
    }

    const session = await deps.getSession();
    if (
      !session ||
      !hasUsableMobileSessionToken(
        session as never,
        env.accountDataSource as never,
      )
    ) {
      // Signed out, or holding the fixtures demo token. Either way there is no
      // account to write to, and the local choice still stands.
      return false;
    }

    const identity = resolveMobileSessionIdentity(session as never);
    if (!identity) {
      return false;
    }
    if (
      lastSynced &&
      lastSynced.token === identity.accessToken &&
      lastSynced.locale === locale
    ) {
      return true;
    }

    const client = await deps.getClient(env.apiUrl);
    if (!client) {
      return false;
    }

    // Pinned to the initiating session: if the account switches mid-flight the
    // shared client aborts rather than writing this member's language onto the
    // next member's document.
    await client.patch(LOCALE_PATH, { locale }, undefined, {
      expectedSessionIdentity: identity,
    });

    lastSynced = { token: identity.accessToken, locale };
    return true;
  } catch {
    // Degrades to server-side English until the next change or sign-in. Never
    // surfaced: the member asked to change a language, not to see a network
    // error.
    return false;
  }
}
