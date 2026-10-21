import { useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  ClipboardText as ClipboardIcon,
  Copy as CopyIcon,
  Info as InfoIcon,
  Link2 as LinkIcon,
  ShoppingBag as ShoppingBagIcon,
} from "@mobile/theme/icons";
import { Text, TextInput } from "@mobile/theme/AppText";
import { readClipboardResult } from "@mobile/lib/clipboard";
import { webGoLinkFeature } from "@mobile/design/webDesignParity";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { isValidGoLinkUrl, looksLikeGoLinkBrandName } from "@mobile/features/golink";
import { trackGoLinkPasteResolved } from "@mobile/analytics/events";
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
    //
    // 2026-09-03 — kept in lockstep with the sheet: no `?? goLinkInput` stale
    // fallback (it could only re-mint the PREVIOUS link on a failed read), and
    // a blocked clipboard is reported as blocked rather than as empty.
    const clipboard = await readClipboardResult();
    const nextGoLinkInput = (clipboard.text ?? "").trim();

    setGoLinkError("");
    setGoLinkInput(nextGoLinkInput);

    if (!nextGoLinkInput) {
      setGoLinkError(
        clipboard.status === "unavailable"
          ? webGoLinkFeature.clipboardBlockedError
          : webGoLinkFeature.emptyError,
      );
      return;
    }

    if (!isValidGoLinkUrl(nextGoLinkInput)) {
      trackGoLinkPasteResolved({ status: "invalid_url" });
      setGoLinkError(
        looksLikeGoLinkBrandName(nextGoLinkInput)
          ? webGoLinkFeature.brandNameError
          : webGoLinkFeature.invalidUrlError,
      );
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
        <Text
          nativeID="golink-banner-heading"
          style={[
            styles.desktopGoLinkTitle,
            isMobileTabletHeader ? styles.mobileTabletGoLinkTitle : null,
          ]}
        >
          {tc("Paste link to earn Cashback")}
        </Text>
        <View
          style={[
            styles.desktopGoLinkControls,
            isMobileTabletHeader ? styles.mobileTabletGoLinkControls : null,
            comingSoon ? comingSoonStyles.dimmed : null,
          ]}
        >
          <View style={styles.desktopGoLinkInputField}>
            {/*
              2026-09-03 — the shell is the press target, not just a border.
              A member reported tapping this box on a phone and getting nothing:
              it is `editable={false}` (#1413) so no keyboard opens, and until
              now nothing was listening either, which made the field a dead zone
              directly under copy that says "Paste your product or shop link
              here". Tapping now runs the same Paste and Go the CTA runs.

              The field stays read-only on purpose — making it editable would
              reopen #1413's keyboard trap, which
              `golink-coming-soon.render.test.tsx` still guards. Prior art is
              the Home search pill in CustomerHomeScreen: a TextInput you tap
              but never type into.
            */}
            <MotionPressable
              accessibilityHint={tc("Tap to paste your copied link")}
              accessibilityLabel={tc(webGoLinkFeature.ctaLabel)}
              accessibilityRole="button"
              accessibilityState={comingSoon ? { disabled: true } : undefined}
              disabled={comingSoon}
              onPress={handlePasteAndGo}
              pressScale={motion.scale.subtlePress}
              style={[
                styles.desktopGoLinkInputShell,
                isMobileTabletHeader ? styles.mobileTabletGoLinkInputShell : null,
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
                // Read-only is a real state — announce it rather than offering an
                // editable field that refuses input. The wrapper carries the action.
                accessibilityState={{ disabled: true }}
                editable={false}
                inputMode="url"
                placeholder={tc(webGoLinkFeature.inputPlaceholder)}
                placeholderTextColor={pickThemed(colors, "rgba(92, 114, 107, 0.55)", colors.placeholder)}
                returnKeyType="go"
                style={[styles.desktopGoLinkInput, webSearchInputFocusReset]}
                value={goLinkInput}
              />
            </MotionPressable>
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
            <Text
              style={[
                styles.desktopGoLinkActionText,
                isMobileTabletHeader ? styles.mobileTabletGoLinkActionText : null,
              ]}
            >
              {tc(webGoLinkFeature.ctaLabel)}
            </Text>
          </MotionPressable>
        </View>
        <View
          style={[
            styles.desktopGoLinkSteps,
            comingSoon ? comingSoonStyles.dimmed : null,
          ]}
        >
          <View style={styles.desktopGoLinkStep}>
            <View style={styles.desktopGoLinkStepNum}>
              <Text style={styles.desktopGoLinkStepNumText}>1</Text>
            </View>
            <CopyIcon
              color={pickThemed(colors, "rgba(10, 92, 74, 0.55)", colors.muted)}
              size={13}
              strokeWidth={homeIconStrokeWidth}
            />
            <Text style={styles.desktopGoLinkStepText}>{tc("Copy link")}</Text>
          </View>
          <Text style={styles.desktopGoLinkStepArrow}>›</Text>
          <View style={styles.desktopGoLinkStep}>
            <View style={styles.desktopGoLinkStepNum}>
              <Text style={styles.desktopGoLinkStepNumText}>2</Text>
            </View>
            <ClipboardIcon
              color={pickThemed(colors, "rgba(10, 92, 74, 0.55)", colors.muted)}
              size={13}
              strokeWidth={homeIconStrokeWidth}
            />
            <Text style={styles.desktopGoLinkStepText}>{tc("Paste here")}</Text>
          </View>
          <Text style={styles.desktopGoLinkStepArrow}>›</Text>
          <View style={styles.desktopGoLinkStep}>
            <View style={styles.desktopGoLinkStepNum}>
              <Text style={styles.desktopGoLinkStepNumText}>3</Text>
            </View>
            <ShoppingBagIcon
              color={pickThemed(colors, "rgba(10, 92, 74, 0.55)", colors.muted)}
              size={13}
              strokeWidth={homeIconStrokeWidth}
            />
            <Text style={styles.desktopGoLinkStepText}>{tc("Shop & earn")}</Text>
          </View>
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
    fontSize: 13,
    fontWeight: "700",
  },
  dimmed: {
    opacity: 0.5,
  },
});
