import { useCallback, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { useMobileLogout } from "@mobile/auth/useMobileLogout";
import { getMobileEnv } from "@mobile/config/env";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * "Sign out everywhere" — the client half of #1880.
 *
 * The server primitive is `POST /auth/sign-out-everywhere`: it increments the
 * account's `session_version`, which the guard compares on every request behind
 * a 60s cache. Two consequences shape this UI:
 *
 *  - Revocation on OTHER devices takes up to about a minute, so the copy says
 *    so rather than implying instant effect.
 *  - The increment revokes THIS device's tokens too. Rather than letting the
 *    session die messily on the next 401, the confirm handler tears down
 *    locally right after the server accepts — but only after: tearing down
 *    first would discard the very token the endpoint needs.
 *
 * Two-tap confirm, not typed confirmation. Account deletion asks the member to
 * type DELETE because it is irreversible; this is recoverable by signing back
 * in, so the deletion ceremony would be disproportionate — but one accidental
 * tap must still never sign someone out of every device.
 */

export type SignOutEverywhereResponse = {
  session_version: number;
  success: boolean;
};

async function revokeAllSessions(): Promise<SignOutEverywhereResponse> {
  const env = getMobileEnv();
  const client = await getSharedMobileApiClient(env.apiUrl);
  if (!client) {
    throw new Error("No session client");
  }
  return client.post<SignOutEverywhereResponse>("/auth/sign-out-everywhere");
}

/** Injectable in tests; production uses the real endpoint + logout hook. */
export type SignOutEverywhereSectionProps = {
  logout?: () => Promise<void>;
  revoke?: () => Promise<SignOutEverywhereResponse>;
};

/**
 * The revoke-then-teardown sequence, shared by this section and the design-mix
 * Account Settings page. Resolves true once the server revoked every session.
 */
export function useSignOutEverywhere({
  logout,
  revoke = revokeAllSessions,
}: SignOutEverywhereSectionProps = {}) {
  const tc = useCopy();
  const toast = useToast();
  // The reviewed teardown chokepoint — Firebase sign-out, GoGoTrack monitor,
  // flattened telemetry — same reason the biometric toggle routes through it.
  const { logout: hookLogout } = useMobileLogout();
  const performLogout = logout ?? hookLogout;
  const [pending, setPending] = useState(false);

  const signOutEverywhere = useCallback(async (): Promise<boolean> => {
    if (pending) {
      return false;
    }
    setPending(true);
    try {
      await revoke();
    } catch {
      // The server never revoked, so this device keeps its session. Signing
      // out locally anyway would fake a result the backend did not produce.
      toast.show(tc("Could not sign out everywhere. Please try again."));
      setPending(false);
      return false;
    }
    try {
      await performLogout();
    } catch {
      // The revocation itself succeeded — the guard refuses this device's
      // token within a minute regardless, so a failed local teardown is a
      // cosmetic delay, not a security gap.
    } finally {
      setPending(false);
    }
    return true;
  }, [pending, performLogout, revoke, tc, toast]);

  return { pending, signOutEverywhere };
}

export function SignOutEverywhereSection(props: SignOutEverywhereSectionProps = {}) {
  const styles = useThemedStyles(createSignOutEverywhereSectionStyles);
  const tc = useCopy();
  const { pending, signOutEverywhere } = useSignOutEverywhere(props);
  const [confirming, setConfirming] = useState(false);

  const onConfirm = async () => {
    if (await signOutEverywhere()) {
      setConfirming(false);
    }
  };

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{tc("Sessions")}</Text>
      {confirming ? (
        <View style={styles.confirmBox}>
          <Text style={styles.confirmText}>
            {tc(
              "This signs you out on every device, including this one. Other devices lose access within about a minute. You can sign back in any time.",
            )}
          </Text>
          <View style={styles.confirmActions}>
            <Pressable
              accessibilityRole="button"
              disabled={pending}
              onPress={() => setConfirming(false)}
              style={styles.cancelButton}
            >
              <Text style={styles.cancelButtonText}>{tc("Cancel")}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: pending }}
              disabled={pending}
              onPress={() => {
                void onConfirm();
              }}
              style={[
                styles.dangerButton,
                pending ? styles.dangerButtonDisabled : null,
              ]}
            >
              <Text style={styles.dangerButtonText}>
                {tc(pending ? "Signing out…" : "Yes, sign out everywhere")}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          onPress={() => setConfirming(true)}
          style={styles.triggerButton}
        >
          <Text style={styles.triggerButtonText}>
            {tc("Sign out everywhere")}
          </Text>
        </Pressable>
      )}
      <Text style={styles.note}>
        {tc(
          "Use this if you signed in on a shared or lost device. It does not change your password.",
        )}
      </Text>
    </View>
  );
}

function createSignOutEverywhereSectionStyles(colors: ThemeColors) {
  return StyleSheet.create({
    cancelButton: {
      alignItems: "center",
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.md,
    },
    cancelButtonText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
    },
    confirmActions: {
      flexDirection: "row",
      gap: spacing.sm,
      justifyContent: "flex-end",
    },
    confirmBox: {
      borderColor: colors.danger,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.md,
    },
    confirmText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 20,
    },
    dangerButton: {
      alignItems: "center",
      backgroundColor: colors.danger,
      borderRadius: radii.md,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.md,
    },
    dangerButtonDisabled: {
      opacity: 0.6,
    },
    dangerButtonText: {
      color: colors.white,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
    note: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 18,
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
    triggerButton: {
      alignItems: "center",
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.md,
      paddingVertical: 8,
    },
    triggerButtonText: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
  });
}
