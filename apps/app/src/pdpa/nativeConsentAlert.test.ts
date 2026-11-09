import { beforeEach, describe, expect, it, vi } from "vitest";

import { TRACKING_PROMPT_SETTLE_MS } from "@mobile/ads/trackingPromptOnLaunch";
import { translateCopy } from "@mobile/i18n/messages";
import {
  iosConsentBanner,
  nativeConsentBanner,
} from "@mobile/pdpa/consentBannerCopy";

import {
  _resetNativeConsentAlertForTesting,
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
  for (const locale of ["th", "vi"] as const) {
    it(`given the ${locale} locale > then the title, each message part and both buttons come from the catalogs one by one`, async () => {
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
  it("given the save is refused > then a second alert shows the save-failed text with one Try again button", async () => {
    const fake = fakeDeps({ recordAccept: vi.fn(async () => false) });
    startNativeConsentAlert(fake.deps);
    await settle();
    fake.presented[0]?.buttons[1]?.onPress?.();
    await settle();

    expect(fake.presented).toHaveLength(2);
    const failure = fake.presented[1];
    expect(failure?.title).toBe(SAVE_FAILED);
    expect(failure?.buttons.map((button) => button.text)).toEqual(["Try again"]);
    expect(failure?.buttons[0]?.style).toBe("default");
  });

  it("given the save is refused on decline > then the same save-failed alert appears", async () => {
    const fake = fakeDeps({ recordDecline: vi.fn(async () => false) });
    startNativeConsentAlert(fake.deps);
    await settle();
    fake.presented[0]?.buttons[0]?.onPress?.();
    await settle();

    expect(fake.presented).toHaveLength(2);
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
});
