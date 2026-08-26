import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  detectLineMiniAppRuntime,
  lineAppLoginNoticeBody,
  lineAppLoginNoticeTitle,
  lineMiniAppSetupAction,
  lineMiniAppSetupBody,
  lineMiniAppSetupTitle,
  shouldPromptLineMiniAppNativeSignInSetup,
  shouldShowLineAppLoginNotice,
} from "@mobile/account/lineAppSignInCompleteness";

const LINE_UA =
  "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36 Line/15.2.0";
const CHROME_UA =
  "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36";

describe("shouldShowLineAppLoginNotice", () => {
  it("login > then the LINE store-app notice is shown", () => {
    expect(shouldShowLineAppLoginNotice("login")).toBe(true);
  });

  it("register > then the LINE store-app notice is shown so they do not mint a second account", () => {
    expect(shouldShowLineAppLoginNotice("register")).toBe(true);
  });
});

describe("detectLineMiniAppRuntime", () => {
  it("web LINE in-app UA > then true", () => {
    expect(detectLineMiniAppRuntime("web", LINE_UA)).toBe(true);
  });

  it("web Chrome UA > then false", () => {
    expect(detectLineMiniAppRuntime("web", CHROME_UA)).toBe(false);
  });

  it("native even with a LINE UA > then false", () => {
    expect(detectLineMiniAppRuntime("ios", LINE_UA)).toBe(false);
    expect(detectLineMiniAppRuntime("android", LINE_UA)).toBe(false);
  });
});

describe("shouldPromptLineMiniAppNativeSignInSetup", () => {
  it("LINE mini-app with no phone > then prompt", () => {
    expect(
      shouldPromptLineMiniAppNativeSignInSetup({
        inLineMiniApp: true,
        phone: "",
      }),
    ).toBe(true);
  });

  it("LINE mini-app with whitespace-only phone > then prompt", () => {
    expect(
      shouldPromptLineMiniAppNativeSignInSetup({
        inLineMiniApp: true,
        phone: "  ",
      }),
    ).toBe(true);
  });

  it("LINE mini-app with a phone > then hide — SMS login already works", () => {
    expect(
      shouldPromptLineMiniAppNativeSignInSetup({
        inLineMiniApp: true,
        phone: "+66812345678",
      }),
    ).toBe(false);
  });

  it("outside LINE mini-app > then hide even with no phone", () => {
    expect(
      shouldPromptLineMiniAppNativeSignInSetup({
        inLineMiniApp: false,
        phone: "",
      }),
    ).toBe(false);
  });
});

describe("LINE app sign-in copy i18n", () => {
  it.each([
    lineAppLoginNoticeTitle,
    lineAppLoginNoticeBody,
    lineMiniAppSetupTitle,
    lineMiniAppSetupBody,
    lineMiniAppSetupAction,
  ])("has a Thai translation: %s", (english) => {
    expect(translateCopy(english, "th")).not.toBe(english);
  });

  it("pins the login notice Thai so a reword cannot silently drop it", () => {
    expect(translateCopy(lineAppLoginNoticeBody, "th")).toBe(
      "ถ้าคุณช้อปกับเราบน LINE อยู่ อย่าสร้างบัญชีใหม่ที่นี่ เปิดมินิแอป LINE ไปที่โปรไฟล์ กดผูกเบอร์โทรศัพท์ แล้วกลับมาเข้าสู่ระบบด้วยเบอร์นั้น คุณจะใช้บัญชีและแคชแบ็กเดิม",
    );
  });
});
