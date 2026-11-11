import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetTrackingPromptSettleForTesting,
  startTrackingPromptOnLaunch,
  TRACKING_PROMPT_SETTLE_MS,
} from "@mobile/ads/trackingPromptOnLaunch";
import { reportReferralStep } from "@mobile/auth/referralStep";
import { isRewardedAdsEnabled } from "@mobile/config/featureFlags";
import { translateCopy } from "@mobile/i18n/messages";
import { captureHandledException } from "@mobile/observability/client";
import {
  iosConsentBanner,
  nativeConsentBanner,
} from "@mobile/pdpa/consentBannerCopy";
import {
  readCookieConsentDismissed,
  recordConsentDecision,
  writeAnalyticsConsent,
  writeCookieConsentDismissed,
  writeGranularConsent,
} from "@mobile/pdpa/cookieConsentStorage";
import { Alert } from "react-native";

import {
  _resetNativeConsentAlertForTesting,
  defaultNativeConsentAlertDeps,
  shouldAskNativeConsent,
  startNativeConsentAlert,
  type ConsentAlertButton,
  type NativeConsentAlertDeps,
} from "./nativeConsentAlert";

// The real defaults read these modules, so each one is replaced here.
const native = vi.hoisted(() => ({
  appState: { addEventListener: vi.fn(), currentState: "active" },
  platform: { OS: "ios" },
}));

vi.mock("react-native", () => ({
  AppState: native.appState,
  Alert: { alert: vi.fn() },
  Platform: native.platform,
}));
vi.mock("@mobile/config/featureFlags", () => ({
  isRewardedAdsEnabled: vi.fn(() => true),
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ apiUrl: "https://api.test" }),
}));
vi.mock("@mobile/auth/referralStep", () => ({
  reportReferralStep: vi.fn(),
}));
vi.mock("@mobile/observability/client", () => ({
  captureHandledException: vi.fn(),
}));
vi.mock("@mobile/pdpa/cookieConsentStorage", () => ({
  readCookieConsentDismissed: vi.fn(async () => false),
  recordConsentDecision: vi.fn(async () => true),
  writeAnalyticsConsent: vi.fn(async () => undefined),
  writeCookieConsentDismissed: vi.fn(async () => undefined),
  writeGranularConsent: vi.fn(async () => ({})),
}));

type Listener = (state: string) => void;

type Presented = {
  title: string;
  message: string | undefined;
  buttons: ConsentAlertButton[];
  options: { cancelable?: boolean } | undefined;
};

/**
 * Fake dependencies. `emit` changes the app state and notifies the listeners,
 * the way AppState does. `presented` records every system alert shown, in order.
 */
function fakeDeps(
  overrides: Partial<NativeConsentAlertDeps> = {},
  initialState = "active",
) {
  let state = initialState;
  const listeners: Listener[] = [];
  const presented: Presented[] = [];
  const deps: NativeConsentAlertDeps = {
    platformOS: "ios",
    readDismissed: vi.fn(async () => false),
    trackingSettled: vi.fn(async () => undefined),
    currentAppState: () => state,
    onAppStateChange: vi.fn((listener: Listener) => {
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index !== -1) listeners.splice(index, 1);
      };
    }),
    wait: vi.fn(async () => undefined),
    presentAlert: vi.fn(
      (
        title: string,
        message: string | undefined,
        buttons: ConsentAlertButton[],
        options?: { cancelable?: boolean },
      ) => {
        presented.push({ title, message, buttons, options });
      },
    ),
    translate: (english: string) => english,
    recordAccept: vi.fn(async () => true),
    recordDecline: vi.fn(async () => true),
    reportStep: vi.fn(),
    reportError: vi.fn(),
    ...overrides,
  };
  return {
    deps,
    presented,
    emit(next: string) {
      state = next;
      for (const listener of [...listeners]) listener(next);
    },
    listenerCount: () => listeners.length,
  };
}

/** A settle wait that stays pending until `release`, so a test can move the app mid-wait. */
function gatedWait() {
  let pending: Array<() => void> = [];
  return {
    wait: vi.fn(
      () =>
        new Promise<void>((resolve) => {
          pending.push(resolve);
        }),
    ),
    release() {
      const resolvers = pending;
      pending = [];
      for (const resolve of resolvers) resolve();
    },
  };
}

