import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

function expectStyleBlock(file: string, styleName: string, expected: string[]) {
  const blockMatch = file.match(new RegExp(`${styleName}: \\{[\\s\\S]*?\\n  \\}`));

  expect(blockMatch?.[0], `${styleName} style block`).toBeDefined();

  for (const snippet of expected) {
    expect(blockMatch?.[0]).toContain(snippet);
  }
}

describe("Link MyCashback parity", () => {
  it("link mycashback intro > given the selected Next reference > then Expo renders the same intro contract", () => {
    const designFile = readMobileFile("src/design/webDesignParity.ts");
    const screenFile = readMobileFile("src/screens/CustomerLinkCashbackScreen.tsx");

    expect(designFile).toContain("webLinkMyCashbackIntro");
    expect(designFile).toContain("Sign in");
    expect(designFile).toContain("Manage your activities in one centralized account");
    expect(designFile).toContain("Link MyCashback with GoGoCash");
    expect(designFile).toContain(
      "For MyCashBack users, you may link all of the accounts to your GoGoCash profile here to manage your balances and activities from one centralized location."
    );
    expect(designFile).toContain("Skip");
    expect(designFile).toContain("Link Account");
    expect(designFile).toContain('backgroundColor: "#F6F6F6"');
    expect(designFile).toContain("connectorDots");
    expect(designFile).toContain("connectorDotsDark");

    expect(screenFile).toContain("AccountPageShell");
    expect(screenFile).toContain("showProfileRail");
    expect(screenFile).toContain("useWindowDimensions");
    expect(screenFile).toContain("webLinkMyCashbackIntro");
    expect(screenFile).toContain("isMyCashbackLinkFlowAvailable");
    expect(screenFile).toContain('<Redirect href="/method/create" />');
    expect(screenFile).toContain("LinkMyCashbackConnectorRow");
    expect(screenFile).toContain("logoMarkImage");
    expect(screenFile).toContain("linkHeroBand");
    expect(screenFile).toContain(
      "pickThemed(colors, webLinkMyCashbackIntro.backgroundColor, colors.background)"
    );
    expect(screenFile).toContain('pickThemed(colors, "#4F6C78", colors.muted)');
    expect(screenFile).toContain("introActions");
    expect(screenFile).toContain('href="/method/create"');
    expect(screenFile).toContain('href="/link-mycashback/my-cashback-sign-in"');
    expect(screenFile).not.toContain("TextInput");
    expect(screenFile).not.toContain("Cashback account");
  });

  it("connector marks > given light and dark surfaces > then Expo swaps transparent art and drops the light plate", () => {
    const rowFile = readMobileFile("src/components/LinkMyCashbackConnectorRow.tsx");

    expect(rowFile).toContain("link-mycashback-gogocash.png");
    expect(rowFile).toContain("link-mycashback-shop.png");
    expect(rowFile).toContain("link-mycashback-gogocash-dark.png");
    expect(rowFile).toContain("link-mycashback-shop-dark.png");
    expect(rowFile).toContain("pickThemed(colors, linkGoGoCashImage, linkGoGoCashDarkImage)");
    expect(rowFile).toContain("pickThemed(colors, linkMyCashbackImage, linkMyCashbackDarkImage)");
    expect(rowFile).toContain("connectorDotsDark");
    expect(rowFile).toContain("CONNECTOR_MARK_SIZE = 88");
    expect(rowFile).toContain(
      'pickThemed(colors, "0 1px 4px rgba(16, 34, 23, 0.06)", "none")',
    );

    for (const asset of [
      "assets/link-mycashback-gogocash.png",
      "assets/link-mycashback-gogocash-dark.png",
      "assets/link-mycashback-shop.png",
      "assets/link-mycashback-shop-dark.png",
    ]) {
      const png = fs.readFileSync(path.join(mobileRoot, asset));
      expect(png.toString("ascii", 1, 4), asset).toBe("PNG");
      expect(png.readUInt32BE(16), `${asset} width`).toBe(512);
      expect(png.readUInt32BE(20), `${asset} height`).toBe(512);
    }
  });

  it("link mycashback typography > given the Next reference text styles > then Expo uses the same family scale and weights", () => {
    const screenFile = readMobileFile("src/screens/CustomerLinkCashbackScreen.tsx");

    expectStyleBlock(screenFile, "title", [
      "fontFamily: typography.family",
      "fontSize: typography.pageTitle",
      "fontWeight: typography.pageTitleWeight",
      "lineHeight: typography.pageTitleLineHeight",
    ]);
    expectStyleBlock(screenFile, "subtitle", [
      "fontFamily: typography.family",
      "fontSize: typography.body",
      "fontWeight: typography.bodyWeight",
      "lineHeight: typography.bodyLineHeight",
    ]);
    expectStyleBlock(screenFile, "cardTitle", [
      "fontFamily: typography.family",
      "fontSize: 18",
      "fontWeight: typography.titleWeight",
      "lineHeight: 24",
    ]);
    expectStyleBlock(screenFile, "cardDescription", [
      "fontFamily: typography.family",
      "fontSize: typography.label",
      "fontWeight: typography.bodyWeight",
      "lineHeight: 22",
    ]);
    expectStyleBlock(screenFile, "skipActionText", [
      "fontFamily: typography.family",
      "fontSize: typography.action",
      "fontWeight: typography.actionWeight",
      "lineHeight: typography.actionLineHeight",
    ]);
    expectStyleBlock(screenFile, "linkActionText", [
      "fontFamily: typography.family",
      "fontSize: typography.action",
      "fontWeight: typography.actionWeight",
      "lineHeight: typography.actionLineHeight",
    ]);
  });

  it("connector dots > given the shared animated component > then both intro screens use it and it loops with reduce-motion support", () => {
    const component = readMobileFile("src/components/LinkMyCashbackConnectorDots.tsx");
    // The dots animate (a looping, staggered pulse) and honor the reduce-motion preference.
    expect(component).toContain("useReducedMotion");
    expect(component).toContain("Animated.loop");
    expect(component).toContain("Animated.stagger");

    // Both intro surfaces render the shared component, not duplicated inline static dots.
    const rowFile = readMobileFile("src/components/LinkMyCashbackConnectorRow.tsx");
    const linkScreen = readMobileFile("src/screens/CustomerLinkCashbackScreen.tsx");
    const signInScreen = readMobileFile("src/screens/CustomerMyCashbackSignInScreen.tsx");
    expect(rowFile).toContain("<LinkMyCashbackConnectorDots");
    expect(linkScreen).toContain("<LinkMyCashbackConnectorRow");
    expect(signInScreen).toContain("<LinkMyCashbackConnectorRow");
    expect(linkScreen).not.toContain("styles.connectorDot");
    expect(signInScreen).not.toContain("styles.connectorDot");
  });
});
