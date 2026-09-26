import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { LEARN_CENTER_ARTICLE_ORIGIN } from "@gogocash/brand-shell";
import {
  GUIDE_SITE_HOST,
  GUIDE_SITE_PATH,
  isAllowedGuideUrl,
  shouldLoadGuideRequest,
} from "@mobile/components/guideUrlPolicy";
import { learnCenterGuideLinks } from "@mobile/design/webDesignParity";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

/**
 * The in-app Learn Center viewer may only show the GoGoCash guide site. Any
 * other page belongs in the member's browser, not inside the app's WebView.
 */
describe("learn center guide url policy", () => {
  it("guide site > given the shared article origin > then the policy pins the same host and path", () => {
    expect(`https://${GUIDE_SITE_HOST}${GUIDE_SITE_PATH}`).toBe(
      LEARN_CENTER_ARTICLE_ORIGIN,
    );
  });

  it("allowed > given the guide the app actually opens > then it loads in the viewer", () => {
    expect(isAllowedGuideUrl(learnCenterGuideLinks.shopping)).toBe(true);
  });

  it.each([
    "https://gogocash.gitbook.io/doc",
    "https://gogocash.gitbook.io/doc/",
    "https://gogocash.gitbook.io/doc/learn-center/how-to-register/english",
    "https://gogocash.gitbook.io/doc/learn-center?q=cashback#step-2",
    "https://gogocash.gitbook.io/doc#top",
    "HTTPS://GOGOCASH.GITBOOK.IO/doc/help-center",
  ])("allowed > given guide page %s > then it loads", (url) => {
    expect(isAllowedGuideUrl(url)).toBe(true);
  });

  it.each([
    ["plain http", "http://gogocash.gitbook.io/doc/learn-center"],
    ["lookalike suffix host", "https://gogocash.gitbook.io.evil.example/doc/"],
    ["lookalike prefix host", "https://evilgogocash.gitbook.io/doc/"],
    ["another GitBook tenant", "https://other.gitbook.io/doc/"],
    ["the GitBook apex", "https://gitbook.io/doc/"],
    ["trailing-dot host", "https://gogocash.gitbook.io./doc/"],
    ["explicit port", "https://gogocash.gitbook.io:8443/doc/"],
    ["userinfo before the host", "https://user@gogocash.gitbook.io/doc/"],
    ["userinfo with password", "https://user:pw@gogocash.gitbook.io/doc/"],
    ["host hidden in userinfo", "https://gogocash.gitbook.io@evil.example/doc/"],
    // A browser reads "evil.example" as this URL's host.
    ["host hidden after a path @", "https://evil.example/x@gogocash.gitbook.io/doc/"],
    ["backslash authority", "https://evil.example\\@gogocash.gitbook.io/doc/"],
    ["backslash path", "https://gogocash.gitbook.io\\doc\\learn-center"],
    ["path outside the guide space", "https://gogocash.gitbook.io/other-space"],
    ["path that only shares a prefix", "https://gogocash.gitbook.io/docs/"],
    ["dot-dot path escape", "https://gogocash.gitbook.io/doc/../admin"],
    ["encoded dot-dot path escape", "https://gogocash.gitbook.io/doc/%2e%2E/admin"],
    ["single-dot segment", "https://gogocash.gitbook.io/doc/./x"],
    ["embedded newline", "https://gogocash.gitbook.io/doc/\nx"],
    ["embedded tab", "https://gogocash.gitbook.io/do\tc/"],
    ["leading space", " https://gogocash.gitbook.io/doc/"],
    ["protocol-relative", "//gogocash.gitbook.io/doc/"],
    ["relative path", "/doc/learn-center"],
    ["javascript scheme", "javascript:alert(1)//gogocash.gitbook.io/doc/"],
    ["about:blank", "about:blank"],
    ["data url", "data:text/html,hi"],
    ["intent url", "intent://gogocash.gitbook.io/doc/#Intent;scheme=https;end"],
    ["empty string", ""],
  ])("refused > given %s > then it does not load in the viewer", (_label, url) => {
    expect(isAllowedGuideUrl(url)).toBe(false);
  });

  it("refused > given a non-string value > then it does not load", () => {
    expect(isAllowedGuideUrl(undefined)).toBe(false);
    expect(isAllowedGuideUrl(null)).toBe(false);
    expect(isAllowedGuideUrl(42)).toBe(false);
  });
});

