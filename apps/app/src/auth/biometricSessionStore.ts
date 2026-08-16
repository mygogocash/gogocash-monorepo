import { mobileSessionStorageKey, type SecureStoreLike } from "./session";

/**
 * Biometric-gated custody for the mobile refresh token (#1870).
 *
 * Design doc: docs/superpowers/plans/2026-08-15-biometric-reauth-design.md.
 *
 * The credential under the biometric gate is the 30-day `refresh_token` — the
 * only long-lived bearer credential on the device. The 1-day `access_token` is
 * a derivative that can always be re-minted from it, so gating that alone buys
 * nothing.
 *
 * The gate is a keychain ACL (`requireAuthentication`), never a JavaScript
 * boolean beside a plaintext item. A `LocalAuthentication.authenticateAsync()
 * === true` branch is a JS-side decision a repackaged bundle can flip; a
 * `kSecAccessControl` ACL is enforced by the Secure Enclave / Android Keystore.
 * That is also why `expo-local-authentication` is not a dependency here — the
 * `expo-secure-store` we already ship is the stronger primitive.
 */

/**
 * The gated item. Deliberately a SECOND key rather than an ACL on the existing
 * session item.
 *
 * `getItemAsync` prompts on every read when `requireAuthentication` is set, and
 * the shared API client re-reads the session on every request
 * (`sharedSessionStore.ts` memoises the store, explicitly never the value).
 * Gating the single existing item therefore produces a Face ID prompt per HTTP
 * call — the single most likely way this feature ships broken.
 *
 * The trade this buys is real and not free: a stolen unlocked phone still has
 * up to 24 hours of access through the ungated access token. Gating both items
 * closes that window at the cost of a prompt per request, which is unusable.
 */
export const biometricRefreshStorageKey = "gogocash.mobile.session.refresh.v1";

/**
 * A keychain service of its own, per the vendor's warning on
 * `requireAuthentication`: "Complete functionality is unlocked only with a
 * freshly generated key - this would not work in tandem with the
 * `keychainService` value used for the others non-authenticated operations."
 * Sharing the default service with the ungated item would leave the ACL
 * partially applied.
 */
export const biometricKeychainService = "gogocash.biometric.v1";

/** Why a biometric unlock did not produce the credential. */
export type BiometricUnlockFailure =
  /**
   * Cancelled, or the OS locked biometrics out after repeated failures. The two
   * are indistinguishable from JS and both mean the same thing: the session is
   * still on the device and a retry is worth offering. We never count attempts
   * ourselves — the OS owns lockout, and duplicating it creates a second, wrong
   * policy.
   */
  | "cancelled"
  /**
   * The system destroyed the key because biometrics changed — a new fingerprint
   * enrolled, or the face profile re-scanned. Per the vendor: "After a key has
   * been invalidated, it becomes impossible to read its value." The refresh
   * token is gone permanently. This is the most common real-world path into the
   * fallback, not an edge case.
   */
  | "invalidated"
  /**
   * The keychain rejected the gated write. The session is preserved ungated —
   * today's exact behaviour — because stranding the credential is worse than
   * not gating it.
   */
  | "unavailable";

type BiometricSecureStoreOptions = {
  authenticationPrompt?: string;
  keychainAccessible?: number;
  keychainService?: string;
  requireAuthentication?: boolean;
};

/**
 * The subset of `expo-secure-store` this module needs. Structural rather than
 * an import so the unit tests can drive it without a native module, and so the
 * accessibility constant travels with the store that defines it.
 */
export type BiometricSecureStoreLike = {
  WHEN_UNLOCKED_THIS_DEVICE_ONLY?: number;
  deleteItemAsync: (
    key: string,
    options?: BiometricSecureStoreOptions,
  ) => Promise<void> | void;
  getItemAsync: (
    key: string,
    options?: BiometricSecureStoreOptions,
  ) => Promise<string | null>;
  setItemAsync: (
    key: string,
    value: string,
    options?: BiometricSecureStoreOptions,
  ) => Promise<void> | void;
};

export type BiometricGateOptions = {
  /** Reported once per failed unlock so the UI can explain it. Never throws. */
  onFailure?: (failure: BiometricUnlockFailure) => void;
  /** Copy shown in the OS prompt. Caller translates; this module never does. */
  prompt: string;
};

/**
 * Process-lifetime memo of the unlocked refresh token.
 *
 * Without it every `getSession()` re-prompts. With it the prompt happens once
 * per app open, which is the intended UX. This does not weaken anything: today
 * the refresh token is read into the JS heap on every request anyway, so the
 * heap exposure is unchanged — only the disk ACL is new.
 */
let cachedRefreshToken: string | null = null;

/** Test seam. Production has no reason to forget an unlocked credential. */
export function resetBiometricUnlockCacheForTests(): void {
  cachedRefreshToken = null;
}

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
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

function readRefreshToken(value: Record<string, unknown> | null): string {
  const token = value?.refresh_token;
  return typeof token === "string" ? token.trim() : "";
}

