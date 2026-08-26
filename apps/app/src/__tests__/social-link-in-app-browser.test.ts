import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  isFirebasePopupUnusableCode,
  isRestrictedInAppBrowser,
  SocialLinkInAppBrowserError,
} from "@mobile/account/socialLinkInAppBrowser";
import { toSocialLinkOutcome } from "@mobile/account/socialLinkOutcome";
import { socialLinkFailureCopy } from "@mobile/account/socialLinkOutcome";
import { translateCopy } from "@mobile/i18n/messages";

const LINE_UA =
  "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36 Line/15.2.0";
const CHROME_UA =
  "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36";
const FACEBOOK_IAB_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 [FBAN/FBIOS;FBAV/1.0]";

describe("isRestrictedInAppBrowser", () => {
  it("LINE Mini App UA > then true", () => {
    expect(isRestrictedInAppBrowser(LINE_UA)).toBe(true);
  });

  it("Facebook in-app browser UA > then true", () => {
    expect(isRestrictedInAppBrowser(FACEBOOK_IAB_UA)).toBe(true);
  });

  it("plain Chrome UA > then false", () => {
    expect(isRestrictedInAppBrowser(CHROME_UA)).toBe(false);
  });
});

describe("Facebook link inside LINE", () => {
  it("given the in-app-browser error > then the member is told to open Safari or Chrome", () => {
    expect(toSocialLinkOutcome(new SocialLinkInAppBrowserError())).toEqual({
      code: "IN_APP_BROWSER",
      status: "failed",
    });
  });

  it("given a blocked Firebase popup > then it is the same in-app-browser failure, not the generic toast", () => {
    expect(isFirebasePopupUnusableCode("auth/popup-blocked")).toBe(true);
    expect(
      toSocialLinkOutcome(
        Object.assign(new Error("popup blocked"), {
          code: "auth/popup-blocked",
        }),
      ),
    ).toEqual({ code: "IN_APP_BROWSER", status: "failed" });
  });

  it("given an unknown error > then it still falls back to LINK_FAILED", () => {
    expect(toSocialLinkOutcome(new Error("boom"))).toEqual({
      code: "LINK_FAILED",
      status: "failed",
    });
  });

  it("IN_APP_BROWSER copy has Thai and is not the generic failure line", () => {
    const english = socialLinkFailureCopy.IN_APP_BROWSER;
    expect(english).not.toBe(socialLinkFailureCopy.LINK_FAILED);
    expect(translateCopy(english, "th")).toBe(
      "วิธีเข้าสู่ระบบนี้ใช้ในเบราว์เซอร์นี้ไม่ได้ กรุณาเปิด GoGoCash ใน Safari หรือ Chrome เข้าสู่ระบบ แล้วกดเชื่อมต่ออีกครั้ง",
    );
  });

  it("Profile Facebook link > given LINE's webview > then it refuses before the Firebase popup", () => {
    const source = readFileSync(
      resolve(__dirname, "../account/useSocialLinks.ts"),
      "utf8",
    );
    expect(source).toContain("isRestrictedInAppBrowser(navigator.userAgent)");
    expect(source).toContain("throw new SocialLinkInAppBrowserError()");
    const guard = source.indexOf("isRestrictedInAppBrowser");
    const popup = source.indexOf("requestFirebaseSocialLinkToken");
    expect(guard).toBeGreaterThan(0);
    expect(popup).toBeGreaterThan(guard);
  });
});
