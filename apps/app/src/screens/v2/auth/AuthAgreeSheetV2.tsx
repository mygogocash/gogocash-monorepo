import { Link } from "expo-router";
import {
  Modal,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { type GradientFillStop } from "@mobile/components/GradientFill";
import { IllustrationCard } from "@mobile/components/v2/IllustrationCard";
import { ServiceArt } from "@mobile/components/v2/serviceArt/ServiceArt";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { lightColors } from "@mobile/theme/colorPalettes";
import { elevationCss } from "@mobile/theme/elevation";
import { X } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

import { AuthPrimaryButtonV2 } from "./AuthPrimaryButtonV2";
import {
  AUTH_V2_COLUMN_MAX_WIDTH,
  AUTH_V2_TARGET,
  AuthDecorative,
} from "./authV2Parts";

const ART_HEIGHT = 140;
const ART = 96;

/* Same brand-green plate as the rest of v2 sign-in; the same in dark mode. */
const ART_FILL: ReadonlyArray<GradientFillStop> = [
  ["0", lightColors.accentSoft],
  ["1", lightColors.accent],
];

export type AuthAgreeSheetV2Props = {
  onAgree(): void;
  onClose(): void;
};

/*
 * Gojek's consent sheet (owner call 2026-09-30, B1): "To continue, please
 * agree to our terms and policies first", both documents one tap away, and
 * one "I agree". Shown once, on the first action that would create or open an
 * account. "I agree" is the explicit act that accepts the Terms of Service,
 * the Privacy Notice and the 20+ age line (the two checkboxes it replaces).
 *
 * Close (the X or the scrim) leaves everything as it was: nothing is sent.
 */
export function AuthAgreeSheetV2({ onAgree, onClose }: AuthAgreeSheetV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const tc = useCopy();
  const artWidth = Math.max(
    0,
    Math.min(width, AUTH_V2_COLUMN_MAX_WIDTH) - 2 * v2Space.gutter,
  );
  const title = tc("To continue, please agree to our terms and policies first");
  const link = { ...styles.link, color: colors.accentSoft };

  return (
    <Modal
      animationType="none"
      onRequestClose={() => onClose()}
      statusBarTranslucent
      transparent
      visible
    >
      <View style={styles.root}>
        <Pressable
          accessibilityLabel={tc("Close")}
          accessibilityRole="button"
          onPress={() => onClose()}
          style={[styles.scrim, { backgroundColor: surfaces.scrim }]}
          testID="auth-v2-agree-sheet-scrim"
        />
        <View style={styles.sheetPosition}>
          <View
            {...({ role: "dialog" } as const)}
            accessibilityLabel={title}
            accessibilityViewIsModal
            style={[
              styles.panel,
              {
                backgroundColor: colors.card,
                borderColor: surfaces.borderSubtle,
                borderWidth: colors.isDark ? 1 : 0,
                boxShadow: colors.isDark
                  ? "none"
                  : elevationCss(colors, "floating"),
                paddingBottom: insets.bottom + v2Space.md,
              },
            ]}
            testID="auth-v2-agree-sheet"
          >
            <Pressable
              accessibilityLabel={tc("Close")}
              accessibilityRole="button"
              onPress={() => onClose()}
              style={styles.close}
              testID="auth-v2-agree-sheet-close"
            >
              <AuthDecorative>
                <X color={surfaces.inkStrong} size={20} />
              </AuthDecorative>
            </Pressable>
            <AuthDecorative>
              <IllustrationCard
                direction="diagonal135"
                fill={ART_FILL}
                height={ART_HEIGHT}
                radius={v2Shape.sheet}
                width={artWidth}
              >
                <View
                  style={[
                    styles.art,
                    { left: (artWidth - ART) / 2, top: (ART_HEIGHT - ART) / 2 },
                  ]}
                >
                  <ServiceArt id="shop" size={ART} />
                </View>
              </IllustrationCard>
            </AuthDecorative>
            <Text
              accessibilityRole="header"
              style={[styles.title, { color: surfaces.inkStrong }]}
            >
              {title}
            </Text>
            <Text style={[styles.body, { color: colors.muted }]}>
              {`${tc("Read our")} `}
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
            <Text style={[styles.body, { color: colors.muted }]}>
              {tc(
                "By tapping I agree, you also confirm you are at least 20 years old.",
              )}
            </Text>
            <View style={styles.action}>
              <AuthPrimaryButtonV2
                disabled={false}
                label={tc("I agree")}
                onPress={onAgree}
                testID="auth-v2-agree"
              />
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: "flex-end",
  },
  scrim: {
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  sheetPosition: {
    alignSelf: "center",
    maxWidth: AUTH_V2_COLUMN_MAX_WIDTH,
    width: "100%",
  },
  panel: {
    alignItems: "center",
    borderTopLeftRadius: v2Shape.sheet,
    borderTopRightRadius: v2Shape.sheet,
    gap: v2Space.sm,
    paddingHorizontal: v2Space.gutter,
    paddingTop: v2Space.xs,
  },
  close: {
    alignItems: "center",
    alignSelf: "flex-end",
    height: AUTH_V2_TARGET,
    justifyContent: "center",
    marginRight: -v2Space.sm,
    width: AUTH_V2_TARGET,
  },
  art: {
    pointerEvents: "none",
    position: "absolute",
  },
  title: {
    ...v2Type.title,
    marginTop: v2Space.xs,
    textAlign: "center",
  },
  body: {
    ...v2Type.body,
    textAlign: "center",
  },
  link: {
    ...v2Type.body,
    fontWeight: "600",
    textDecorationLine: "underline",
  },
  action: {
    alignSelf: "stretch",
    marginTop: v2Space.xs,
  },
});
