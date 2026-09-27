import { afterEach, describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  iosConsentBanner,
  nativeConsentBanner,
  resolveNativeMarketingAllowed,
} from "@mobile/pdpa/consentBannerCopy";
import {
  NATIVE_CONSENT_ALERT_MESSAGE,
  claimNativeConsentAlert,
  claimNativeConsentSaveFailedAlert,
  getNativeConsentAlertPhase,
  orderNativeConsentAlertButtons,
  resetNativeConsentAlertForTests,
  resolveNativeConsentAlertCopy,
  setNativeConsentAlertPhase,
  shouldPresentNativeConsentAlert,
  subscribeNativeConsentAlertPhase,
} from "@mobile/pdpa/nativeConsentAlert";

/*
 * Owner decision 2026-09-27: on iOS and Android the PDPA analytics consent is
 * the OS-native alert (RN core Alert.alert), not the in-app sheet. Web keeps
 * its banner byte-identical. This file pins the pure half: the copy each
 * platform shows, the button order each OS needs, and when the alert may show.
 */
describe("native consent alert copy", () => {
  /*
   * Both binaries ship AdMob. The Android build sends the advertising ID to
   * Google (Play Data Safety: "Device or other IDs — Shared = Yes, Google
   * (AdMob)"), so neither platform may deny tracking or sharing with
   * advertisers. The alert says only what is true on both.
   */
  it("android > never denies tracking or sharing with advertisers, in any locale", () => {
    const copy = resolveNativeConsentAlertCopy("android");
    expect(copy.title).toBe(nativeConsentBanner.title);
    expect(copy.message).toBe(NATIVE_CONSENT_ALERT_MESSAGE);
    expect(copy.message).not.toMatch(/does not track|advertiser|never share/i);
    expect(translateCopy(copy.message, "th")).not.toMatch(/ไม่ติดตาม|ผู้โฆษณา/);
    expect(translateCopy(copy.message, "vi")).not.toMatch(
      /không theo dõi|nhà quảng cáo/i,
    );
    expect(copy.allow).toBe("Allow analytics");
    expect(copy.essentialOnly).toBe("Essential only");
    expect(copy.privacyNotice).toBe("Privacy Notice");
  });

  it("ios > keeps App Review 5.1.2(i) wording: no no-tracking claim, no ATT, AdMob or IDFA", () => {
    const copy = resolveNativeConsentAlertCopy("ios");
    expect(copy.title).toBe(iosConsentBanner.title);
    expect(copy.message).toBe(NATIVE_CONSENT_ALERT_MESSAGE);
    expect(copy.message).not.toMatch(/does not track/i);
    expect(copy.message).not.toMatch(
      /AdMob|ATT\b|App Tracking|IDFA|advertising identifier|tracking prompt|system prompt/i,
    );
  });

  it("says what is true on both platforms: analytics only with permission, no selling data", () => {
    for (const os of ["ios", "android"] as const) {
      const { message } = resolveNativeConsentAlertCopy(os);
      expect(message, os).toMatch(/unless you allow it/i);
      expect(message, os).toMatch(/never sell your data/i);
    }
  });

  it("does not point anyone to Consent Preferences — signed-out members cannot reach it", () => {
    // First-run consent is per install, so most readers are signed out, and
    // the only in-app route to /privacy-center is the signed-in profile menu.
    for (const os of ["ios", "android"] as const) {
      const { message } = resolveNativeConsentAlertCopy(os);
      expect(message, os).not.toMatch(/Consent Preferences|Privacy Center/i);
      expect(translateCopy(message, "th"), `${os} th`).not.toMatch(
        /การตั้งค่าความยินยอม/,
      );
      expect(translateCopy(message, "vi"), `${os} vi`).not.toMatch(
        /Tùy chọn đồng ý/i,
      );
    }
  });

  it("the body does not repeat the title", () => {
    for (const os of ["ios", "android"] as const) {
      const { title, message } = resolveNativeConsentAlertCopy(os);
      expect(message, os).not.toContain(title);
      expect(message, os).not.toMatch(/in-app analytics to improve/i);
      expect(translateCopy(message, "th"), `${os} th`).not.toMatch(
        /การวิเคราะห์ในแอปเพื่อพัฒนา/,
      );
      expect(translateCopy(message, "vi"), `${os} vi`).not.toMatch(
        /phân tích trong ứng dụng để cải thiện/i,
      );
    }
  });

  it("the message is a whole sentence, not the banner's inline-link fragment", () => {
    // The banner body ends "…read our " and relies on a tappable link after it.
    // An OS alert has no inline link, so the message must stand on its own.
    for (const os of ["ios", "android"] as const) {
      const { message } = resolveNativeConsentAlertCopy(os);
      expect(message.trim().endsWith(".")).toBe(true);
      expect(message).not.toMatch(/read our\s*$/);
    }
  });

  it("the save-failure alert offers a way out: Not now next to Try again", () => {
    const copy = resolveNativeConsentAlertCopy("android");
    expect(copy.retry).toBe("Try again");
    expect(copy.notNow).toBe("Not now");
  });

  it("every string the alert shows says nothing about cookies, in any locale", () => {
    for (const os of ["ios", "android"] as const) {
      const copy = resolveNativeConsentAlertCopy(os);
      for (const [field, value] of Object.entries(copy)) {
        expect(value, `${os}.${field}`).not.toMatch(/cookie/i);
        expect(translateCopy(value, "th"), `${os}.${field} th`).not.toMatch(
          /cookie|คุกกี้/i,
        );
        expect(translateCopy(value, "vi"), `${os}.${field} vi`).not.toMatch(
          /cookie/i,
        );
      }
    }
  });

  it("every string the alert shows has reviewed Thai and Vietnamese", () => {
    for (const os of ["ios", "android"] as const) {
      const copy = resolveNativeConsentAlertCopy(os);
      for (const [field, value] of Object.entries(copy)) {
        expect(translateCopy(value, "th"), `${os}.${field} th`).not.toBe(value);
        expect(translateCopy(value, "vi"), `${os}.${field} vi`).not.toBe(value);
      }
    }
  });

  it("the Thai and Vietnamese messages also stay clear of ATT, AdMob and IDFA", () => {
    for (const locale of ["th", "vi"] as const) {
      expect(translateCopy(NATIVE_CONSENT_ALERT_MESSAGE, locale)).not.toMatch(
        /AdMob|ATT\b|IDFA/i,
      );
    }
  });
});

