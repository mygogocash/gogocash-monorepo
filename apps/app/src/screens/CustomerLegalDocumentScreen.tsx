import { useMemo } from "react";
import {
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { CustomerDesktopFooterSlot } from "@mobile/components/CustomerDesktopFooterSlot";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { TabletFrame } from "@mobile/components/TabletFrame";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import {
  LegalMarkdownBlockView,
  parseLegalMarkdown,
  useLegalMarkdownStyles,
} from "@mobile/legal/legalMarkdown";
import { useRuntimeLegalDocument } from "@mobile/legal/useRuntimeLegalDocument";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { spacing, typography } from "@mobile/theme/tokens";

export function CustomerLegalDocumentScreen({ slug }: { slug: string }) {
  const legal = useRuntimeLegalDocument(slug);
  const styles = useThemedStyles(createStyles);
  const markdownStyles = useLegalMarkdownStyles();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const blocks = useMemo(
    () => parseLegalMarkdown(legal.document?.markdown ?? ""),
    [legal.document?.markdown],
  );

  if (!legal.document) {
    /*
     * Inside the screen's own chrome, not instead of it.
     *
     * A bare CustomerRouteState REPLACES the page: no bottom nav, no way back.
     * An uncached slug is a normal outcome — a deep link from an email, or a
     * document added server-side after this build shipped — and offline is the
     * likeliest reason to be here at all, so "Try again" is exactly the button
     * least likely to work. Stranding the member behind it is the bug.
     *
     * `embedded` keeps the state from drawing its own viewport and a second
     * CustomerDesktopFooterSlot inside a page that already has one.
     */
    return (
      <View style={styles.viewport}>
        <View style={styles.unavailable}>
          <CustomerRouteState
            action={{ label: "Try again", onPress: legal.refresh }}
            body="This legal document is not available on this device yet."
            embedded
            testID="legal-document-unavailable"
            title="Document unavailable"
            variant="offline"
          />
        </View>
        {isDesktop ? null : (
          <CustomerMobileBottomNav
            activeRouteId="profile"
            bottomInset={insets.bottom}
          />
        )}
      </View>
    );
  }

  return (
    <View style={styles.viewport}>
      <ScrollView
        {...bottomNavScrollProps}
        contentContainerStyle={[
          styles.content,
          {
            paddingBottom: isDesktop
              ? spacing.xl
              : mobileShellLayout.bottomNavClearance + 80,
            paddingTop: isDesktop
              ? spacing.xl
              : Math.max(spacing.xl, insets.top + spacing.lg),
          },
        ]}
      >
        <TabletFrame>
          <View
            accessibilityLabel={legal.document.title ?? slug}
            style={styles.article}
            testID="runtime-legal-article"
          >
            <Text style={styles.meta}>
              {`Version ${legal.document.version} • Effective ${legal.document.effectiveAt}`}
            </Text>
            {blocks.map((block, index) => (
              <LegalMarkdownBlockView
                block={block}
                isDesktop={isDesktop}
                key={`${block.kind}-${index}`}
                styles={markdownStyles}
              />
            ))}
          </View>
        </TabletFrame>
        {isDesktop ? <CustomerDesktopFooterSlot style={styles.footer} /> : null}
      </ScrollView>
      {isDesktop ? null : (
        <CustomerMobileBottomNav
          activeRouteId="profile"
          bottomInset={insets.bottom}
        />
      )}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    unavailable: {
      flex: 1,
      justifyContent: "center",
      paddingHorizontal: spacing.lg,
      // Clears the bottom nav this state now renders above.
      paddingBottom: mobileShellLayout.bottomNavClearance,
    },
    article: {
      backgroundColor: colors.card,
      maxWidth: 800,
      padding: spacing.lg,
      width: "100%",
    },
    content: { alignItems: "center", paddingHorizontal: spacing.md },
    footer: { marginTop: spacing.xl },
    meta: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      marginBottom: spacing.md,
    },
    viewport: { backgroundColor: colors.background, flex: 1 },
  });
}
