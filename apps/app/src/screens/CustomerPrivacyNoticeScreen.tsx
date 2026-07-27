import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { TabletFrame } from "@mobile/components/TabletFrame";
import { CustomerCookieConsentBanner } from "@mobile/components/CustomerCookieConsentBanner";
import { CustomerDesktopFooterSlot } from "@mobile/components/CustomerDesktopFooterSlot";
import { CustomerDesktopHeader } from "@mobile/components/CustomerDesktopHeader";
import { CustomerLineOfficialFab } from "@mobile/components/CustomerLineOfficialFab";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useCopy } from "@mobile/i18n/useCopy";
import { mobileShellLayout, webPrivacyNoticePage } from "@mobile/design/webDesignParity";
import {
  LegalMarkdownBlockView,
  parseLegalMarkdown,
  useLegalMarkdownStyles,
} from "@mobile/legal/legalMarkdown";
import { privacyNoticeMarkdown } from "@mobile/legal/privacyNoticeMarkdown";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing } from "@mobile/theme/tokens";

const legalArticleMaxWidth = webPrivacyNoticePage.legalArticleMaxWidth;
const legalBlocks = parseLegalMarkdown(privacyNoticeMarkdown);

export function CustomerPrivacyNoticeScreen() {
  const styles = useThemedStyles(createPrivacyNoticeScreenStyles);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const tc = useCopy();
  const session = useMobileSessionSnapshot();

  if (isDesktop && session) {
    return (
      <View style={styles.inShellRoot}>
        <CustomerDesktopHeader viewportWidth={width} />
        <AccountPageShell
          activeRouteId="profile"
          showProfileRail
          showTitle={false}
          title={tc(webPrivacyNoticePage.title)}
        >
          <View style={styles.inShellArticleCard}>
            <PrivacyNoticeArticle isDesktop />
          </View>
        </AccountPageShell>
      </View>
    );
  }

  return (
    <View style={styles.viewport}>
      <View style={styles.shell}>
        {isDesktop ? <CustomerDesktopHeader viewportWidth={width} /> : null}
        <ScrollView
          contentContainerStyle={[
            styles.publicLegalPage,
            isDesktop ? styles.publicLegalPageDesktop : styles.publicLegalPageMobile,
            isDesktop ? null : styles.publicLegalPageMinFill,
            {
              paddingBottom: isDesktop
                ? 0
                : mobileShellLayout.bottomNavClearance + 180,
              paddingTop: isDesktop
                ? mobileShellLayout.desktopHomeTopGap
                : Math.max(32, insets.top + 32),
            },
          ]}
          showsVerticalScrollIndicator={false}
        >
          <TabletFrame>
            <PrivacyNoticeArticle isDesktop={isDesktop} />
          </TabletFrame>
          {isDesktop ? (
            <CustomerDesktopFooterSlot
              innerPadding={mobileShellLayout.desktopContentHorizontalPadding}
              style={styles.desktopFooter}
            />
          ) : null}
        </ScrollView>
        {isDesktop ? null : (
          <CustomerMobileBottomNav activeRouteId="profile" bottomInset={insets.bottom} />
        )}
      </View>
      <CustomerCookieConsentBanner isDesktop={isDesktop} />
      {isDesktop ? <CustomerLineOfficialFab /> : null}
    </View>
  );
}

function PrivacyNoticeArticle({ isDesktop }: { isDesktop: boolean }) {
  const styles = useThemedStyles(createPrivacyNoticeScreenStyles);
  const markdownStyles = useLegalMarkdownStyles();
  const tc = useCopy();
  return (
    <View
      accessibilityLabel={tc(webPrivacyNoticePage.articleLabel)}
      testID="privacy-notice-article"
      style={[
        styles.legalArticle,
        isDesktop ? styles.legalArticleDesktop : styles.legalArticleMobile,
      ]}
    >
      {legalBlocks.map((block, index) => (
        <LegalMarkdownBlockView
          block={block}
          isDesktop={isDesktop}
          key={`${block.kind}-${index}`}
          styles={markdownStyles}
        />
      ))}
    </View>
  );
}

export default CustomerPrivacyNoticeScreen;

function createPrivacyNoticeScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    viewport: {
      alignItems: "center",
      backgroundColor: colors.background,
      flex: 1,
    },
    inShellRoot: {
      flex: 1,
    },
    inShellArticleCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      overflow: "hidden",
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.lg,
    },
    shell: {
      backgroundColor: colors.background,
      flex: 1,
      width: "100%",
    },
    publicLegalPage: {
      alignItems: "center",
    },
    publicLegalPageMinFill: {
      minHeight: "100%",
    },
    publicLegalPageMobile: {
      paddingHorizontal: mobileShellLayout.contentHorizontalPadding,
    },
    publicLegalPageDesktop: {
      paddingHorizontal: mobileShellLayout.desktopContentHorizontalPadding,
    },
    legalArticle: {
      maxWidth: legalArticleMaxWidth,
      width: "100%",
    },
    legalArticleMobile: {
      paddingHorizontal: 0,
    },
    legalArticleDesktop: {
      paddingHorizontal: 24,
    },
    desktopFooter: {
      marginTop: 64,
      width: "100%",
    },
  });
}