describe("learn center guide navigation handler", () => {
  it("guide page > given a top-frame navigation > then it loads and nothing opens externally", () => {
    const openExternal = vi.fn();

    expect(
      shouldLoadGuideRequest(
        { url: "https://gogocash.gitbook.io/doc/learn-center", isTopFrame: true },
        openExternal,
      ),
    ).toBe(true);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("third-party page > given a top-frame navigation > then the browser opens it and the WebView stays put", () => {
    const openExternal = vi.fn();

    expect(
      shouldLoadGuideRequest(
        { url: "https://www.gitbook.com/?utm_source=content", isTopFrame: true },
        openExternal,
      ),
    ).toBe(false);
    expect(openExternal).toHaveBeenCalledWith(
      "https://www.gitbook.com/?utm_source=content",
    );
  });

  it("lookalike host > given a top-frame navigation > then it is handed to the browser, never loaded", () => {
    const openExternal = vi.fn();

    expect(
      shouldLoadGuideRequest(
        { url: "https://evil.example/x@gogocash.gitbook.io/doc/", isTopFrame: true },
        openExternal,
      ),
    ).toBe(false);
    expect(openExternal).toHaveBeenCalledTimes(1);
  });

  it("isTopFrame missing > given a third-party url > then it is treated as top frame", () => {
    const openExternal = vi.fn();

    expect(
      shouldLoadGuideRequest({ url: "https://evil.example/" }, openExternal),
    ).toBe(false);
    expect(openExternal).toHaveBeenCalledWith("https://evil.example/");
  });

  it("about:blank > given a top-frame navigation > then it is refused without opening a browser", () => {
    const openExternal = vi.fn();

    expect(
      shouldLoadGuideRequest({ url: "about:blank", isTopFrame: true }, openExternal),
    ).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("embedded frame > given a sub-frame load inside a guide page > then the page keeps its embeds and no browser opens", () => {
    const openExternal = vi.fn();

    expect(
      shouldLoadGuideRequest(
        { url: "https://www.youtube.com/embed/abc", isTopFrame: false },
        openExternal,
      ),
    ).toBe(true);
    expect(openExternal).not.toHaveBeenCalled();
  });
});

describe("learn center native WebView wiring", () => {
  const native = readMobileFile("src/components/GuideWebContent.native.tsx");

  it("navigation > given any request > then the policy decides and other hosts go to the shared external opener", () => {
    expect(native).toContain('from "@mobile/components/guideUrlPolicy"');
    expect(native).toContain('from "@mobile/components/openExternalUrl"');
    expect(native).toMatch(
      /onShouldStartLoadWithRequest=\{[\s\S]*?shouldLoadGuideRequest\([\s\S]*?openExternalUrl/,
    );
  });

  it("backstop > given the native check timed out and let a load start > then a disallowed page is stopped and the guide comes back", () => {
    // Behaviour is covered by guide-webview-backstop.render.test.tsx.
    expect(native).toMatch(
      /onLoadStart=\{[\s\S]*?isAllowedGuideUrl\([\s\S]*?stopLoading\(\)[\s\S]*?goBack\(\)/,
    );
  });

  it("storage > given a guide session > then no HTTP cache and no third-party cookies persist", () => {
    expect(native).toContain("cacheEnabled={false}");
    expect(native).toContain("thirdPartyCookiesEnabled={false}");
  });

  it("initial url > given a url outside the guide site > then the WebView is not mounted", () => {
    expect(native).toMatch(/if \(!isAllowedGuideUrl\(url\)\)/);
  });
});
