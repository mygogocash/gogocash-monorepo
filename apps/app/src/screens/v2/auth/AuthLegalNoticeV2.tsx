import { Link } from "expo-router";
import { StyleSheet, View } from "react-native";

import { webAuthPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2Type } from "@mobile/theme/v2Tokens";

/*
 * The passive legal line of the Gojek sign-in flow (owner call 2026-09-30,
 * option C): it replaces the two consent checkboxes on Welcome v2. It sits
 * beside every action on those screens, because continuing is the agreement
 * (CustomerAuthScreen `consentByNotice`). Both documents open in-app; the age
 * line keeps the 20-year threshold the checkbox carried.
 */
export function AuthLegalNoticeV2({
  centered = false,
}: {
  centered?: boolean;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  const copy = [
    styles.copy,
    {
      color: colors.muted,
      textAlign: centered ? ("center" as const) : ("left" as const),
    },
  ];
  // A plain object, not an array: Link asChild passes it through <Slot>,
  // which refuses style arrays on native.
  const link = { ...styles.link, color: colors.accentSoft };

  return (
    <View style={styles.wrap} testID="auth-v2-legal-notice">
      <Text style={copy}>
        {`${tc("By continuing, you agree to our")} `}
        <Link asChild href="/terms-of-service">
          <Text accessibilityRole="link" style={link}>
            {tc(webAuthPage.termsOfServiceLabel)}
          </Text>
        </Link>
        {` ${tc(webAuthPage.legalConsentJoiner)} `}
        <Link asChild href="/privacy-notice">
          <Text accessibilityRole="link" style={link}>
            {tc(webAuthPage.privacyNoticeLabel)}
          </Text>
        </Link>
      </Text>
      <Text style={copy}>
        {tc("You also confirm you are at least 20 years old.")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: v2Space.xxs,
  },
  copy: {
    ...v2Type.caption,
  },
  link: {
    ...v2Type.caption,
    fontWeight: "600",
    textDecorationLine: "underline",
  },
});
