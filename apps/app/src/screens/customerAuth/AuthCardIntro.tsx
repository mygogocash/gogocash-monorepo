import type { Dispatch, SetStateAction } from "react";
import { designMixPageTitle } from "@mobile/design/designMixType";
import { Image, Pressable, View } from "react-native";

import logoMarkImage from "../../../assets/nav/logo.png";
import {
  lineAppLoginNoticeBody,
  lineAppLoginNoticeTitle,
  shouldShowLineAppLoginNotice,
} from "@mobile/account/lineAppSignInCompleteness";
import type { PendingLineAuthError } from "@mobile/auth/pendingLineAuthError";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { createAuthScreenStyles } from "./customerAuthStyles";

/**
 * Top of the legacy auth card: logo + title, the LINE app notice, the sticky
 * provider error banner and the local-only mock sign-in shortcut.
 * Presentation only; state and handlers belong to CustomerAuthScreen.
 */
export function AuthCardIntro({
  handleMockSignIn,
  mockSignInAvailable,
  mockSignInBusy,
  mode,
  providerError,
  setProviderError,
  title,
  usesMobileFormLayout,
}: {
  handleMockSignIn: () => void;
  mockSignInAvailable: boolean;
  mockSignInBusy: boolean;
  mode: "login" | "register";
  providerError: PendingLineAuthError | null;
  setProviderError: Dispatch<SetStateAction<PendingLineAuthError | null>>;
  title: string;
  usesMobileFormLayout: boolean;
}) {
  const styles = useThemedStyles(createAuthScreenStyles);
  const tc = useCopy();

  return (
    <>
      <View
        style={[
          styles.brandBlock,
          usesMobileFormLayout ? styles.brandBlockMobile : null,
        ]}
      >
        <Image
          alt="GoGoCash logo"
          accessibilityLabel="GoGoCash logo"
          source={logoMarkImage}
          style={[
            styles.formLogo,
            usesMobileFormLayout ? styles.formLogoMobile : null,
          ]}
        />
        {/* Local design mix: page titles at 16 Bold (owner, 2026-10-07). */}
        <Text style={[styles.formTitle, designMixPageTitle()]} testID="auth-form-title">
          {title}
        </Text>
        <Text style={styles.formSubtitle}>{tc(webAuthPage.subtitle)}</Text>
      </View>

      {shouldShowLineAppLoginNotice(mode) ? (
        <View style={styles.lineAppLoginNotice} testID="line-app-login-notice">
          <Text style={styles.lineAppLoginNoticeTitle}>
            {tc(lineAppLoginNoticeTitle)}
          </Text>
          <Text style={styles.lineAppLoginNoticeBody}>
            {tc(lineAppLoginNoticeBody)}
          </Text>
        </View>
      ) : null}

      {providerError ? (
        <View
          accessibilityRole="alert"
          style={styles.authProviderErrorBanner}
          testID="auth-provider-error-banner"
        >
          <View style={styles.authProviderErrorBannerCopy}>
            <Text style={styles.authProviderErrorBannerTitle}>
              {tc(providerError.title)}
            </Text>
            <Text style={styles.authProviderErrorBannerBody}>
              {tc(providerError.body)}
            </Text>
          </View>
          <Pressable
            accessibilityLabel={tc("Close")}
            accessibilityRole="button"
            onPress={() => setProviderError(null)}
            testID="auth-provider-error-dismiss"
          >
            <Text style={styles.authProviderErrorBannerDismiss}>
              {tc("Close")}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {/* Local developer shortcut. Renders only when every guard in
          isMockSignInEnabled() passes — opt-in flag, a token supplied
          by the environment, a non-production build and a loopback or
          private-network API host. Absent from every shipped build. */}
      {mockSignInAvailable ? (
        <View style={styles.mockSignInCard} testID="mock-sign-in">
          <Text style={styles.mockSignInKicker}>
            QUICK ACCESS (INTERNAL USE)
          </Text>
          <Pressable
            accessibilityLabel="Sign in with mock account"
            accessibilityRole="button"
            accessibilityState={{ busy: mockSignInBusy }}
            disabled={mockSignInBusy}
            onPress={handleMockSignIn}
            style={styles.mockSignInButton}
          >
            <Text style={styles.mockSignInButtonText}>
              Sign in with mock account
            </Text>
          </Pressable>
          <Text style={styles.mockSignInHint}>
            Local build only — not available in staging or production
          </Text>
        </View>
      ) : null}
    </>
  );
}
