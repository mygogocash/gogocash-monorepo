import { createElement } from "react";
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * On Android, react-native-webview lets a navigation proceed when the JS
 * onShouldStartLoadWithRequest answer is late, and onLoadStart only fires after
 * that navigation has committed. The backstop must bring the guide back, not
 * just stop the other page mid-load.
 */
type LoadStartEvent = { nativeEvent: { canGoBack: boolean; url: string } };
type WebViewProps = {
  onLoadStart?: (event: LoadStartEvent) => void;
  source?: { uri: string };
};

const webView = vi.hoisted(() => ({
  goBack: vi.fn(),
  latestProps: null as WebViewProps | null,
  mounts: 0,
  stopLoading: vi.fn(),
}));

vi.mock("react-native-webview", async () => {
  const React = await import("react");
  const WebView = React.forwardRef<unknown, WebViewProps>(
    function WebViewStub(props, ref) {
      React.useImperativeHandle(ref, () => ({
        goBack: webView.goBack,
        stopLoading: webView.stopLoading,
      }));
      React.useEffect(() => {
        webView.mounts += 1;
      }, []);
      webView.latestProps = props;
      return null;
    },
  );
  return { WebView };
});

vi.mock("@mobile/components/openExternalUrl", () => ({
  openExternalUrl: vi.fn(),
}));

import { GuideWebContent } from "@mobile/components/GuideWebContent.native";

const GUIDE_URL = "https://gogocash.gitbook.io/doc/learn-center";

function loadStart(url: string, canGoBack: boolean) {
  act(() => {
    webView.latestProps?.onLoadStart?.({ nativeEvent: { canGoBack, url } });
  });
}

describe("learn center native WebView backstop", () => {
  beforeEach(() => {
    webView.goBack.mockClear();
    webView.stopLoading.mockClear();
    webView.latestProps = null;
    webView.mounts = 0;
    render(createElement(GuideWebContent, { title: "Learn Center", url: GUIDE_URL }));
    expect(webView.mounts).toBe(1);
  });

  it("guide page > given a load on the guide site > then the WebView is left alone", () => {
    loadStart("https://gogocash.gitbook.io/doc/help-center", true);

    expect(webView.stopLoading).not.toHaveBeenCalled();
    expect(webView.goBack).not.toHaveBeenCalled();
    expect(webView.mounts).toBe(1);
  });

  it("other page > given it already replaced a guide page in history > then the load stops and the WebView goes back to the guide", () => {
    loadStart("https://www.gitbook.com/?utm_source=content", true);

    expect(webView.stopLoading).toHaveBeenCalledTimes(1);
    expect(webView.goBack).toHaveBeenCalledTimes(1);
    expect(webView.mounts).toBe(1);
  });

  it("other page > given there is no guide page to go back to > then the load stops and a fresh WebView opens the guide url", () => {
    loadStart("https://evil.example/", false);

    expect(webView.stopLoading).toHaveBeenCalledTimes(1);
    expect(webView.goBack).not.toHaveBeenCalled();
    expect(webView.mounts).toBe(2);
    expect(webView.latestProps?.source).toEqual({ uri: GUIDE_URL });
  });
});
