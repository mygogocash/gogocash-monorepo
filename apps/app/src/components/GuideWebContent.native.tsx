import { StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";

import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { type ThemeColors } from "@mobile/theme/colorPalettes";

/**
 * Phone-app body of the Learn Center viewer: the GitBook page in a WebView,
 * inside our own sheet/card chrome (owner design B/C, 2026-08-15) — the reader
 * never leaves the app. `GuideWebContent.tsx` is the web (iframe) counterpart.
 *
 * The `title` prop exists for parity with the web iframe, which needs it for
 * accessibility; the WebView announces through the sheet's own dialog label.
 */
export function GuideWebContent({ url }: { title: string; url: string }) {
  const styles = useThemedStyles(createGuideNativeStyles);

  return (
    <View style={styles.holder}>
      <WebView source={{ uri: url }} style={styles.webView} />
    </View>
  );
}

function createGuideNativeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    holder: {
      backgroundColor: colors.card,
      flex: 1,
    },
    webView: {
      flex: 1,
    },
  });
}