/** A promise the test opens by hand, standing in for an ATT launch flow still running. */
function openGate() {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/** Lets the pending promise chain run until it next has to wait on a timer. */
function settle() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/**
 * Once a save is refused: "consent_shown" is reported first, then the choice. The choice is
 * reported on the tap, before the save starts (spec item 8), so it also comes before the
 * save-failed alert. Checks the order of the calls, not just their set.
 */
function expectStepsReportedBeforeFailure(
  fake: ReturnType<typeof fakeDeps>,
  choice: "consent_accepted" | "consent_declined",
) {
  const steps = vi.mocked(fake.deps.reportStep);
  const alerts = vi.mocked(fake.deps.presentAlert);
  const record = vi.mocked(
    choice === "consent_accepted" ? fake.deps.recordAccept : fake.deps.recordDecline,
  );
  expect(steps.mock.calls).toEqual([["consent_shown"], [choice]]);
  expect(steps.mock.invocationCallOrder[1]).toBeLessThan(
    record.mock.invocationCallOrder[0] ?? 0,
  );
  expect(steps.mock.invocationCallOrder[1]).toBeLessThan(
    alerts.mock.invocationCallOrder[1] ?? 0,
  );
}

const SAVE_FAILED = "We could not save your choice. Check your connection and try again.";

beforeEach(() => {
  vi.clearAllMocks();
  native.platform.OS = "ios";
  native.appState.currentState = "active";
  _resetNativeConsentAlertForTesting();
});

describe("shouldAskNativeConsent", () => {
  it("given ios or android > then it asks", () => {
    expect(shouldAskNativeConsent("ios")).toBe(true);
    expect(shouldAskNativeConsent("android")).toBe(true);
  });

  it("given web > then it never asks", () => {
    expect(shouldAskNativeConsent("web")).toBe(false);
  });
});

describe("startNativeConsentAlert > platform gate", () => {
  it("given web > then it reads nothing, waits for nothing, subscribes to nothing, and presents nothing", async () => {
    const fake = fakeDeps({ platformOS: "web" });
    const stop = startNativeConsentAlert(fake.deps);
    await settle();

    expect(fake.deps.trackingSettled).not.toHaveBeenCalled();
    expect(fake.deps.readDismissed).not.toHaveBeenCalled();
    expect(fake.deps.onAppStateChange).not.toHaveBeenCalled();
    expect(fake.presented).toHaveLength(0);
    expect(() => stop()).not.toThrow();
  });
});

describe("startNativeConsentAlert > when it asks", () => {
  it("given ios, active, and no saved choice > then it waits for the ATT launch flow, then one settle window, then presents once", async () => {
    const att = openGate();
    const fake = fakeDeps({ trackingSettled: vi.fn(() => att.promise) });
    startNativeConsentAlert(fake.deps);
    await settle();

    expect(fake.deps.trackingSettled).toHaveBeenCalledTimes(1);
    expect(fake.deps.wait).not.toHaveBeenCalled();
    expect(fake.presented).toHaveLength(0);

    att.open();
    await settle();
    expect(fake.deps.wait).toHaveBeenCalledWith(TRACKING_PROMPT_SETTLE_MS);
    expect(fake.presented).toHaveLength(1);
  });

  it("given ios and the ATT launch flow still running > then it presents nothing, however long it waits", async () => {
    const att = openGate();
    const fake = fakeDeps({ trackingSettled: vi.fn(() => att.promise) });
    startNativeConsentAlert(fake.deps);
    await settle();
    await settle();

    expect(fake.deps.wait).not.toHaveBeenCalled();
    expect(fake.presented).toHaveLength(0);
  });

  it("given android and the app in the background > then it presents nothing until the app is active, then waits one settle window and presents once", async () => {
    const fake = fakeDeps({ platformOS: "android" }, "background");
    startNativeConsentAlert(fake.deps);
    await settle();
    expect(fake.deps.wait).not.toHaveBeenCalled();
    expect(fake.presented).toHaveLength(0);

    fake.emit("active");
    await settle();
    expect(fake.deps.wait).toHaveBeenCalledWith(TRACKING_PROMPT_SETTLE_MS);
    expect(fake.presented).toHaveLength(1);
  });

  it("given the app leaves the foreground during the settle window > then it presents nothing until the app is active again", async () => {
    const pause = gatedWait();
    const fake = fakeDeps({ wait: pause.wait });
    startNativeConsentAlert(fake.deps);
    await settle();
    expect(pause.wait).toHaveBeenCalledTimes(1);

    fake.emit("background");
    pause.release();
    await settle();
    expect(fake.presented).toHaveLength(0);

    fake.emit("active");
    await settle();
    pause.release();
    await settle();
    expect(fake.presented).toHaveLength(1);
  });

  it("given the app goes inactive during the settle window and stays inactive > then it presents nothing, a later inactive event starts no wait and reads nothing, and the next active event presents it once", async () => {
    const pause = gatedWait();
    const fake = fakeDeps({ wait: pause.wait });
    startNativeConsentAlert(fake.deps);
    await settle();
    expect(pause.wait).toHaveBeenCalledTimes(1);

    fake.emit("inactive");
    pause.release();
    await settle();
    expect(fake.deps.presentAlert).not.toHaveBeenCalled();

    fake.emit("inactive");
    await settle();
    expect(pause.wait).toHaveBeenCalledTimes(1);
    expect(fake.deps.readDismissed).not.toHaveBeenCalled();

    fake.emit("active");
    await settle();
    pause.release();
    await settle();
    expect(fake.deps.presentAlert).toHaveBeenCalledTimes(1);
  });

  it("given the consent is already answered on this install > then it never presents, and reports nothing", async () => {
    const fake = fakeDeps({ readDismissed: vi.fn(async () => true) });
    startNativeConsentAlert(fake.deps);
    await settle();

    expect(fake.deps.readDismissed).toHaveBeenCalled();
    expect(fake.presented).toHaveLength(0);
    expect(fake.deps.reportStep).not.toHaveBeenCalled();
  });

  it("given no choice was saved in an earlier run > then the next run asks again", async () => {
    const first = fakeDeps();
    startNativeConsentAlert(first.deps);
    await settle();
    expect(first.presented).toHaveLength(1);

    // A new app run: the app was closed before any choice was saved.
    _resetNativeConsentAlertForTesting();
    const second = fakeDeps();
    startNativeConsentAlert(second.deps);
    await settle();
    expect(second.presented).toHaveLength(1);
  });
});

describe("startNativeConsentAlert > once per app run", () => {
  it("given the alert was shown and the provider remounts > then it is not shown again in this run", async () => {
    const first = fakeDeps();
    startNativeConsentAlert(first.deps);
    await settle();
    expect(first.presented).toHaveLength(1);

    const remount = fakeDeps();
    startNativeConsentAlert(remount.deps);
    await settle();
    expect(remount.presented).toHaveLength(0);
  });

  it("given two starts before the settle window ends > then the alert is shown once", async () => {
    const a = fakeDeps();
    const b = fakeDeps();
    startNativeConsentAlert(a.deps);
    startNativeConsentAlert(b.deps);
    await settle();

    expect(a.presented.length + b.presented.length).toBe(1);
  });

  it("given a flow is stopped before its alert shows > then a later start in the same run still asks", async () => {
    const pause = gatedWait();
    const stopped = fakeDeps({ wait: pause.wait });
    const stop = startNativeConsentAlert(stopped.deps);
    await settle();
    stop();
    pause.release();
    await settle();
    expect(stopped.presented).toHaveLength(0);

    const later = fakeDeps();
    startNativeConsentAlert(later.deps);
    await settle();
    expect(later.presented).toHaveLength(1);
  });
});

describe("startNativeConsentAlert > the alert on ios", () => {
  it("given ios > then the title and message are the iOS copy as plain text, with the Privacy Notice named inside the sentence", async () => {
    const fake = fakeDeps({ platformOS: "ios" });
    startNativeConsentAlert(fake.deps);
    await settle();

    const [alert] = fake.presented;
    expect(alert?.title).toBe(iosConsentBanner.title);
    expect(alert?.message).toBe(
      `${iosConsentBanner.bodyPart1}${iosConsentBanner.privacyNoticeLabel}${iosConsentBanner.bodyPart2}`,
    );
    expect(alert?.message).toContain("read our Privacy Notice.");
  });

  it("given ios > then the buttons are Essential only and then Allow analytics, both in the default style", async () => {
    const fake = fakeDeps({ platformOS: "ios" });
    startNativeConsentAlert(fake.deps);
    await settle();

    const [alert] = fake.presented;
    expect(alert?.buttons.map((button) => button.text)).toEqual([
      "Essential only",
      "Allow analytics",
    ]);
    expect(alert?.buttons.map((button) => button.style)).toEqual([
      "default",
      "default",
    ]);
    // The whole array, so an extra key on either button fails here too.
    expect(alert?.buttons).toEqual([
      {
        text: "Essential only",
        style: "default",
        onPress: expect.any(Function),
      },
      {
        text: "Allow analytics",
        style: "default",
        onPress: expect.any(Function),
      },
    ]);
  });

  it("given ios > then no cancelable option is passed, because only Android has one to set", async () => {
    const fake = fakeDeps({ platformOS: "ios" });
    startNativeConsentAlert(fake.deps);
    await settle();

    expect(fake.presented[0]?.options).toBeUndefined();
  });
});

describe("startNativeConsentAlert > the alert on android", () => {
  it("given android > then the title and message are the Android copy", async () => {
    const fake = fakeDeps({ platformOS: "android" });
    startNativeConsentAlert(fake.deps);
    await settle();

    const [alert] = fake.presented;
    expect(alert?.title).toBe(nativeConsentBanner.title);
    expect(alert?.message).toBe(
      `${nativeConsentBanner.bodyPart1}${nativeConsentBanner.privacyNoticeLabel}${nativeConsentBanner.bodyPart2}`,
    );
  });

  it("given android > then the alert is not cancelable, so a tap outside or Back cannot dismiss it without a choice", async () => {
    const fake = fakeDeps({ platformOS: "android" });
    startNativeConsentAlert(fake.deps);
    await settle();

    expect(fake.presented[0]?.options).toEqual({ cancelable: false });
  });
});

describe("startNativeConsentAlert > translated copy", () => {
  // Literal catalog values, copied from mobile-overlay.{th,vi}.json and the web catalogs.
  // The expectations in the loop translate both sides, so a missing entry or a reworded
  // English source falls back to English on both sides and still passes. These pins read
  // the Thai and Vietnamese text itself, the save-failed sentence included. The "." has no
  // catalog entry, so it is pinned as is.
  const literalPins = {
    th: {
      saveFailed:
        "ไม่สามารถบันทึกตัวเลือกของคุณได้ ตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง",
      nativeTitle: "เราใช้การวิเคราะห์ในแอปเพื่อพัฒนา GoGoCash",
      androidBodyPart1:
        "GoGoCash ไม่ติดตามคุณข้ามแอปหรือเว็บไซต์ของบริษัทอื่น และไม่แบ่งปันข้อมูลของคุณให้นายหน้าข้อมูลหรือผู้โฆษณา หากต้องการดูข้อมูลที่เราเก็บและเปลี่ยนการตั้งค่า โปรดอ่าน ",
      androidPrivacyNotice: "ประกาศความเป็นส่วนตัว",
      androidBodyPart2: ".",
      tryAgain: "ลองอีกครั้ง",
    },
    vi: {
      saveFailed:
        "Không lưu được lựa chọn của bạn. Kiểm tra kết nối rồi thử lại.",
      nativeTitle:
        "Chúng tôi dùng phân tích trong ứng dụng để cải thiện GoGoCash.",
      androidBodyPart1:
        "GoGoCash không theo dõi bạn trên ứng dụng hay trang web của các công ty khác, và chúng tôi không bao giờ chia sẻ dữ liệu của bạn với bên môi giới dữ liệu hay nhà quảng cáo. Để xem chúng tôi thu thập gì và thay đổi lựa chọn của bạn, vui lòng đọc ",
      androidPrivacyNotice: "Thông báo quyền riêng tư",
      androidBodyPart2: ".",
      tryAgain: "Thử lại",
    },
  } as const;

  for (const locale of ["th", "vi"] as const) {
    it(`given the ${locale} locale > then the title, each message part and both buttons come from the catalogs one by one, and the catalog text is pinned literally`, async () => {
      const fake = fakeDeps({
        platformOS: "ios",
        translate: (english: string) => translateCopy(english, locale),
      });
      startNativeConsentAlert(fake.deps);
      await settle();

      expect(translateCopy("Privacy Notice", locale)).not.toBe("Privacy Notice");
      expect(translateCopy("Essential only", locale)).not.toBe("Essential only");
      expect(translateCopy("Allow analytics", locale)).not.toBe("Allow analytics");

      const [alert] = fake.presented;
      expect(alert?.title).toBe(translateCopy(iosConsentBanner.title, locale));
      expect(alert?.message).toBe(
        translateCopy(iosConsentBanner.bodyPart1, locale) +
          translateCopy(iosConsentBanner.privacyNoticeLabel, locale) +
          translateCopy(iosConsentBanner.bodyPart2, locale),
      );
      expect(alert?.buttons.map((button) => button.text)).toEqual([
        translateCopy("Essential only", locale),
        translateCopy("Allow analytics", locale),
      ]);

      const pins = literalPins[locale];
      expect(alert?.title).toBe(pins.nativeTitle);
      expect(translateCopy(nativeConsentBanner.title, locale)).toBe(
        pins.nativeTitle,
      );
      expect(translateCopy(nativeConsentBanner.bodyPart1, locale)).toBe(
        pins.androidBodyPart1,
      );
      expect(translateCopy(nativeConsentBanner.privacyNoticeLabel, locale)).toBe(
        pins.androidPrivacyNotice,
      );
      expect(translateCopy(nativeConsentBanner.bodyPart2, locale)).toBe(
        pins.androidBodyPart2,
      );
      expect(translateCopy("Try again", locale)).toBe(pins.tryAgain);
      expect(translateCopy(SAVE_FAILED, locale)).toBe(pins.saveFailed);
    });
  }

  it("given the Thai locale and a refused save > then the save-failed text and Try again are Thai", async () => {
    const fake = fakeDeps({
      platformOS: "ios",
      recordAccept: vi.fn(async () => false),
      translate: (english: string) => translateCopy(english, "th"),
    });
    startNativeConsentAlert(fake.deps);
    await settle();
    fake.presented[0]?.buttons[1]?.onPress?.();
    await settle();

    expect(fake.presented[1]?.title).toBe(translateCopy(SAVE_FAILED, "th"));
    expect(fake.presented[1]?.title).not.toBe(SAVE_FAILED);
    expect(fake.presented[1]?.buttons[0]?.text).toBe(translateCopy("Try again", "th"));
    expect(fake.presented[1]?.buttons[0]?.text).not.toBe("Try again");
  });
});

describe("startNativeConsentAlert > the choice", () => {
  it("given the consent alert shows > then consent_shown is reported once, at presentation", async () => {
    const fake = fakeDeps();
    startNativeConsentAlert(fake.deps);
    await settle();

    expect(fake.deps.reportStep).toHaveBeenCalledTimes(1);
    expect(fake.deps.reportStep).toHaveBeenCalledWith("consent_shown");
  });

  it("given Allow analytics > then it reports consent_accepted, records accept for this platform, and shows no second alert", async () => {
    const fake = fakeDeps({ platformOS: "ios" });
    startNativeConsentAlert(fake.deps);
    await settle();

    fake.presented[0]?.buttons[1]?.onPress?.();
    await settle();

    expect(fake.deps.reportStep).toHaveBeenCalledWith("consent_accepted");
    expect(fake.deps.recordAccept).toHaveBeenCalledWith("ios");
    expect(fake.deps.recordDecline).not.toHaveBeenCalled();
    expect(fake.presented).toHaveLength(1);
  });

  it("given Essential only > then it reports consent_declined, records decline for this platform, and shows no second alert", async () => {
    const fake = fakeDeps({ platformOS: "android" });
    startNativeConsentAlert(fake.deps);
    await settle();

    fake.presented[0]?.buttons[0]?.onPress?.();
    await settle();

    expect(fake.deps.reportStep).toHaveBeenCalledWith("consent_declined");
    expect(fake.deps.recordDecline).toHaveBeenCalledWith("android");
    expect(fake.deps.recordAccept).not.toHaveBeenCalled();
    expect(fake.presented).toHaveLength(1);
  });
});

describe("startNativeConsentAlert > a save that fails", () => {
  it("given the save is refused > then consent_shown and consent_accepted are reported before a second alert shows the save-failed text with Try again and Not now, both in the default style", async () => {
    const fake = fakeDeps({ recordAccept: vi.fn(async () => false) });
    startNativeConsentAlert(fake.deps);
    await settle();
    fake.presented[0]?.buttons[1]?.onPress?.();
    await settle();

    expect(fake.presented).toHaveLength(2);
    expectStepsReportedBeforeFailure(fake, "consent_accepted");
    const failure = fake.presented[1];
    expect(failure?.title).toBe(SAVE_FAILED);
    expect(failure?.buttons.map((button) => button.text)).toEqual(["Try again", "Not now"]);
    expect(failure?.buttons.map((button) => button.style)).toEqual(["default", "default"]);
  });

  it("given the save is refused on decline > then consent_shown and consent_declined are reported before the same save-failed alert appears", async () => {
    const fake = fakeDeps({ recordDecline: vi.fn(async () => false) });
    startNativeConsentAlert(fake.deps);
    await settle();
    fake.presented[0]?.buttons[0]?.onPress?.();
    await settle();

    expect(fake.presented).toHaveLength(2);
    expectStepsReportedBeforeFailure(fake, "consent_declined");
    expect(fake.presented[1]?.title).toBe(SAVE_FAILED);
  });

  it("given the save throws > then it is treated as refused", async () => {
    const fake = fakeDeps({
      recordDecline: vi.fn(async () => {
        throw new Error("offline");
      }),
    });
    startNativeConsentAlert(fake.deps);
    await settle();
    fake.presented[0]?.buttons[0]?.onPress?.();
    await settle();

    expect(fake.presented).toHaveLength(2);
    expect(fake.presented[1]?.title).toBe(SAVE_FAILED);
  });

  it("given Try again > then the consent alert comes back without reporting consent_shown a second time, and the next save completes the choice", async () => {
    const outcomes = [false, true];
    const fake = fakeDeps({
      platformOS: "ios",
      recordAccept: vi.fn(async () => outcomes.shift() ?? true),
    });
    startNativeConsentAlert(fake.deps);
    await settle();
    fake.presented[0]?.buttons[1]?.onPress?.();
    await settle();
    fake.presented[1]?.buttons[0]?.onPress?.();
    await settle();

    expect(fake.presented).toHaveLength(3);
    expect(fake.presented[2]?.title).toBe(iosConsentBanner.title);
    expect(
      vi
        .mocked(fake.deps.reportStep)
        .mock.calls.filter(([step]) => step === "consent_shown"),
    ).toHaveLength(1);

    fake.presented[2]?.buttons[1]?.onPress?.();
    await settle();
    expect(fake.deps.recordAccept).toHaveBeenCalledTimes(2);
    expect(fake.presented).toHaveLength(3);
  });

  it("given android and a refused save > then the save-failed alert is not cancelable either", async () => {
    const fake = fakeDeps({
      platformOS: "android",
      recordAccept: vi.fn(async () => false),
    });
    startNativeConsentAlert(fake.deps);
    await settle();
    fake.presented[0]?.buttons[1]?.onPress?.();
    await settle();

    expect(fake.presented[1]?.options).toEqual({ cancelable: false });
  });

  // Founder decision, 9 Nov 2026 ("Yes, ask later"), on pdpa-appreview F4: a member
  // whose save keeps failing can close the save-failed alert with "Not now".
  it("given Not now on the save-failed alert > then it closes with nothing recorded, nothing marked, and no step reported", async () => {
    const fake = fakeDeps({ recordAccept: vi.fn(async () => false) });
    startNativeConsentAlert(fake.deps);
    await settle();
    fake.presented[0]?.buttons[1]?.onPress?.();
    await settle();
    const notNow = fake.presented[1]?.buttons[1];
    expect(notNow?.text).toBe("Not now");
    const stepsBefore = vi.mocked(fake.deps.reportStep).mock.calls.length;

    notNow?.onPress?.();
    await settle();

    expect(fake.presented).toHaveLength(2);
    expect(fake.deps.recordAccept).toHaveBeenCalledTimes(1);
    expect(fake.deps.recordDecline).not.toHaveBeenCalled();
    expect(fake.deps.reportStep).toHaveBeenCalledTimes(stepsBefore);
  });

  it("given Not now > then this app run does not ask again, and the next launch asks again", async () => {
    const fake = fakeDeps({ recordAccept: vi.fn(async () => false) });
    startNativeConsentAlert(fake.deps);
    await settle();
    fake.presented[0]?.buttons[1]?.onPress?.();
    await settle();
    const notNow = fake.presented[1]?.buttons[1];
    expect(notNow?.text).toBe("Not now");
    notNow?.onPress?.();
    await settle();

    const remount = fakeDeps();
    startNativeConsentAlert(remount.deps);
    await settle();
    expect(remount.presented).toHaveLength(0);

    // A new app launch: the once-per-run flag lives in memory, and nothing was saved.
    _resetNativeConsentAlertForTesting();
    const nextLaunch = fakeDeps();
    startNativeConsentAlert(nextLaunch.deps);
    await settle();
    expect(nextLaunch.presented).toHaveLength(1);
  });

  for (const [locale, notNowText] of [
    ["th", "ไว้ภายหลัง"],
    ["vi", "Để sau"],
  ] as const) {
    it(`given the ${locale} locale and a refused save > then Not now reads from the catalog as "${notNowText}"`, async () => {
      const fake = fakeDeps({
        platformOS: "ios",
        recordAccept: vi.fn(async () => false),
        translate: (english: string) => translateCopy(english, locale),
      });
      startNativeConsentAlert(fake.deps);
      await settle();
      fake.presented[0]?.buttons[1]?.onPress?.();
      await settle();

      expect(translateCopy("Not now", locale)).toBe(notNowText);
      expect(fake.presented[1]?.buttons.map((button) => button.text)).toEqual([
        translateCopy("Try again", locale),
        notNowText,
      ]);
    });
  }
});

// Each test below counts the dependency calls, so a removed guard or a removed stop()
// shows up as an extra call even when the alert itself still shows once.
describe("startNativeConsentAlert > the app-state listener", () => {
  it("given an active event while the ATT settle is still pending > then no second attempt starts, and the alert shows once", async () => {
    const att = openGate();
    const fake = fakeDeps({ trackingSettled: vi.fn(() => att.promise) });
    startNativeConsentAlert(fake.deps);
    await settle();
    expect(fake.deps.trackingSettled).toHaveBeenCalledTimes(1);

    fake.emit("active");
    await settle();
    expect(fake.deps.trackingSettled).toHaveBeenCalledTimes(1);

    att.open();
    await settle();
    expect(fake.deps.wait).toHaveBeenCalledTimes(1);
    expect(fake.presented).toHaveLength(1);
  });

  it("given the app is in the background before any attempt > then a background event starts no settle wait and reads nothing", async () => {
    const fake = fakeDeps({}, "background");
    startNativeConsentAlert(fake.deps);
    await settle();
    fake.emit("background");
    await settle();

    expect(fake.deps.trackingSettled).not.toHaveBeenCalled();
    expect(fake.deps.wait).not.toHaveBeenCalled();
    expect(fake.deps.readDismissed).not.toHaveBeenCalled();
    expect(fake.presented).toHaveLength(0);
  });

  it("given the app goes to the background during the settle wait > then the stored answer is not read when the wait ends", async () => {
    const pause = gatedWait();
    const fake = fakeDeps({ wait: pause.wait });
    startNativeConsentAlert(fake.deps);
    await settle();
    expect(pause.wait).toHaveBeenCalledTimes(1);

    fake.emit("background");
    pause.release();
    await settle();

    expect(fake.deps.readDismissed).not.toHaveBeenCalled();
    expect(fake.presented).toHaveLength(0);
  });

  it("given another flow shows the alert while this flow waits on the stored answer > then this flow shows nothing and stops listening", async () => {
    const answer = openGate();
    const waiting = fakeDeps({
      readDismissed: vi.fn(() => answer.promise.then(() => false)),
    });
    startNativeConsentAlert(waiting.deps);
    await settle();
    expect(waiting.deps.readDismissed).toHaveBeenCalledTimes(1);

    const other = fakeDeps();
    startNativeConsentAlert(other.deps);
    await settle();
    expect(other.presented).toHaveLength(1);

    answer.open();
    await settle();
    expect(waiting.presented).toHaveLength(0);

    waiting.emit("background");
    waiting.emit("active");
    await settle();
    expect(waiting.deps.trackingSettled).toHaveBeenCalledTimes(1);
    expect(waiting.presented).toHaveLength(0);
  });
});

describe("startNativeConsentAlert > a flow that has finished", () => {
  it("given the alert has shown > then a later background and active event call no further deps", async () => {
    const fake = fakeDeps();
    startNativeConsentAlert(fake.deps);
    await settle();
    expect(fake.presented).toHaveLength(1);

    fake.emit("background");
    fake.emit("active");
    await settle();

    expect(fake.deps.trackingSettled).toHaveBeenCalledTimes(1);
    expect(fake.deps.wait).toHaveBeenCalledTimes(1);
    expect(fake.deps.readDismissed).toHaveBeenCalledTimes(1);
    expect(fake.presented).toHaveLength(1);
  });

  it("given a stored answer > then a later background and active event call no further deps", async () => {
    const fake = fakeDeps({ readDismissed: vi.fn(async () => true) });
    startNativeConsentAlert(fake.deps);
    await settle();
    expect(fake.deps.readDismissed).toHaveBeenCalledTimes(1);

    fake.emit("background");
    fake.emit("active");
    await settle();

    expect(fake.deps.trackingSettled).toHaveBeenCalledTimes(1);
    expect(fake.deps.readDismissed).toHaveBeenCalledTimes(1);
    expect(fake.presented).toHaveLength(0);
  });

  it("given the stored answer read throws > then the error is reported once and a later background and active event call no further deps", async () => {
    const failure = new Error("secure store unavailable");
    const fake = fakeDeps({
      readDismissed: vi.fn(async () => {
        throw failure;
      }),
    });
    startNativeConsentAlert(fake.deps);
    await settle();
    expect(fake.deps.reportError).toHaveBeenCalledTimes(1);
    expect(fake.deps.reportError).toHaveBeenCalledWith(failure);

    fake.emit("background");
    fake.emit("active");
    await settle();

    expect(fake.deps.trackingSettled).toHaveBeenCalledTimes(1);
    expect(fake.deps.reportError).toHaveBeenCalledTimes(1);
    expect(fake.presented).toHaveLength(0);
  });
});

/** Lets every pending promise run. setImmediate is not faked, so this works under fake timers. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A real ATT launch flow on iOS. Its settle wait runs on the fake clock. */
function startAttFlow() {
  return startTrackingPromptOnLaunch({
    platformOS: "ios",
    adsEnabled: true,
    getStatus: vi.fn(async () => "undetermined" as const),
    requestPrompt: vi.fn(async () => "granted" as const),
    currentAppState: () => native.appState.currentState,
    onAppStateChange: () => () => undefined,
    wait: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  });
}

/** Presses one button of the Nth system alert shown through Alert.alert. */
function pressAlertButton(alertIndex: number, buttonIndex: number) {
  const buttons = vi.mocked(Alert.alert).mock.calls[alertIndex]?.[2] ?? [];
  buttons[buttonIndex]?.onPress?.();
}

// The production adapter, with the real ATT flow, the real choice record (the storage
// module is mocked underneath it) and a fake AppState that keeps its listeners.
describe("defaultNativeConsentAlertDeps (the production adapter)", () => {
  let subscriptions: Array<{
    listener: (state: string) => void;
    remove: ReturnType<typeof vi.fn>;
  }> = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    _resetTrackingPromptSettleForTesting();
    subscriptions = [];
    vi.mocked(native.appState.addEventListener).mockImplementation(
      (_type: string, listener: (state: string) => void) => {
        const subscription = { listener, remove: vi.fn() };
        subscriptions.push(subscription);
        return subscription;
      },
    );
    // Rewarded ads off: no ATT flow runs, so the settle is already done. A test that
    // needs the ATT flow turns the flag on.
    vi.mocked(isRewardedAdsEnabled).mockReturnValue(false);
    vi.mocked(readCookieConsentDismissed).mockResolvedValue(false);
    vi.mocked(recordConsentDecision).mockResolvedValue(true);
    native.platform.OS = "ios";
    native.appState.currentState = "active";
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(isRewardedAdsEnabled).mockReturnValue(true);
  });

  it("given iOS with rewarded ads on and the ATT launch flow running > then the settle signal stays pending until the flow stops", async () => {
    vi.mocked(isRewardedAdsEnabled).mockReturnValue(true);
    startAttFlow();
    const settled = vi.fn();
    void defaultNativeConsentAlertDeps((english) => english)
      .trackingSettled()
      .then(settled);

    await flush();
    expect(settled).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(TRACKING_PROMPT_SETTLE_MS);
    await flush();
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("given iOS and the ATT launch flow running > then the consent alert waits for the flow to stop, then one settle window", async () => {
    vi.mocked(isRewardedAdsEnabled).mockReturnValue(true);
    startAttFlow();
    startNativeConsentAlert(defaultNativeConsentAlertDeps((english) => english));
    await flush();
    expect(Alert.alert).not.toHaveBeenCalled();

    // The ATT settle wait ends here and the flow stops. The alert's own wait starts now.
    await vi.advanceTimersByTimeAsync(TRACKING_PROMPT_SETTLE_MS);
    await flush();
    expect(Alert.alert).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(TRACKING_PROMPT_SETTLE_MS - 1);
    await flush();
    expect(Alert.alert).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(Alert.alert).toHaveBeenCalledTimes(1);
  });

  it("given Android > then the alert is passed cancelable false, so a tap outside or Back cannot skip it", async () => {
    native.platform.OS = "android";
    startNativeConsentAlert(defaultNativeConsentAlertDeps((english) => english));
    await vi.advanceTimersByTimeAsync(TRACKING_PROMPT_SETTLE_MS);
    await flush();

    expect(Alert.alert).toHaveBeenCalledWith(
      nativeConsentBanner.title,
      `${nativeConsentBanner.bodyPart1}${nativeConsentBanner.privacyNoticeLabel}${nativeConsentBanner.bodyPart2}`,
      expect.any(Array),
      { cancelable: false },
    );
  });

  it("given Android with rewarded ads on > then no ATT launch flow holds the alert, and it shows after one settle window", async () => {
    // Production Android builds have rewarded ads on, and the ATT launch flow runs on
    // iOS only. The adapter must hand the real platform to the settle signal, or an
    // Android phone would wait on an iOS flow that never starts (#5954 review C1).
    native.platform.OS = "android";
    vi.mocked(isRewardedAdsEnabled).mockReturnValue(true);
    startNativeConsentAlert(defaultNativeConsentAlertDeps((english) => english));
    await flush();
    expect(Alert.alert).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(TRACKING_PROMPT_SETTLE_MS);
    await flush();
    expect(Alert.alert).toHaveBeenCalledTimes(1);
  });

  it("given a translator > then the alert title and both buttons are read through it", async () => {
    startNativeConsentAlert(
      defaultNativeConsentAlertDeps((english) => `T:${english}`),
    );
    await vi.advanceTimersByTimeAsync(TRACKING_PROMPT_SETTLE_MS);
    await flush();

    const [title, , buttons] = vi.mocked(Alert.alert).mock.calls[0] ?? [];
    expect(title).toBe(`T:${iosConsentBanner.title}`);
    expect(buttons?.map((button) => button.text)).toEqual([
      "T:Essential only",
      "T:Allow analytics",
    ]);
  });

  it("given a choice already saved on this install > then the production read reports it, and an unsaved install reads false", async () => {
    const deps = defaultNativeConsentAlertDeps((english) => english);
    vi.mocked(readCookieConsentDismissed).mockResolvedValueOnce(true);

    await expect(deps.readDismissed()).resolves.toBe(true);
    await expect(deps.readDismissed()).resolves.toBe(false);
  });

  it("given AppState moves > then currentAppState reports the current state, not a fixed one", () => {
    const deps = defaultNativeConsentAlertDeps((english) => english);

    native.appState.currentState = "background";
    expect(deps.currentAppState()).toBe("background");
    native.appState.currentState = "active";
    expect(deps.currentAppState()).toBe("active");
  });

  it("given the alert is started > then it subscribes to AppState changes, and stop removes that subscription exactly once", () => {
    native.appState.currentState = "background";
    const stop = startNativeConsentAlert(
      defaultNativeConsentAlertDeps((english) => english),
    );

    expect(native.appState.addEventListener).toHaveBeenCalledWith(
      "change",
      expect.any(Function),
    );
    stop();
    stop();
    expect(subscriptions).toHaveLength(1);
    expect(subscriptions[0]?.remove).toHaveBeenCalledTimes(1);
  });

  it("given the alert shows and the steps are posted > then each step goes to the referral helper with the API base", async () => {
    startNativeConsentAlert(defaultNativeConsentAlertDeps((english) => english));
    await vi.advanceTimersByTimeAsync(TRACKING_PROMPT_SETTLE_MS);
    await flush();
    expect(reportReferralStep).toHaveBeenLastCalledWith({
      apiUrl: "https://api.test",
      step: "consent_shown",
    });

    pressAlertButton(0, 1);
    await flush();
    expect(reportReferralStep).toHaveBeenLastCalledWith({
      apiUrl: "https://api.test",
      step: "consent_accepted",
    });
  });

  it("given iOS and Allow analytics > then the audit row names the system alert, grants product analytics only, and marks the choice dismissed", async () => {
    startNativeConsentAlert(defaultNativeConsentAlertDeps((english) => english));
    await vi.advanceTimersByTimeAsync(TRACKING_PROMPT_SETTLE_MS);
    await flush();

    pressAlertButton(0, 1);
    await flush();

    expect(recordConsentDecision).toHaveBeenCalledWith({
      method: "IN_APP_ONBOARDING",
      purposes: [
        {
          purposeCode: "CASHBACK_TRACKING",
          granted: true,
          consentText: "Essential cashback & contract — system alert accept (app)",
        },
        {
          purposeCode: "ANALYTICS_TRACKING",
          granted: true,
          consentText: "Product analytics — system alert accept (app)",
        },
      ],
    });
    expect(writeGranularConsent).toHaveBeenCalledWith(
      { product_analytics: true, marketing_analytics: false },
      { skipRemote: true },
    );
    expect(writeAnalyticsConsent).not.toHaveBeenCalled();
    expect(writeCookieConsentDismissed).toHaveBeenCalledTimes(1);
    expect(reportReferralStep).toHaveBeenLastCalledWith({
      apiUrl: "https://api.test",
      step: "consent_accepted",
    });
  });

  it("given Android and Essential only > then analytics is written off, the audit row names the system alert decline, and the choice is marked dismissed", async () => {
    native.platform.OS = "android";
    startNativeConsentAlert(defaultNativeConsentAlertDeps((english) => english));
    await vi.advanceTimersByTimeAsync(TRACKING_PROMPT_SETTLE_MS);
    await flush();

    pressAlertButton(0, 0);
    await flush();

    expect(recordConsentDecision).toHaveBeenCalledWith({
      method: "IN_APP_ONBOARDING",
      purposes: [
        {
          purposeCode: "CASHBACK_TRACKING",
          granted: true,
          consentText: "Essential cashback & contract — system alert decline (app)",
        },
        {
          purposeCode: "ANALYTICS_TRACKING",
          granted: false,
          consentText: "Product analytics — system alert decline (app)",
        },
        {
          purposeCode: "marketing_analytics",
          granted: false,
          consentText: "Marketing analytics — system alert decline (app)",
        },
      ],
    });
    expect(writeAnalyticsConsent).toHaveBeenCalledWith(false, { skipRemote: true });
    expect(writeGranularConsent).not.toHaveBeenCalled();
    expect(writeCookieConsentDismissed).toHaveBeenCalledTimes(1);
    expect(reportReferralStep).toHaveBeenLastCalledWith({
      apiUrl: "https://api.test",
      step: "consent_declined",
    });
  });

  it("given the save is refused and the member picks Not now > then nothing is written or marked, and no step is posted", async () => {
    vi.mocked(recordConsentDecision).mockResolvedValueOnce(false);
    startNativeConsentAlert(defaultNativeConsentAlertDeps((english) => english));
    await vi.advanceTimersByTimeAsync(TRACKING_PROMPT_SETTLE_MS);
    await flush();

    pressAlertButton(0, 1);
    await flush();
    expect(Alert.alert).toHaveBeenCalledTimes(2);
    const failure = vi.mocked(Alert.alert).mock.calls[1];
    expect(failure?.[0]).toBe(SAVE_FAILED);
    expect(failure?.[2]?.map((button) => button.text)).toEqual([
      "Try again",
      "Not now",
    ]);
    const stepsBefore = vi.mocked(reportReferralStep).mock.calls.length;

    pressAlertButton(1, 1);
    await flush();

    expect(Alert.alert).toHaveBeenCalledTimes(2);
    expect(writeGranularConsent).not.toHaveBeenCalled();
    expect(writeAnalyticsConsent).not.toHaveBeenCalled();
    expect(writeCookieConsentDismissed).not.toHaveBeenCalled();
    expect(vi.mocked(reportReferralStep).mock.calls).toHaveLength(stepsBefore);
  });

  it("given the audit row is saved but the local grant write throws > then the save-failed alert shows and nothing is marked dismissed", async () => {
    vi.mocked(writeGranularConsent).mockRejectedValueOnce(
      new Error("secure store unavailable"),
    );
    startNativeConsentAlert(defaultNativeConsentAlertDeps((english) => english));
    await vi.advanceTimersByTimeAsync(TRACKING_PROMPT_SETTLE_MS);
    await flush();

    pressAlertButton(0, 1);
    await flush();

    expect(Alert.alert).toHaveBeenCalledTimes(2);
    expect(vi.mocked(Alert.alert).mock.calls[1]?.[0]).toBe(SAVE_FAILED);
    expect(writeCookieConsentDismissed).not.toHaveBeenCalled();
  });

  it("given the stored answer read fails > then the error goes to the handled-exception report under the native consent area", async () => {
    const failure = new Error("storage unavailable");
    vi.mocked(readCookieConsentDismissed).mockRejectedValueOnce(failure);
    startNativeConsentAlert(defaultNativeConsentAlertDeps((english) => english));
    await vi.advanceTimersByTimeAsync(TRACKING_PROMPT_SETTLE_MS);
    await flush();

    expect(captureHandledException).toHaveBeenCalledWith(failure, {
      area: "native_consent_alert",
    });
    expect(Alert.alert).not.toHaveBeenCalled();
  });
});
