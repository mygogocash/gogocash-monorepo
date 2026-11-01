import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";

import {
  isAllowedGuideUrl,
  shouldLoadGuideRequest,
} from "@mobile/components/guideUrlPolicy";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { type ThemeColors } from "@mobile/theme/colorPalettes";

/**
 * Phone-app body of the Learn Center viewer: the GitBook page in a WebView,
 * inside our own sheet/card chrome (owner design B/C, 2026-08-15) — the reader
 * never leaves the app. `GuideWebContent.tsx` is the web (iframe) counterpart.
 *
 * The WebView only shows the guide site (`guideUrlPolicy.ts`). A link to any
 * other page opens in the browser through the same helper as the sheet's
 * "Open in browser" link. If another page still starts loading in the WebView
 * (see the `onLoadStart` backstop), the WebView returns to the guide.
 *
 * The `title` prop exists for parity with the web iframe, which needs it for
 * accessibility; the WebView announces through the sheet's own dialog label.
 */
export function GuideWebContent({ url }: { title: string; url: string }) {
  const styles = useThemedStyles(createGuideNativeStyles);
  // `WebView<object>`: the class's default generic (`undefined`) collapses its
  // props to `never` once a ref pins the instance type.
  const webViewRef = useRef<WebView<object>>(null);
  // Bumped to remount the WebView on `url` when there is no guide page to go
  // back to.
  const [mountKey, setMountKey] = useState(0);

  // The sheet's "Open in browser" link remains the way out for any other page.
  if (!isAllowedGuideUrl(url)) {
    return <View style={styles.holder} />;
  }

  return (
    <View style={styles.holder}>
      <WebView
        cacheEnabled={false}
        // A private, non-persistent data store: the guide keeps no cookies or
        // website data after the viewer closes (App Review 5.1.2(i)).
        incognito
        key={mountKey}
        onLoadStart={(event) => {
          // Backstop: on Android the native side lets a load proceed when the
          // JS decision below does not arrive in time, and this event only
          // fires once that navigation has committed, so the guide page is
          // already gone. Stop the load, then go back to the guide page, or
          // reopen `url` in a fresh WebView when there is none in history.
          const { canGoBack, url: loadingUrl } = event.nativeEvent;
          if (isAllowedGuideUrl(loadingUrl)) return;
          webViewRef.current?.stopLoading();
          if (canGoBack) {
            webViewRef.current?.goBack();
          } else {
            setMountKey((key) => key + 1);
          }
        }}
        onShouldStartLoadWithRequest={(request) =>
          shouldLoadGuideRequest(request, openExternalUrl)
        }
        ref={webViewRef}
        source={{ uri: url }}
        style={styles.webView}
        thirdPartyCookiesEnabled={false}
      />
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
