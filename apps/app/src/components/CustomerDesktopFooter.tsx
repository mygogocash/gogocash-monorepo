import { Link } from "expo-router";
import { useMemo } from "react";
import { Image, Platform, StyleSheet, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import {
  brandSocialIconPaths,
  type BrandSocialIconName,
} from "@gogocash/brand-shell";

import cloudflareLogoImage from "../../assets/branding/cloudflare-logo.png";
import { CustomerDesktopBrandLink } from "@mobile/components/CustomerDesktopBrandLink";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  getDesktopFooterGrid,
  getDesktopShellContentWidth,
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

type FooterSocialIconName = BrandSocialIconName;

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
                      external={item.external === true}
                      href={
                        item.label === "Learn Center"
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

const footerSocialIconPaths = brandSocialIconPaths;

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
