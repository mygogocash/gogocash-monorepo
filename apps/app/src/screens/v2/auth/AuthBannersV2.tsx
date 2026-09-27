import { Pressable, StyleSheet, View } from "react-native";

import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { AlertCircle, Info, X } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2StatusTone } from "@mobile/theme/v2Tokens";

import { AUTH_V2_TARGET, AuthDecorative } from "./authV2Parts";
import type { CustomerAuthV2ViewModel } from "./authV2ViewModel";

type AuthBannersV2Props = CustomerAuthV2ViewModel["banners"];

/*
 * Notices above the sign-in step, in this order: the LINE in-app browser
 * notice, a sticky provider failure, and the local mock sign-in card.
 *
 * Presentation only: whether each shows, its text, and the dismiss handler
 * all come from the screen. The provider failure is an alert with an icon and
 * a title, so colour is never the only cue. The mock card is a developer
 * shortcut that never ships (isMockSignInEnabled); its strings are kept
 * byte-for-byte from the legacy card, which never translated them either.
 */
export function AuthBannersV2({
  lineNotice,
  providerError,
  onDismissProviderError,
  mockSignIn,
}: AuthBannersV2Props) {
  const { colors } = useTheme();
  const tc = useCopy();
  const info = v2StatusTone(colors, "info");
  const danger = v2StatusTone(colors, "danger");
  const neutral = v2StatusTone(colors, "neutral");

  if (!lineNotice && !providerError && !mockSignIn.available) {
    return null;
  }

  return (
    <View style={styles.stack}>
      {lineNotice ? (
        <View
          style={[styles.banner, { backgroundColor: info.tint }]}
          testID="line-app-login-notice"
        >
          <AuthDecorative>
            <Info color={info.fg} size={18} />
          </AuthDecorative>
          <View style={styles.copy}>
            <Text style={[styles.title, { color: colors.ink }]}>{tc(lineNotice.title)}</Text>
            <Text style={[styles.body, { color: colors.ink }]}>{tc(lineNotice.body)}</Text>
          </View>
        </View>
      ) : null}

      {providerError ? (
        <View
          accessibilityRole="alert"
          style={[styles.banner, { backgroundColor: danger.tint }]}
          testID="auth-provider-error-banner"
        >
          <AuthDecorative>
            <AlertCircle color={danger.fg} size={18} />
          </AuthDecorative>
          <View style={styles.copy}>
            <Text style={[styles.title, { color: danger.fg }]}>{tc(providerError.title)}</Text>
            <Text style={[styles.body, { color: colors.ink }]}>{tc(providerError.body)}</Text>
          </View>
          <Pressable
            accessibilityLabel={tc("Close")}
            accessibilityRole="button"
            onPress={() => onDismissProviderError()}
            style={styles.dismiss}
            testID="auth-provider-error-dismiss"
          >
            <AuthDecorative>
              <X color={colors.ink} size={18} />
            </AuthDecorative>
          </Pressable>
        </View>
      ) : null}

      {mockSignIn.available ? (
        <View
          style={[styles.mockCard, { backgroundColor: neutral.tint }]}
          testID="mock-sign-in"
        >
          <Text style={[styles.mockKicker, { color: neutral.fg }]}>
            QUICK ACCESS (INTERNAL USE)
          </Text>
          <Pressable
            accessibilityLabel="Sign in with mock account"
            accessibilityRole="button"
            accessibilityState={{ busy: mockSignIn.busy }}
            disabled={mockSignIn.busy}
            onPress={() => mockSignIn.onPress()}
            style={[styles.mockButton, { borderColor: colors.controlLine }]}
          >
            <Text style={[styles.mockButtonText, { color: colors.ink }]}>
              Sign in with mock account
            </Text>
          </Pressable>
          <Text style={[styles.mockHint, { color: neutral.fg }]}>
            Local build only — not available in staging or production
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: {
    gap: v2Space.sm,
    marginBottom: v2Space.md,
  },
  banner: {
    alignItems: "flex-start",
    borderRadius: v2Shape.card,
    flexDirection: "row",
    gap: v2Space.sm,
    paddingHorizontal: v2Space.md,
    paddingVertical: v2Space.sm,
  },
  copy: {
    flex: 1,
    gap: v2Space.xxs,
  },
  title: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  body: {
    fontSize: 13,
    lineHeight: 18,
  },
  dismiss: {
    alignItems: "center",
    height: AUTH_V2_TARGET,
    justifyContent: "center",
    // Pulls the 44dp target into the banner's padding so the X lines up with
    // the title instead of pushing the banner taller.
    marginRight: -v2Space.sm,
    marginTop: -v2Space.sm,
    width: AUTH_V2_TARGET,
  },
  mockCard: {
    borderRadius: v2Shape.card,
    gap: v2Space.xs,
    paddingHorizontal: v2Space.md,
    paddingVertical: v2Space.sm,
  },
  mockKicker: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  mockButton: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    borderWidth: 1.5,
    justifyContent: "center",
    minHeight: AUTH_V2_TARGET,
    paddingHorizontal: v2Space.md,
  },
  mockButtonText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  mockHint: {
    fontSize: 13,
    lineHeight: 18,
  },
});
