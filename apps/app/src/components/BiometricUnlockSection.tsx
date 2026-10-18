import { useCallback, useEffect, useState } from "react";
import { Platform, StyleSheet, Switch, View } from "react-native";

import {
  biometricUnlockPromptCopy,
  disableBiometricUnlock,
  enableBiometricUnlock,
  isBiometricUnlockAvailable,
  readBiometricUnlockPreference,
  type BiometricSecureStoreGate,
} from "@mobile/auth/biometricUnlock";
import { useMobileLogout } from "@mobile/auth/useMobileLogout";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Text } from "@mobile/theme/AppText";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * Account Settings toggle for biometric unlock (#1870).
 *
 * Three things this control deliberately is NOT:
 *  - not forced. It is off until asked for, and nothing prompts for it during
 *    sign-in. A member who never opens this screen keeps today's behaviour.
 *  - not a sign-in method. It re-opens a session that already exists; it can
 *    never create one. See `biometric-reauth-consent-invariant.test.ts`.
 *  - not remote revocation. Turning it off deletes a keychain item on THIS
 *    device and revokes nothing server-side, so the copy claims device
 *    convenience and never "sign out everywhere".
 *
 * The section renders nothing at all when unavailable — flag off, web, no
 * enrolled biometric — rather than rendering a disabled row, because a greyed
 * toggle invites "why can't I turn this on?" with no answer we can give.
 */

/** Injected in tests; production resolves the real `expo-secure-store`. */
export type BiometricUnlockSectionProps = {
  loadSecureStore?: () => Promise<BiometricSecureStoreGate | null>;
  platformOs?: string;
};

async function loadExpoSecureStore(): Promise<BiometricSecureStoreGate | null> {
  try {
    const secureStore = await import("expo-secure-store");
    if (
      typeof secureStore.getItemAsync !== "function" ||
      typeof secureStore.setItemAsync !== "function" ||
      typeof secureStore.deleteItemAsync !== "function"
    ) {
      return null;
    }
    return secureStore;
  } catch {
    return null;
  }
}

/**
 * The biometric-unlock switch's state and toggle, shared by today's Account
 * Settings card and the design-mix settings row. Unavailable (and hidden) unless
 * the native keychain gate exists and the device has a secure biometric enrolled.
 */
export function useBiometricUnlockSetting({
  loadSecureStore = loadExpoSecureStore,
  platformOs = Platform.OS,
}: BiometricUnlockSectionProps = {}) {
  const tc = useCopy();
  const toast = useToast();
  // Reuse the reviewed logout chokepoint rather than calling
  // `clearMobileAppSession` directly. It also signs out Firebase, disables the
  // GoGoTrack background monitor, and flattens `AggregateError.errors` into
  // telemetry — a raw call here would sign the member out while skipping all
  // three, which is the #1444 blind spot `session-teardown-diagnostics` fences.
  const { logout } = useMobileLogout();

  const [secureStore, setSecureStore] =
    useState<BiometricSecureStoreGate | null>(null);
  const [available, setAvailable] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const store = await loadSecureStore();
      if (
        cancelled ||
        !store ||
        !isBiometricUnlockAvailable(store, platformOs)
      ) {
        return;
      }
      const preference = await readBiometricUnlockPreference(store);
      if (cancelled) {
        return;
      }
      setSecureStore(store);
      setAvailable(true);
      setEnabled(preference);
    })();
    return () => {
      cancelled = true;
    };
  }, [loadSecureStore, platformOs]);

  const onToggle = useCallback(
    async (next: boolean) => {
      if (!secureStore || pending) {
        return;
      }
      setPending(true);
      try {
        const result = next
          ? await enableBiometricUnlock({
              prompt: tc(biometricUnlockPromptCopy),
              secureStore,
            })
          : await disableBiometricUnlock({
              clearSession: logout,
              prompt: tc(biometricUnlockPromptCopy),
              secureStore,
            });

        if (result.ok) {
          // Quote the stored outcome, never the tap. The switch already moved.
          setEnabled(next);
          toast.show(
            tc(
              next
                ? "Biometric unlock is on for this device."
                : "Biometric unlock is off. Your saved sign-in is deleted from this device's keychain.",
            ),
          );
          return;
        }

        setEnabled(false);
        toast.show(
          tc(
            result.reason === "no-session"
              ? "Sign in first, then you can turn on biometric unlock."
              : "We could not confirm it was you, so you have been signed out on this device.",
          ),
        );
      } catch {
        // Never leave the switch showing a state the keychain does not hold.
        setEnabled(await readBiometricUnlockPreference(secureStore));
        toast.show(tc("Could not change biometric unlock. Please try again."));
      } finally {
        setPending(false);
      }
    },
    [logout, pending, secureStore, tc, toast],
  );


  return { available, enabled, onToggle, pending };
}

export function BiometricUnlockSection({
  loadSecureStore = loadExpoSecureStore,
  platformOs = Platform.OS,
}: BiometricUnlockSectionProps = {}) {
  const styles = useThemedStyles(createBiometricUnlockSectionStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { available, enabled, onToggle, pending } = useBiometricUnlockSetting({ loadSecureStore, platformOs });

  if (!available) {
    return null;
  }

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{tc("Biometric unlock")}</Text>
      <View style={styles.row}>
        <View style={styles.copy}>
          <Text numberOfLines={2} style={styles.label}>
            {tc("Unlock with Face ID or fingerprint")}
          </Text>
        </View>
        <Switch
          accessibilityLabel={tc("Unlock with Face ID or fingerprint")}
          disabled={pending}
          ios_backgroundColor={colors.border}
          onValueChange={(next) => {
            void onToggle(next);
          }}
          style={pending ? styles.switchDisabled : undefined}
          thumbColor={colors.white}
          trackColor={{ false: colors.border, true: colors.primary }}
          value={enabled}
        />
      </View>
      <Text style={styles.note}>
        {tc(
          "Keeps you signed in on this device without typing anything. It does not sign you out anywhere else, and you can always sign in the normal way.",
        )}
      </Text>
    </View>
  );
}

function createBiometricUnlockSectionStyles(colors: ThemeColors) {
  return StyleSheet.create({
    copy: {
      alignItems: "center",
      flex: 1,
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 12,
      minWidth: 0,
    },
    label: {
      color: colors.muted,
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 17,
      minWidth: 0,
    },
    note: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 18,
    },
    row: {
      alignItems: "center",
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      // Matches `notificationRow`. The Switch paints well above the 24pt
      // WCAG 2.2 floor on its own, so the row height is about visual rhythm
      // with the notification rows, not about the tap target.
      minHeight: 56,
      paddingHorizontal: spacing.md,
      paddingVertical: 8,
    },
    section: {
      gap: spacing.md,
    },
    sectionTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "600",
    },
    switchDisabled: {
      opacity: 0.6,
    },
  });
}
