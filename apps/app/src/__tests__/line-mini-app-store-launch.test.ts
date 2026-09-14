import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  APP_STORE_LISTING_URL,
  PLAY_STORE_LISTING_URL,
  lineMiniAppHasStoreSignInIdentifier,
  lineMiniAppStoreLaunchAppStoreAction,
  lineMiniAppStoreLaunchBody,
  lineMiniAppStoreLaunchEmailAction,
  lineMiniAppStoreLaunchPhoneAction,
  lineMiniAppStoreLaunchPlaySoon,
  lineMiniAppStoreLaunchReadyBody,
  lineMiniAppStoreLaunchReadyTitle,
  lineMiniAppStoreLaunchTitle,
  shouldShowLineMiniAppStoreLaunch,
} from "@mobile/account/lineMiniAppStoreLaunch";

describe("shouldShowLineMiniAppStoreLaunch", () => {
  it("LINE mini-app > then show the store launch section", () => {
    expect(shouldShowLineMiniAppStoreLaunch({ inLineMiniApp: true })).toBe(
      true,
    );
  });

  it("LINE mini-app and dismissed > then hide", () => {
    expect(
      shouldShowLineMiniAppStoreLaunch({ inLineMiniApp: true, dismissed: true }),
    ).toBe(false);
  });

  it("LINE mini-app and not dismissed > then show", () => {
    expect(
      shouldShowLineMiniAppStoreLaunch({ inLineMiniApp: true, dismissed: false }),
    ).toBe(true);
  });

  it("outside LINE mini-app > then hide", () => {
    expect(shouldShowLineMiniAppStoreLaunch({ inLineMiniApp: false })).toBe(
      false,
    );
  });
});

describe("lineMiniAppHasStoreSignInIdentifier", () => {
  it("phone only > then ready", () => {
    expect(
      lineMiniAppHasStoreSignInIdentifier({
        phone: "+66812345678",
      }),
    ).toBe(true);
  });

  it("email-password flag without a phone > then ready", () => {
    expect(
      lineMiniAppHasStoreSignInIdentifier({
        hasEmailPassword: true,
        phone: "",
      }),
    ).toBe(true);
  });

  it("LINE profile email is not a store identifier", () => {
    expect(
      lineMiniAppHasStoreSignInIdentifier({
        hasEmailPassword: false,
        phone: "",
      }),
    ).toBe(false);
  });

  it("neither > then still needs a link", () => {
    expect(
      lineMiniAppHasStoreSignInIdentifier({
        phone: "  ",
      }),
    ).toBe(false);
  });
});

describe("LINE mini-app store launch copy i18n", () => {
  it.each([
    lineMiniAppStoreLaunchTitle,
    lineMiniAppStoreLaunchBody,
    lineMiniAppStoreLaunchAppStoreAction,
    lineMiniAppStoreLaunchPlaySoon,
    lineMiniAppStoreLaunchPhoneAction,
    lineMiniAppStoreLaunchEmailAction,
    lineMiniAppStoreLaunchReadyTitle,
    lineMiniAppStoreLaunchReadyBody,
  ])("has Thai and Vietnamese translations: %s", (english) => {
    expect(translateCopy(english, "th")).not.toBe(english);
    expect(translateCopy(english, "vi")).not.toBe(english);
  });

  it("pins the App Store and Play Store listings to the live GoGoCash ids", () => {
    expect(APP_STORE_LISTING_URL).toBe("https://apps.apple.com/app/id6795988412");
    expect(PLAY_STORE_LISTING_URL).toBe(
      "https://play.google.com/store/apps/details?id=co.gogocash.app",
    );
  });

  it("pins Thai announcement copy so a reword cannot silently drop it", () => {
    expect(translateCopy(lineMiniAppStoreLaunchTitle, "th")).toBe(
      "GoGoCash อยู่บน App Store และ Google Play แล้ว",
    );
  });
});
