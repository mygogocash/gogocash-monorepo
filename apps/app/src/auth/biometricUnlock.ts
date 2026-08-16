import { Platform } from "react-native";

import { isBiometricUnlockEnabled } from "@mobile/config/featureFlags";
import { isSupportedLocale } from "@mobile/i18n/locales";
import { readStoredLocaleSync } from "@mobile/i18n/localeStorage";
import { translateCopy } from "@mobile/i18n/messages";

import {
  biometricRefreshStorageKey,
  createBiometricGatedSecureStore,
  type BiometricSecureStoreLike,
} from "./biometricSessionStore";
import { mobileSessionStorageKey } from "./session";

/**
 * Enable / disable lifecycle for biometric unlock (#1870).
 *
 * Design doc: docs/superpowers/plans/2026-08-15-biometric-reauth-design.md §5.
 *
 * Deliberately free of React and of `expo-secure-store` imports — the store
 * arrives injected — so the whole lifecycle is unit-testable without a native
 * module. The screen owns prompting and copy; this owns custody.
 */

/**
 * Ordinary UNGATED preference key, matching the `promptSettingsStorage` idiom.
 *
 * Gating the preference itself would be circular: reading "is biometrics on?"
 * would raise a biometric prompt. On a rooted device this boolean can be
 * flipped to false, downgrading to today's ungated behaviour — an accepted
 * limitation, not an oversight, since that is exactly today's posture.
 */
export const biometricPreferenceStorageKey = "gogocash.biometric.enabled.v1";

/**
 * A secure store that can also answer the capability question. `expo-secure-store`
 * satisfies this structurally; the UI passes one straight through.
 */
export type BiometricSecureStoreGate = BiometricSecureStoreLike & {
  canUseBiometricAuthentication?: () => boolean;
};

export type BiometricSetupResult =
  | { ok: false; reason: "no-session" | "signed-out" }
  | { ok: true };

/** English source string for the OS prompt. Keyed into the mobile catalogs. */
export const biometricUnlockPromptCopy = "Unlock GoGoCash";

/**
 * Copy for the OS prompt, resolved without React.
 *
 * The session store is not a component, so `useCopy` is unavailable — this
 * reads the persisted locale synchronously and runs the same pure
 * `translateCopy` the hook wraps. An unreadable or unsupported locale falls
 * back to English, which is `translateCopy`'s own behaviour anyway.
 *
 * Note this is NOT the Info.plist `NSFaceIDUsageDescription`. That string is
 * written at prebuild and localised through `InfoPlist.strings`, a separate
 * mechanism `translateCopy` does not cover.
 */
export function resolveBiometricUnlockPrompt(): string {
  try {
    const stored = readStoredLocaleSync();
    const locale = stored && isSupportedLocale(stored) ? stored : "en";
    return translateCopy(biometricUnlockPromptCopy, locale);
  } catch {
    return biometricUnlockPromptCopy;
  }
}

type EnableOptions = {
  /** Copy for the OS prompt. The caller translates. */
  prompt: string;
  secureStore: BiometricSecureStoreLike;
};

type DisableOptions = EnableOptions & {
  /** `clearMobileAppSession`, injected so this module stays React-free. */
  clearSession: () => Promise<void>;
};

/**
 * Whether the toggle may be shown at all.
 *
 * Three gates, all of which must hold:
 *  - the rollout flag, which fails closed (see `isBiometricUnlockEnabled`);
 *  - a native platform — web has no keychain to gate, and shipping a WebAuthn
 *    variant under this flag would be a different feature wearing this name;
 *  - `canUseBiometricAuthentication()`, which returns false both when the
 *    hardware is absent AND when the enrolled method is not sufficiently
 *    secure. A store that does not expose the probe is treated as incapable
 *    rather than assumed capable — an SDK too old to answer must not read as a
 *    yes.
 *
 * Availability never gates the session WRITE path. A member with no enrolled
 * biometric keeps today's behaviour exactly; the toggle is simply not offered.
 */
export function isBiometricUnlockAvailable(
  secureStore: BiometricSecureStoreGate,
  // Injected rather than read inline so the web exclusion is actually testable.
  // The app unit suite runs in node against react-native-web, where `Platform.OS`
  // is already "web" — a check that reads it directly passes for the wrong
  // reason and pins nothing.
  platformOs: string = Platform.OS,
): boolean {
  if (!isBiometricUnlockEnabled() || platformOs === "web") {
    return false;
  }
  if (typeof secureStore.canUseBiometricAuthentication !== "function") {
    return false;
  }
  try {
    return secureStore.canUseBiometricAuthentication() === true;
  } catch {
    return false;
  }
}