describe("native consent alert button order", () => {
  const labels = {
    allow: "Allow analytics",
    essentialOnly: "Essential only",
    privacyNotice: "Privacy Notice",
  };

  it("android > RN maps the LAST button to positive, so Allow goes last and Privacy Notice is neutral", () => {
    expect(
      orderNativeConsentAlertButtons("android", labels).map((b) => b.choice),
    ).toEqual(["privacyNotice", "essential", "allow"]);
  });

  it("ios > the stack reads Allow, Essential only, Privacy Notice top to bottom", () => {
    expect(
      orderNativeConsentAlertButtons("ios", labels).map((b) => b.choice),
    ).toEqual(["allow", "essential", "privacyNotice"]);
  });

  it("the two consent choices are symmetric: default style, none preferred, none cancel", () => {
    for (const os of ["ios", "android"] as const) {
      for (const button of orderNativeConsentAlertButtons(os, labels)) {
        expect(button.style).toBe("default");
        expect(button).not.toHaveProperty("isPreferred");
      }
    }
  });

  it("carries each label through unchanged", () => {
    const byChoice = Object.fromEntries(
      orderNativeConsentAlertButtons("ios", labels).map((b) => [b.choice, b.text]),
    );
    expect(byChoice).toEqual({
      allow: "Allow analytics",
      essential: "Essential only",
      privacyNotice: "Privacy Notice",
    });
  });
});