export function createBiometricGatedSecureStore(
  secureStore: BiometricSecureStoreLike,
  options: BiometricGateOptions,
): SecureStoreLike {
  const gatedOptions: BiometricSecureStoreOptions = {
    authenticationPrompt: options.prompt,
    keychainService: biometricKeychainService,
    requireAuthentication: true,
    ...(typeof secureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY === "number"
      ? { keychainAccessible: secureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
      : {}),
  };

  const report = (failure: BiometricUnlockFailure): void => {
    try {
      options.onFailure?.(failure);
    } catch {
      // A reporting sink must never turn a recoverable unlock failure into a
      // thrown one — the caller's fallback is what keeps the customer moving.
    }
  };

  /**
   * Removing the gated item before writing it makes every write a *create*.
   * The vendor documents that on iOS "the user is prompted to authenticate only
   * when reading or updating an existing value (not when creating a new one)",
   * so this is what keeps daily token rotation from adding a second prompt.
   * A delete that fails is not interesting — the write is about to overwrite.
   */
  const deleteGatedQuietly = async (): Promise<void> => {
    try {
      await secureStore.deleteItemAsync(
        biometricRefreshStorageKey,
        gatedOptions,
      );
    } catch {
      // Intentionally ignored — see above.
    }
  };

  return {
    async deleteItemAsync(key) {
      if (key !== mobileSessionStorageKey) {
        await secureStore.deleteItemAsync(key);
        return;
      }
      cachedRefreshToken = null;
      await deleteGatedQuietly();
      await secureStore.deleteItemAsync(mobileSessionStorageKey);
    },

    async getItemAsync(key) {
      if (key !== mobileSessionStorageKey) {
        return secureStore.getItemAsync(key);
      }

      const raw = await secureStore.getItemAsync(mobileSessionStorageKey);
      // No session means there is nothing to unlock. Returning before the gated
      // read is what makes biometrics a RESTORE path and never an ENTRY path:
      // an empty store can never raise a prompt, so unlock can only ever
      // re-open a session a consented sign-in previously wrote.
      if (!raw) {
        return null;
      }

      const stored = parseJsonObject(raw);
      // Hand a corrupt blob back untouched so the session store's existing
      // corrupt-value cleanup owns it, exactly as it does today.
      if (!stored) {
        return raw;
      }

      // An ungated blob that still carries its own refresh token has nothing to
      // unlock. Three real sessions look like this — one written by the
      // write-time fallback below, one written before the preference was turned
      // on, and one written after it was turned off — and every one of them
      // would otherwise take the gated path, read `null` from an item that was
      // never created, and be destroyed as "biometrics re-enrolled". Gate only
      // what is actually split.
      if (readRefreshToken(stored)) {
        return raw;
      }

      if (cachedRefreshToken) {
        return JSON.stringify({
          ...stored,
          refresh_token: cachedRefreshToken,
        });
      }

      let gatedRaw: string | null;
      try {
        gatedRaw = await secureStore.getItemAsync(
          biometricRefreshStorageKey,
          gatedOptions,
        );
      } catch {
        // Cancel or OS lockout. Leave the session on the device — a cancel is
        // not a logout — and report null so the router lands on sign-in with a
        // retry available.
        report("cancelled");
        return null;
      }

      const refreshToken = readRefreshToken(parseJsonObject(gatedRaw));
      if (!refreshToken) {
        // `getItemAsync` resolves null for an invalidated key, so a missing
        // value here is the biometrics-changed case. The credential cannot come
        // back; clear the ungated half too rather than leave a session whose
        // access token still works for up to a day.
        report("invalidated");
        await deleteGatedQuietly();
        await secureStore.deleteItemAsync(mobileSessionStorageKey);
        return null;
      }

      cachedRefreshToken = refreshToken;
      return JSON.stringify({ ...stored, refresh_token: refreshToken });
    },

    async setItemAsync(key, value) {
      if (key !== mobileSessionStorageKey) {
        await secureStore.setItemAsync(key, value);
        return;
      }

      const stored = parseJsonObject(value);
      const refreshToken = readRefreshToken(stored);
      if (!stored || !refreshToken) {
        // Nothing worth gating. Drop any stale gated item so a later unlock
        // cannot resurrect a refresh token this session no longer owns.
        cachedRefreshToken = null;
        await deleteGatedQuietly();
        await secureStore.setItemAsync(mobileSessionStorageKey, value);
        return;
      }

      const { refresh_token: gatedField, ...ungated } = stored;
      void gatedField;
      await deleteGatedQuietly();
      try {
        await secureStore.setItemAsync(
          biometricRefreshStorageKey,
          JSON.stringify({ refresh_token: refreshToken }),
          gatedOptions,
        );
      } catch {
        // The keychain refused the gated write. Persist the whole session
        // ungated — today's exact behaviour — because a session missing its
        // refresh token is stranded, which is strictly worse than an ungated
        // one. The caller turns the preference off on this signal.
        cachedRefreshToken = null;
        report("unavailable");
        await secureStore.setItemAsync(mobileSessionStorageKey, value);
        return;
      }

      cachedRefreshToken = refreshToken;
      await secureStore.setItemAsync(
        mobileSessionStorageKey,
        JSON.stringify(ungated),
      );
    },
  };
}
