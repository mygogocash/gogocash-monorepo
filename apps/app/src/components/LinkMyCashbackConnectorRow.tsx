import { Image, StyleSheet, View } from "react-native";

import linkGoGoCashDarkImage from "../../assets/link-mycashback-gogocash-dark.png";
import linkGoGoCashImage from "../../assets/link-mycashback-gogocash.png";
import linkMyCashbackDarkImage from "../../assets/link-mycashback-shop-dark.png";
import linkMyCashbackImage from "../../assets/link-mycashback-shop.png";
import { LinkMyCashbackConnectorDots } from "@mobile/components/LinkMyCashbackConnectorDots";
import { webLinkMyCashbackIntro } from "@mobile/design/webDesignParity";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

const CONNECTOR_MARK_SIZE = 88;

/**
 * Shared MyCashback ↔ GoGoCash connector marks + pulse dots.
 * Both intro surfaces use this so light/dark art and frames cannot drift.
 */
export function LinkMyCashbackConnectorRow() {
  const { colors } = useTheme();
  const styles = useThemedStyles(createConnectorRowStyles);

  return (
    <View style={styles.connectorRow}>
      <View style={styles.connectorImageFrame}>
        <Image
          alt={webLinkMyCashbackIntro.goGoCashImageLabel}
          accessibilityIgnoresInvertColors
          accessibilityLabel={webLinkMyCashbackIntro.goGoCashImageLabel}
          resizeMode="contain"
          source={pickThemed(colors, linkGoGoCashImage, linkGoGoCashDarkImage)}
          style={styles.connectorImage}
        />
      </View>

      <LinkMyCashbackConnectorDots
        colors={pickThemed<readonly string[]>(
          colors,
          webLinkMyCashbackIntro.connectorDots,
          webLinkMyCashbackIntro.connectorDotsDark,
        )}
        testID="link-mycashback-connector-dots"
      />

      <View style={styles.connectorImageFrame}>
        <Image
          alt={webLinkMyCashbackIntro.myCashbackImageAlt}
          accessibilityIgnoresInvertColors
          accessibilityLabel={webLinkMyCashbackIntro.myCashbackImageAlt}
          resizeMode="contain"
          source={pickThemed(colors, linkMyCashbackImage, linkMyCashbackDarkImage)}
          style={styles.connectorImage}
        />
      </View>
    </View>
  );
}

function createConnectorRowStyles(colors: ThemeColors) {
  return StyleSheet.create({
    connectorRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 18,
      justifyContent: "center",
      marginTop: 36,
    },
    connectorImageFrame: {
      borderColor: pickThemed(colors, "transparent", "rgba(255, 255, 255, 0.10)"),
      borderRadius: CONNECTOR_MARK_SIZE / 2,
      borderWidth: pickThemed(colors, 0, 1),
      boxShadow: pickThemed(colors, "0 1px 4px rgba(16, 34, 23, 0.06)", "none"),
      height: CONNECTOR_MARK_SIZE,
      overflow: "hidden",
      width: CONNECTOR_MARK_SIZE,
    },
    connectorImage: {
      height: "100%",
      width: "100%",
    },
  });
}