export async function readBiometricUnlockPreference(
  secureStore: BiometricSecureStoreLike,
): Promise<boolean> {
  try {
    return (
      (await secureStore.getItemAsync(biometricPreferenceStorageKey)) === "1"
    );
  } catch {
    // An unreadable preference is a disabled preference. Never assume ON — that
    // would make the app expect a gated item that may not exist.
    return false;
  }
}

async function writeBiometricUnlockPreference(
  secureStore: BiometricSecureStoreLike,
  enabled: boolean,
): Promise<void> {
  await secureStore.setItemAsync(
    biometricPreferenceStorageKey,
    enabled ? "1" : "0",
  );
}

function parseSession(raw: string | null): Record<string, unknown> | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function hasRefreshToken(session: Record<string, unknown> | null): boolean {
  return typeof session?.refresh_token === "string"
    ? session.refresh_token.trim().length > 0
    : false;
}

/**
 * Move the existing session's refresh token behind the biometric ACL.
 *
 * Refuses when there is no session to protect. That refusal is what keeps
 * biometrics a RESTORE path and never an ENTRY path — there is no branch here
 * that mints, registers, or links an account, so unlock can only ever re-open a
 * session that `CustomerAuthScreen` (where the consent wall lives) already
 * created.
 */
export async function enableBiometricUnlock({
  prompt,
  secureStore,
}: EnableOptions): Promise<BiometricSetupResult> {
  const stored = parseSession(
    await secureStore.getItemAsync(mobileSessionStorageKey),
  );
  if (!hasRefreshToken(stored)) {
    return { ok: false, reason: "no-session" };
  }

  const gated = createBiometricGatedSecureStore(secureStore, { prompt });
  await gated.setItemAsync(mobileSessionStorageKey, JSON.stringify(stored));
  await writeBiometricUnlockPreference(secureStore, true);
  return { ok: true };
}

/**
 * Return the credential to ungated storage, leaving the member signed in.
 *
 * Order matters and differs from the design doc, which had the gated delete
 * first: once that item is deleted the refresh token is unrecoverable, so the
 * "re-write it ungated" step would have nothing left to write. Reading through
 * the gated store first normally costs no extra prompt, because the app-open
 * unlock already cached the credential.
 *
 * Every failure path still ends with the credential unreachable. Signing the
 * member out is the acceptable worst case; leaving a gated item they asked us
 * to remove is not.
 *
 * Note what this does NOT do: nothing here revokes anything server-side. The
 * customer refresh token is a stateless 30-day JWT whose only backend kill
 * switch is disabling the whole account, so no copy attached to this control
 * may imply remote revocation.
 */
export async function disableBiometricUnlock({
  clearSession,
  prompt,
  secureStore,
}: DisableOptions): Promise<BiometricSetupResult> {
  const gated = createBiometricGatedSecureStore(secureStore, { prompt });

  const signOut = async (): Promise<BiometricSetupResult> => {
    // Remove the gated item here rather than trusting `clearSession` to reach
    // it. Whether it does depends on which store the caller happens to be
    // holding, and "the credential is unreachable" is this function's promise,
    // not the caller's. Best-effort: if the keychain refuses the delete — iOS
    // can demand a biometric check the member just failed — the item survives,
    // and the sign-out below is the compensating control.
    try {
      await secureStore.deleteItemAsync(biometricRefreshStorageKey);
    } catch {
      // See above.
    }
    // Preference before teardown: if the sign-out itself fails, the next launch
    // must not still believe the credential is gated.
    await writeBiometricUnlockPreference(secureStore, false);
    await clearSession();
    return { ok: false, reason: "signed-out" };
  };

  const restored = parseSession(
    await gated.getItemAsync(mobileSessionStorageKey),
  );
  if (!hasRefreshToken(restored)) {
    // The unlock was cancelled, locked out, or the key was invalidated. We
    // cannot hand the credential back, so it must not survive.
    return signOut();
  }

  try {
    await secureStore.deleteItemAsync(biometricRefreshStorageKey);
  } catch {
    // iOS can require a successful biometric check to delete a
    // `requireAuthentication` item. If that check cannot complete, the gated
    // item stays on the device — so the session it protects must not.
    return signOut();
  }

  await writeBiometricUnlockPreference(secureStore, false);
  await secureStore.setItemAsync(
    mobileSessionStorageKey,
    JSON.stringify(restored),
  );
  return { ok: true };
}
