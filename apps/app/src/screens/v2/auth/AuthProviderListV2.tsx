import type { ReactNode } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { Mail } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import { AuthDecorative } from "./authV2Parts";
import type { CustomerAuthV2ViewModel } from "./authV2ViewModel";

/** Pill height (dp). Taller than the 44dp floor so the icon has air. */
const PILL_HEIGHT = 48;
const PILL_BORDER = 1.5;
const ICON_SIZE = 20;
const ICON_INSET = 16;

type AuthProviderListV2Props = Omit<
  NonNullable<CustomerAuthV2ViewModel["providers"]>,
  "dividerText"
> & {
  /** `null` drops the divider row (the More options group has none). */
  dividerText: string | null;
  testID?: string;
  /**
   * Welcome v2 (owner call 2026-09-30): "Continue with Email" as the last
   * pill of the same list, so email reads as one more way in.
   */
  emailPill?: { label: string; onPress(): void; disabled: boolean };
};

/*
 * "Other ways to sign in": full-width outline pills, one per provider, in the
 * order the screen resolved (SEEN Grab: white full-width pills, brand icon on
 * the left, centred label). Every pill is the same size, so no provider is
 * visually preferred.
 *
 * Presentation only. The list, its order, and every flag come from the
 * screen. `blocked` (consent missing) keeps the pill pressable at full
 * contrast so the tap can explain the block (#1477); only `disabled` (a
 * sign-in already in flight) makes it inert. The busy pill swaps its icon for
 * a spinner.
 */
export function AuthProviderListV2({
  list,
  dividerText,
  onPress,
  blocked,
  blockedHint,
  disabled,
  busyProviderId,
  renderIcon,
  testID = "auth-v2-provider-list",
  emailPill,
}: AuthProviderListV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();

  return (
    <View style={[styles.block, dividerText === null ? styles.blockPlain : null]} testID={testID}>
      {dividerText === null ? null : (
        <View style={styles.dividerRow}>
          <View style={[styles.dividerLine, { backgroundColor: surfaces.borderSubtle }]} />
          <Text style={[styles.dividerText, { color: colors.muted }]}>{dividerText}</Text>
          <View style={[styles.dividerLine, { backgroundColor: surfaces.borderSubtle }]} />
        </View>
      )}
      <View style={styles.pills}>
        {list.map((provider) => (
          <ProviderPill
            blocked={blocked}
            blockedHint={blockedHint}
            busy={busyProviderId === provider.id}
            disabled={disabled}
            key={provider.id}
            label={
              provider.id === "wallet"
                ? tc(provider.label)
                : tc("Continue with {provider}", { provider: provider.label })
            }
            onPress={() => onPress(provider)}
            icon={renderIcon(provider)}
            testID={`auth-v2-provider-${provider.id}`}
          />
        ))}
        {emailPill ? (
          <ProviderPill
            blocked={false}
            blockedHint={undefined}
            busy={false}
            disabled={emailPill.disabled}
            icon={<Mail color={colors.ink} size={ICON_SIZE} />}
            label={emailPill.label}
            onPress={emailPill.onPress}
            testID="auth-v2-provider-email"
          />
        ) : null}
      </View>
    </View>
  );
}

function ProviderPill({
  blocked,
  blockedHint,
  busy,
  disabled,
  label,
  onPress,
  icon,
  testID,
}: {
  blocked: boolean;
  blockedHint: string | undefined;
  busy: boolean;
  disabled: boolean;
  label: string;
  onPress(): void;
  icon: ReactNode;
  testID: string;
}) {
  const { colors } = useTheme();

  return (
    <SpringPressable
      accessibilityHint={blocked ? blockedHint : undefined}
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled }}
      // react-native-web reads the busy state from aria-busy.
      aria-busy={busy}
      contentStyle={[
        styles.pill,
        { backgroundColor: colors.card, borderColor: colors.controlLine },
        // Only a truly inert pill dims. A consent-blocked pill is interactive
        // and keeps full contrast (#1477).
        disabled ? styles.dimmed : null,
      ]}
      disabled={disabled}
      // Same belt-and-braces as the legacy button: an inert pill never reports
      // a press, whatever path activated it.
      onPress={() => {
        if (!disabled) onPress();
      }}
      pressScale={motion.scale.subtlePress}
      style={styles.pillOuter}
      testID={testID}
    >
      <View style={styles.iconSlot}>
        {busy ? (
          <ActivityIndicator color={colors.ink} size="small" />
        ) : (
          <AuthDecorative>{icon}</AuthDecorative>
        )}
      </View>
      <Text numberOfLines={1} style={[styles.label, { color: colors.ink }]}>
        {label}
      </Text>
    </SpringPressable>
  );
}

const styles = StyleSheet.create({
  block: {
    gap: v2Space.sm,
    marginTop: v2Space.module,
  },
  blockPlain: {
    marginTop: v2Space.sm,
  },
  dividerRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.sm,
  },
  dividerLine: {
    flex: 1,
    height: 1,
  },
  dividerText: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
  },
  pills: {
    gap: v2Space.sm,
  },
  pillOuter: {
    alignSelf: "stretch",
    width: "100%",
  },
  pill: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    borderWidth: PILL_BORDER,
    height: PILL_HEIGHT,
    justifyContent: "center",
    paddingHorizontal: ICON_INSET + ICON_SIZE + v2Space.sm,
  },
  iconSlot: {
    alignItems: "center",
    height: ICON_SIZE,
    justifyContent: "center",
    left: ICON_INSET,
    pointerEvents: "none",
    position: "absolute",
    top: (PILL_HEIGHT - 2 * PILL_BORDER - ICON_SIZE) / 2,
    width: ICON_SIZE,
  },
  label: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
    textAlign: "center",
  },
  dimmed: {
    opacity: 0.55,
  },
});