describe("when the native consent alert may present", () => {
  const ready = {
    os: "ios",
    hydrated: true,
    dismissed: false,
    homeSettled: true,
    focused: true,
    phase: "idle" as const,
    blocked: false,
  };

  it("presents once Home has settled, storage is hydrated and nothing else is on screen", () => {
    expect(shouldPresentNativeConsentAlert(ready)).toBe(true);
    expect(shouldPresentNativeConsentAlert({ ...ready, os: "android" })).toBe(true);
  });

  it("never presents on web — web keeps its banner", () => {
    expect(shouldPresentNativeConsentAlert({ ...ready, os: "web" })).toBe(false);
  });

  it.each([
    ["storage not hydrated yet", { hydrated: false }],
    ["already decided", { dismissed: true }],
    ["Home still loading", { homeSettled: false }],
    ["Home not focused", { focused: false }],
    ["alert already open", { phase: "open" as const }],
    ["decision still saving", { phase: "saving" as const }],
    ["member is reading the Privacy Notice", { phase: "awaiting-return" as const }],
    ["decision recorded this session", { phase: "resolved" as const }],
    ["member chose Not now after a failed save", { phase: "deferred" as const }],
    ["another overlay (popup / Terms notice) is showing", { blocked: true }],
  ])("does not present when %s", (_label, override) => {
    expect(shouldPresentNativeConsentAlert({ ...ready, ...override })).toBe(false);
  });

  /*
   * A failed save is known only after the POST answers; the prompt closed on
   * the tap and the member may have moved on. The failure alert waits for the
   * same focused, unblocked Home as the prompt.
   */
  it("the save-failure alert is due under exactly the prompt's rules", () => {
    const failed = { ...ready, phase: "save-failed" as const };
    expect(shouldPresentNativeConsentAlert(failed)).toBe(true);
    expect(shouldPresentNativeConsentAlert({ ...failed, focused: false })).toBe(false);
    expect(shouldPresentNativeConsentAlert({ ...failed, blocked: true })).toBe(false);
    expect(shouldPresentNativeConsentAlert({ ...failed, dismissed: true })).toBe(false);
    expect(shouldPresentNativeConsentAlert({ ...failed, os: "web" })).toBe(false);
  });
});

describe("native consent alert session latch", () => {
  afterEach(() => {
    resetNativeConsentAlertForTests();
  });

  it("only one caller can claim the alert until it is released", () => {
    expect(getNativeConsentAlertPhase()).toBe("idle");
    expect(claimNativeConsentAlert()).toBe(true);
    expect(getNativeConsentAlertPhase()).toBe("open");
    expect(claimNativeConsentAlert()).toBe(false);
    setNativeConsentAlertPhase("idle");
    expect(claimNativeConsentAlert()).toBe(true);
  });

  it("the save-failure alert is claimed only from save-failed, once", () => {
    expect(claimNativeConsentSaveFailedAlert()).toBe(false);
    setNativeConsentAlertPhase("save-failed");
    expect(claimNativeConsentAlert()).toBe(false);
    expect(claimNativeConsentSaveFailedAlert()).toBe(true);
    expect(getNativeConsentAlertPhase()).toBe("open");
    expect(claimNativeConsentSaveFailedAlert()).toBe(false);
  });

  it("notifies subscribers on every phase change and stops after unsubscribe", () => {
    const seen: string[] = [];
    const unsubscribe = subscribeNativeConsentAlertPhase(() => {
      seen.push(getNativeConsentAlertPhase());
    });
    claimNativeConsentAlert();
    setNativeConsentAlertPhase("awaiting-return");
    setNativeConsentAlertPhase("awaiting-return");
    unsubscribe();
    setNativeConsentAlertPhase("idle");
    expect(seen).toEqual(["open", "awaiting-return"]);
  });
});

describe("ATT guard for native marketing", () => {
  it("ios > marketing needs BOTH the marketing grant and ATT granted", () => {
    expect(
      resolveNativeMarketingAllowed({ os: "ios", att: "granted", marketing: true }),
    ).toBe(true);
    for (const att of ["denied", "undetermined", "unavailable", null] as const) {
      expect(
        resolveNativeMarketingAllowed({ os: "ios", att, marketing: true }),
        `att=${String(att)}`,
      ).toBe(false);
    }
    expect(
      resolveNativeMarketingAllowed({ os: "ios", att: "granted", marketing: false }),
    ).toBe(false);
  });

  it("android and web > follow the marketing grant alone (no ATT on those platforms)", () => {
    expect(
      resolveNativeMarketingAllowed({ os: "android", att: null, marketing: true }),
    ).toBe(true);
    expect(
      resolveNativeMarketingAllowed({ os: "android", att: null, marketing: false }),
    ).toBe(false);
    expect(
      resolveNativeMarketingAllowed({ os: "web", att: null, marketing: true }),
    ).toBe(true);
  });
});
