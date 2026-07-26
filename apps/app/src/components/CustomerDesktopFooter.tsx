import { Link } from "expo-router";
import { useMemo } from "react";
import { Image, Platform, StyleSheet, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import cloudflareLogoImage from "../../assets/branding/cloudflare-logo.png";
import { CustomerDesktopBrandLink } from "@mobile/components/CustomerDesktopBrandLink";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  getDesktopFooterGrid,
  getDesktopShellContentWidth,
  learnCenterUrls,
  mobileShellLayout,
  resolveLearnCenterHref,
  webDesktopFooter,
} from "@mobile/design/webDesignParity";
import { getMobileEnv } from "@mobile/config/env";
import { motion } from "@mobile/theme/motion";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { getThemeSurfaces, type ThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { radii, typography } from "@mobile/theme/tokens";

type FooterSocialIconName = (typeof webDesktopFooter.socialLinks)[number]["icon"];

type CustomerDesktopFooterProps = {
  horizontalPadding: number;
  topMargin?: number;
  topPadding?: number;
  viewportWidth: number;
};

export function CustomerDesktopFooter({
  horizontalPadding,
  topMargin,
  topPadding,
  viewportWidth,
}: CustomerDesktopFooterProps) {
  const contentWidth = getDesktopShellContentWidth(viewportWidth);
  const footerGrid = getDesktopFooterGrid(viewportWidth);
  const tc = useCopy();
  const styles = useFooterStyles();
  const learnCenterHref = resolveLearnCenterHref({
    currentHostname:
      Platform.OS === "web" && typeof window !== "undefined"
        ? window.location.hostname
        : undefined,
    frontendUrl: getMobileEnv().frontendUrl,
  });
  const copyright = tc(webDesktopFooter.copyrightTemplate).replace(
    "{year}",
    String(new Date().getFullYear())
  );

  return (
    <View
      accessibilityLabel="GoGoCash footer"
      style={[
        styles.footerOuter,
        {
          marginLeft: -horizontalPadding,
          ...(topMargin === undefined ? {} : { marginTop: topMargin }),
          ...(topPadding === undefined ? {} : { paddingTop: topPadding }),
          width: viewportWidth,
        },
      ]}
      testID="desktop-footer"
    >
      <View style={[styles.footerContent, { width: contentWidth }]}>
        <View style={styles.footerTop}>
          <View style={styles.footerBrand}>
            <CustomerDesktopBrandLink
              accessibilityLabel="GoGoCash footer home"
              label={webDesktopFooter.logoLabel}
            />
          </View>

          <View style={[styles.sectionGrid, { gap: footerGrid.gap }]}>
            {webDesktopFooter.sections.map((section) => (
              <View
                key={section.title}
                style={[styles.footerColumn, { flexBasis: footerGrid.columnBasis }]}
              >
                <Text style={styles.columnHeading}>{tc(section.title)}</Text>
                <View style={styles.linkList}>
                  {section.items.map((item) => (
                    <FooterTextLink
                      external={"external" in item ? item.external : false}
                      href={
                        item.href === learnCenterUrls.production
                          ? learnCenterHref
                          : item.href
                      }
                      key={`${section.title}-${item.label}-${item.href}`}
                      label={item.label}
                    />
                  ))}
                </View>
                {section.title === "Company" ? <FooterCloudflareTrust /> : null}
              </View>
            ))}
          </View>
        </View>

        <View style={styles.footerBottom}>
          <Text style={styles.copyright}>{copyright}</Text>
          <View style={styles.socialRow}>
            {webDesktopFooter.socialLinks.map((social) => (
              <Link
                asChild
                href={social.href as never}
                key={social.label}
                rel="noopener noreferrer"
                target="_blank"
              >
                <MotionPressable
                  accessibilityLabel={social.label}
                  hoverLift={false}
                  pressScale={motion.scale.subtlePress}
                  style={styles.socialLink}
                >
                  <FooterSocialIcon name={social.icon} />
                </MotionPressable>
              </Link>
            ))}
          </View>
        </View>

        <Text style={styles.disclaimer}>{tc(webDesktopFooter.disclaimer)}</Text>
      </View>
    </View>
  );
}

function FooterTextLink({
  external,
  href,
  label,
}: {
  external: boolean;
  href: string;
  label: string;
}) {
  const tc = useCopy();
  const styles = useFooterStyles();
  return (
    <Link
      asChild
      href={href as never}
      rel={external ? "noopener noreferrer" : undefined}
      target={external ? "_blank" : undefined}
    >
      <MotionPressable
        accessibilityLabel={tc(label)}
        hoverLift={false}
        pressScale={motion.scale.subtlePress}
        style={styles.textLinkPressable}
      >
        <Text style={styles.textLink}>{tc(label)}</Text>
      </MotionPressable>
    </Link>
  );
}

function FooterCloudflareTrust() {
  const styles = useFooterStyles();
  return (
    <View style={styles.cloudflareBlock}>
      <Text style={styles.cloudflareLabel}>{webDesktopFooter.cloudflare.label}</Text>
      <Link
        asChild
        href={webDesktopFooter.cloudflare.href as never}
        rel="noopener noreferrer"
        target="_blank"
      >
        <MotionPressable
          accessibilityLabel="Cloudflare"
          hoverLift={false}
          pressScale={motion.scale.subtlePress}
          style={styles.cloudflareLink}
        >
          <Image
            alt=""
            accessibilityIgnoresInvertColors
            resizeMode="contain"
            source={cloudflareLogoImage}
            style={styles.cloudflareLogo}
          />
        </MotionPressable>
      </Link>
    </View>
  );
}

function FooterSocialIcon({ name }: { name: FooterSocialIconName }) {
  const { colors } = useTheme();
  const path = footerSocialIconPaths[name];

  return (
    <Svg fill={colors.muted} height={18} viewBox="0 0 24 24" width={18}>
      <Path d={path} />
    </Svg>
  );
}

const footerSocialIconPaths: Record<FooterSocialIconName, string> = {
  X: "M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z",
  Discord:
    "M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z",
  Telegram:
    "M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.479.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z",
  Line: "M19.365 9.863c.349 0 .63.285.63.631 0 .345-.281.63-.63.63H17.61v1.125h1.755c.349 0 .63.283.63.63 0 .344-.281.629-.63.629h-2.386c-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.63-.63h2.386c.346 0 .627.285.627.63 0 .349-.281.63-.63.63H17.61v1.125h1.755zm-3.855 3.016c0 .27-.174.51-.432.596-.064.021-.133.031-.199.031-.211 0-.391-.09-.51-.25l-2.443-3.317v2.94c0 .344-.279.629-.631.629-.346 0-.626-.285-.626-.629V8.108c0-.27.173-.51.43-.595.06-.023.136-.033.194-.033.195 0 .375.104.495.254l2.462 3.33V8.108c0-.345.282-.63.63-.63.345 0 .63.285.63.63v4.771zm-5.741 0c0 .344-.282.629-.631.629-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.63-.63.346 0 .628.285.628.63v4.771zm-2.466.629H4.917c-.345 0-.63-.285-.63-.629V8.108c0-.345.285-.63.63-.63.348 0 .63.285.63.63v4.141h1.756c.348 0 .629.283.629.63 0 .344-.282.629-.629.629M24 10.314C24 4.943 18.615.572 12 .572S0 4.943 0 10.314c0 4.811 4.27 8.842 10.035 9.608.391.082.923.258 1.058.59.12.301.079.766.038 1.08l-.164 1.02c-.045.301-.24 1.186 1.049.645 1.291-.539 6.916-4.078 9.436-6.975C23.176 14.393 24 12.458 24 10.314",
  Threads:
    "M12.186 24h-.007c-3.581-.024-6.334-1.205-8.184-3.509C2.35 18.44 1.5 15.586 1.472 12.01v-.017c.03-3.579.879-6.43 2.525-8.482C5.845 1.205 8.6.024 12.18 0h.014c2.746.02 5.043.725 6.826 2.098 1.677 1.29 2.858 3.13 3.509 5.467l-2.04.569c-1.104-3.96-3.898-5.984-8.304-6.015-2.91.022-5.11.936-6.54 2.717C4.307 6.504 3.616 8.914 3.589 12c.027 3.086.718 5.496 2.057 7.164 1.43 1.783 3.631 2.698 6.54 2.717 2.623-.02 4.358-.631 5.8-2.045 1.647-1.613 1.618-3.593 1.09-4.798-.31-.71-.873-1.3-1.634-1.75-.192 1.352-.622 2.446-1.284 3.272-.886 1.102-2.14 1.704-3.73 1.79-1.202.065-2.361-.218-3.259-.801-1.063-.689-1.685-1.74-1.752-2.964-.065-1.19.408-2.285 1.33-3.082.88-.76 2.119-1.207 3.583-1.291a13.853 13.853 0 0 1 3.02.142c-.126-.742-.375-1.332-.75-1.757-.513-.586-1.308-.883-2.359-.89h-.029c-.844 0-1.992.232-2.721 1.32L7.734 7.847c.98-1.454 2.568-2.256 4.478-2.256h.044c3.194.02 5.097 1.975 5.287 5.388.108.046.216.094.321.142 1.49.7 2.58 1.761 3.154 3.07.797 1.82.871 4.79-1.548 7.158-1.85 1.81-4.094 2.628-7.277 2.65Zm1.003-11.69c-.242 0-.487.007-.739.021-1.836.103-2.98.946-2.916 2.143.067 1.256 1.452 1.839 2.784 1.767 1.224-.065 2.818-.543 3.086-3.71a10.5 10.5 0 0 0-2.215-.221z",
  LinkedIn:
    "M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z",
  GitHub:
    "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
  YouTube:
    "M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z",
};

function useFooterStyles() {
  const { colors, resolved } = useTheme();
  return useMemo(
    () => createFooterStyles(colors, getThemeSurfaces(colors, resolved)),
    [colors, resolved]
  );
}

function createFooterStyles(colors: ThemeColors, surfaces: ThemeSurfaces) {
  return StyleSheet.create({
    footerOuter: {
      backgroundColor: colors.card,
      marginTop: mobileShellLayout.desktopFooterTopMargin,
      paddingBottom: 32,
      paddingTop: mobileShellLayout.desktopFooterTopPadding,
    },
  footerContent: {
    alignSelf: "center",
  },
  footerTop: {
    flexDirection: "row",
    gap: 48,
    justifyContent: "space-between",
  },
  footerBrand: {
    alignItems: "flex-start",
    maxWidth: 384,
    minWidth: 220,
  },
  sectionGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 64,
  },
  footerColumn: {
    minWidth: 150,
  },
    columnHeading: {
      color: surfaces.footerHeading,
    fontFamily: typography.family,
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 20,
  },
  linkList: {
    gap: 12,
    marginTop: 16,
  },
  textLinkPressable: {
    alignSelf: "flex-start",
    borderRadius: radii.sm,
    minHeight: 22,
  },
    textLink: {
      color: surfaces.footerLink,
    fontFamily: typography.family,
    fontSize: 14,
    fontWeight: typography.bodyWeight,
    lineHeight: 22,
  },
  cloudflareBlock: {
    alignItems: "flex-start",
    gap: 8,
    marginTop: 24,
  },
    cloudflareLabel: {
      color: surfaces.footerLink,
    fontFamily: typography.family,
    fontSize: 12,
    fontWeight: "500",
    lineHeight: 16,
  },
  cloudflareLink: {
    alignItems: "center",
    alignSelf: "flex-start",
    borderRadius: radii.sm,
    height: 32,
    justifyContent: "center",
    opacity: 0.9,
    width: 96,
  },
  cloudflareLogo: {
    height: 32,
    width: 96,
  },
    footerBottom: {
      alignItems: "center",
      borderColor: surfaces.footerDivider,
    borderTopWidth: 1,
    flexDirection: "row",
    gap: 24,
    justifyContent: "space-between",
    marginTop: 64,
    paddingTop: 32,
  },
    copyright: {
      color: surfaces.footerLink,
    fontFamily: typography.family,
    fontSize: 14,
    fontWeight: typography.bodyWeight,
    lineHeight: 22,
  },
  socialRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    justifyContent: "center",
  },
  socialLink: {
    alignItems: "center",
    borderRadius: radii.chip,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
    disclaimer: {
      color: surfaces.footerMuted,
    fontFamily: typography.family,
    fontSize: 12,
    fontWeight: typography.bodyWeight,
    lineHeight: 20,
    marginTop: 32,
    },
  });
}
