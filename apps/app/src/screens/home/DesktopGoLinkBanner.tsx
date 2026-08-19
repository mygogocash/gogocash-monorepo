import { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import {
  ClipboardText as ClipboardIcon,
  Copy as CopyIcon,
  Info as InfoIcon,
  Link2 as LinkIcon,
  ShoppingBag as ShoppingBagIcon,
} from "@mobile/theme/icons";
import { readFromClipboard } from "@mobile/lib/clipboard";
import { webGoLinkFeature } from "@mobile/design/webDesignParity";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { isValidGoLinkUrl } from "@mobile/features/golink";
import { LinearGradientFill } from "@mobile/components/GradientFill";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import {
  goLinkBackdropGradientStops,
  homeIconStrokeWidth,
  webSearchInputFocusReset,
} from "./homeAssets";
import { useHomeScreenColors, useHomeScreenStyles } from "./homeScreenHooks";
import { type DesktopGoLinkBannerProps } from "./homeTypes";

export function DesktopGoLinkBanner({
  onOpenGuideline,
  onResultHref,
  variant = "default",
  comingSoon = false,
}: DesktopGoLinkBannerProps) {
  const styles = useHomeScreenStyles();
  const colors = useHomeScreenColors();
  const isMobileTabletHeader = variant === "mobileTabletHeader";
  const [goLinkError, setGoLinkError] = useState("");
  const [goLinkInput, setGoLinkInput] = useState("");
  const tc = useCopy();

  // Coming-soon: the box stays visible but every interaction is a no-op.
  const handlePasteAndGo = async () => {
    if (comingSoon) {
      return;
    }

    // #1413 — same contract as the GoGoLink sheet: the link comes from the
    // clipboard, so this field can be display-only too. Leaving one of the two
    // inputs editable would give the member a keyboard on the home banner and
    // not in the sheet, for the same task.
    const clipboardText = await readFromClipboard();
    const nextGoLinkInput = (clipboardText ?? goLinkInput).trim();

    setGoLinkError("");
    setGoLinkInput(nextGoLinkInput);

    if (!nextGoLinkInput) {
      setGoLinkError(webGoLinkFeature.emptyError);
      return;
    }

    if (!isValidGoLinkUrl(nextGoLinkInput)) {
      setGoLinkError(webGoLinkFeature.invalidUrlError);
      return;
    }

    onResultHref(nextGoLinkInput);
  };

  const handleOpenGuideline = () => {
    if (comingSoon) {
      return;
    }
    onOpenGuideline();
  };

  return (
    <View
      accessibilityLabel={tc(isMobileTabletHeader ? "GoGoLink header banner" : "GoGoLink desktop banner")}
      style={[
        styles.desktopGoLinkBanner,
        isMobileTabletHeader ? styles.mobileTabletGoLinkBanner : null,
      ]}
      testID={isMobileTabletHeader ? "mobile-tablet-golink-banner" : "desktop-golink-banner"}
    >
      <View style={[styles.desktopGoLinkBackdrop, { pointerEvents: "none" }]}>
        {/* Light frosted fade, svg so native paints it too; dark keeps the solid backdrop. */}
        {colors.isDark ? null : (
          <LinearGradientFill
            direction="diagonal120"
            stops={goLinkBackdropGradientStops}
          />
        )}
      </View>
      <View
        style={[
          isMobileTabletHeader
            ? styles.mobileTabletGoLinkAccentGlow
            : styles.desktopGoLinkAccentGlow,
          { pointerEvents: "none" },
        ]}
      />
      <MotionPressable
        accessibilityLabel={tc("About GoLink")}
        accessibilityRole="button"
        accessibilityState={comingSoon ? { disabled: true } : undefined}
        disabled={comingSoon}
        hitSlop={10}
        onPress={handleOpenGuideline}
        pressScale={motion.scale.subtlePress}
        style={styles.desktopGoLinkInfoButton}
      >
        <InfoIcon
          color={pickThemed(colors, "rgba(10, 92, 74, 0.55)", colors.muted)}
          size={18}
          strokeWidth={homeIconStrokeWidth}
        />
      </MotionPressable>
      <View
        accessibilityLabel={tc("GoGoLink cashback link illustration")}
        style={[
          styles.desktopGoLinkIllustrationWrap,
          isMobileTabletHeader ? styles.mobileTabletGoLinkIllustrationHidden : null,
        ]}
      >
        <LinkIcon color={colors.primary} size={46} strokeWidth={homeIconStrokeWidth} />
        <View style={styles.desktopGoLinkGoBadge}>
          <Text style={styles.desktopGoLinkGoBadgeText}>GO</Text>
        </View>
      </View>
      <View
        style={[
          styles.desktopGoLinkForm,
          isMobileTabletHeader ? styles.mobileTabletGoLinkForm : null,
        ]}
      >
        <View style={comingSoonStyles.eyebrowRow}>
          <View style={styles.desktopGoLinkEyebrow}>
            <Text style={styles.desktopGoLinkEyebrowText}>GoGoLink</Text>
          </View>
          {comingSoon ? (
            <View
              style={[
                comingSoonStyles.badge,
                { backgroundColor: colors.primary },
              ]}
            >
              <Text style={comingSoonStyles.badgeText}>{tc("Coming soon")}</Text>
            </View>
          ) : null}
        </View>
        <View style={styles.desktopGoLinkHeadlineRow}>
          <Text
            nativeID="golink-banner-heading"
            style={[
              styles.desktopGoLinkTitle,
              isMobileTabletHeader ? styles.mobileTabletGoLinkTitle : null,
            ]}
          >
            {tc("Easy to earn cashback by just")}
          </Text>
          <View style={styles.desktopGoLinkSteps}>
            <View style={styles.desktopGoLinkStep}>
              <View style={styles.desktopGoLinkStepNum}>
                <Text style={styles.desktopGoLinkStepNumText}>1</Text>
              </View>
              <CopyIcon color={pickThemed(colors, colors.primaryDark, colors.accent)} size={15} strokeWidth={homeIconStrokeWidth} />
              <Text style={styles.desktopGoLinkStepText}>{tc("Copy link")}</Text>
            </View>
            <Text style={styles.desktopGoLinkStepArrow}>›</Text>
            <View style={styles.desktopGoLinkStep}>
              <View style={styles.desktopGoLinkStepNum}>
                <Text style={styles.desktopGoLinkStepNumText}>2</Text>
              </View>
              <ClipboardIcon color={pickThemed(colors, colors.primaryDark, colors.accent)} size={15} strokeWidth={homeIconStrokeWidth} />
              <Text style={styles.desktopGoLinkStepText}>{tc("Paste here")}</Text>
            </View>
            <Text style={styles.desktopGoLinkStepArrow}>›</Text>
            <View style={styles.desktopGoLinkStep}>
              <View style={styles.desktopGoLinkStepNum}>
                <Text style={styles.desktopGoLinkStepNumText}>3</Text>
              </View>
              <ShoppingBagIcon color={pickThemed(colors, colors.primaryDark, colors.accent)} size={15} strokeWidth={homeIconStrokeWidth} />
              <Text style={styles.desktopGoLinkStepText}>{tc("Shop & earn")}</Text>
            </View>
          </View>
        </View>
        <View
          style={[
            styles.desktopGoLinkControls,
            isMobileTabletHeader ? styles.mobileTabletGoLinkControls : null,
            comingSoon ? comingSoonStyles.dimmed : null,
          ]}
        >
          <View style={styles.desktopGoLinkInputField}>
            <View
              style={[
                styles.desktopGoLinkInputShell,
                goLinkError ? styles.desktopGoLinkInputShellError : null,
              ]}
            >
              <LinkIcon
                color={pickThemed(colors, "rgba(0, 170, 128, 0.48)", colors.primaryDark)}
                size={18}
                strokeWidth={homeIconStrokeWidth}
              />
              <TextInput
                accessibilityLabel={tc(webGoLinkFeature.inputLabel)}
                autoCapitalize="none"
                autoCorrect={false}
                // #1413 — display-only; the link arrives via Paste and Go.
                editable={false}
                inputMode="url"
                placeholder={tc(webGoLinkFeature.inputPlaceholder)}
                placeholderTextColor={pickThemed(colors, "rgba(92, 114, 107, 0.55)", colors.placeholder)}
                returnKeyType="go"
                style={[styles.desktopGoLinkInput, webSearchInputFocusReset]}
                value={goLinkInput}
              />
            </View>
            {goLinkError ? <Text style={styles.desktopGoLinkError}>{tc(goLinkError)}</Text> : null}
          </View>
          <MotionPressable
            accessibilityRole="button"
            accessibilityState={comingSoon ? { disabled: true } : undefined}
            disabled={comingSoon}
            onPress={handlePasteAndGo}
            pressScale={motion.scale.subtlePress}
            style={[
              styles.desktopGoLinkAction,
              isMobileTabletHeader ? styles.mobileTabletGoLinkAction : null,
            ]}
          >
            <Text style={styles.desktopGoLinkActionText}>{tc(webGoLinkFeature.ctaLabel)}</Text>
          </MotionPressable>
        </View>
      </View>
    </View>
  );
}

// Coming-soon visuals live locally (not in customerHomeStyles) so the shared
// home style sheet — and its dead-code guard — stays untouched.
const comingSoonStyles = StyleSheet.create({
  eyebrowRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  badge: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  badgeText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "700",
  },
  dimmed: {
    opacity: 0.5,
  },
});
